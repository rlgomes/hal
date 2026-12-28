import { spawn } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import chalk from 'chalk'

import {
  PersistentSessionOptions,
  SavedTab,
  SessionTabSaveRequest,
  appendSessionEvent,
  buildReloadArgs,
  clearSessionActive,
  formatSessionRestoreHint,
  getSessionAttachSocketPath,
  getSessionTabAppsDir,
  getSessionTabConversationsDir,
  markSessionActive,
  saveSession
} from '../sessions'
import { generateSessionId } from '../mcp/registry'

import {
  ShellOptions,
  ShellSession,
  TabAction,
  ViewportBounds,
  extractProgramName
} from './index'
import {
  AttachableTerminalTransport,
  ProcessTerminalTransport,
  TerminalTransport
} from './transport'
import { AttachServer, RemoteClientTransport } from './attach'
import {
  OSC_11_QUERY,
  SpinnerColor,
  TabBarHitTarget,
  TabBarItem,
  TerminalTheme,
  detectThemeFromColorFgBg,
  parseOsc11Theme
} from './spinner'
import { RoutineScheduler } from '../routines/scheduler'
import { isMockLLM } from '../llm'
import { stopSecurityServicesForReload } from '../tools/security'
import { isMockLLM } from '../llm'
import {
  SplitDirection,
  TabCloseResult,
  TabController,
  TabInfo,
  TabMoveResult,
  TabRenameResult,
  TabSplitResult
} from '../tools/tabs'
import {
  MANAGED_MOUSE_DISABLE,
  MANAGED_MOUSE_ENABLE,
  OSC_22_GRABBING_CURSOR,
  OSC_22_POINTER_CURSOR,
  OSC_22_TEXT_CURSOR
} from '../tools/screen'
import {
  ResolvedSessionsConfig,
  ResolvedTabsConfig,
  ScrollMode,
  StatusBarPosition,
  TabModifier,
  decodeKeyInput,
  getScrollMode,
  getSessionsConfig,
  getStatusBarPosition,
  getTabsConfig,
  loadConfig,
  setConfigValue
} from '../config'

export type TabShortcutAction = TabAction

export { extractProgramName }

const TAB_TITLE_MAX_WIDTH = 30

export function formatTabLabel(
  cwd: string,
  foregroundProgram?: string,
  maxWidth = TAB_TITLE_MAX_WIDTH,
  homeDir = os.homedir()
): string {
  const trimmedProgram = foregroundProgram?.trim() || ''
  const normalizedHome = homeDir ? homeDir.replace(/\/+$/, '') : ''
  const normalizedCwd = cwd ? (cwd === '/' ? '/' : cwd.replace(/\/+$/, '')) : ''
  let label = ''

  if (trimmedProgram) {
    label = path.basename(trimmedProgram)
  } else if (!normalizedCwd || normalizedCwd === '~' || (normalizedHome && normalizedCwd === normalizedHome)) {
    label = '~'
  } else if (normalizedCwd === '/') {
    label = '/'
  } else {
    label = path.basename(normalizedCwd) || '~'
  }

  if (label.length > maxWidth) {
    return maxWidth > 3 ? `${label.slice(0, maxWidth - 3)}...` : label.slice(0, maxWidth)
  }
  return label
}

function matchTabAction(
  modifier: TabModifier,
  key: string,
  config: ResolvedTabsConfig
): TabShortcutAction | null {
  const { shortcuts, modifiers } = config

  if (shortcuts.new && shortcuts.new.key === key && shortcuts.new.modifiers.includes(modifier)) {
    return { type: 'new' }
  }
  if (shortcuts.next && shortcuts.next.key === key && shortcuts.next.modifiers.includes(modifier)) {
    return { type: 'next' }
  }
  if (shortcuts.prev && shortcuts.prev.key === key && shortcuts.prev.modifiers.includes(modifier)) {
    return { type: 'prev' }
  }
  if (shortcuts.close && shortcuts.close.key === key && shortcuts.close.modifiers.includes(modifier)) {
    return { type: 'close' }
  }
  if (key >= '1' && key <= '9' && modifiers.includes(modifier)) {
    return { type: 'switch', index: parseInt(key, 10) - 1 }
  }
  return null
}

export function parseTabShortcut(
  chunk: string,
  tabsConfig?: ResolvedTabsConfig
): TabShortcutAction | null {
  const config = tabsConfig ?? getTabsConfig()
  const decoded = decodeKeyInput(chunk)
  if (!decoded) {
    return null
  }
  return matchTabAction(decoded.modifier, decoded.key, config)
}

export function getTabKeyboardInitSequence(tabsConfig: ResolvedTabsConfig): string {
  const enhancedKeyboard = tabsConfig.modifiers.length > 0
  const keyboardInit = enhancedKeyboard
    ? '\x1b[=0u\x1b[<u\x1b[<2u\x1b[>4;2m\x1b[>1u'
    : '\x1b[=0u\x1b[<u\x1b[<2u\x1b[>4;0m'
  return `\x1b[?1004h\x1b[?2031h${keyboardInit}\x1b[2J\x1b[H`
}

export class TabManager {
  private options: ShellOptions
  private tabsConfig: ResolvedTabsConfig
  private sessionsConfig: ResolvedSessionsConfig
  private scrollMode: ScrollMode
  private statusBarPosition: StatusBarPosition
  private sessions: ShellSession[] = []
  private activeIndex = -1
  private splitState: { direction: SplitDirection, firstIndex: number, secondIndex: number } | null = null
  private routineScheduler: RoutineScheduler
  private currentTheme: TerminalTheme | undefined
  private currentBgHex: string | undefined
  private wasRaw = false
  private isCleanedUp = false
  private isReloading = false
  private isCreatingTab = false
  private localClient: TerminalTransport | null = null
  private attachableTransport: AttachableTerminalTransport
  private transport: TerminalTransport
  private attachServer: AttachServer | null = null
  private remoteClients = new Set<RemoteClientTransport>()
  private unsubscribeData?: () => void
  private unsubscribeResize?: () => void
  private tabRefreshTimer: NodeJS.Timeout | null = null
  private checkpointTimer: NodeJS.Timeout | null = null
  private dirtyPersistTimer: NodeJS.Timeout | null = null
  private dirtyIncludeScreen = false
  private persistentSession: PersistentSessionOptions | undefined
  private isRestoringTabs = false
  private primaryTabCreated = false
  private suppressTabBarMouseUntilRelease = false
  private isHoveringTab = false
  private draggingTabIndex: number | null = null
  private dragMergeTargetIndex: number | null = null
  private dragSnapshots: TabBarHitTarget[] = []
  private customTabNames = new WeakMap<ShellSession, string>()
  private lastTabStatuses = new Map<ShellSession, SpinnerColor>()
  private localColorLevel = chalk.level

  private exitHandler = () => {
    this.cleanup()
  }

  private signalHandler = () => {
    this.cleanup()
    process.exit(0)
  }

  constructor(options: ShellOptions = {}) {
    const config = loadConfig()
    const { persistentSession, ...shellOptions } = options
    this.options = shellOptions
    const initialClient = options.headless ? null : (options.transport ?? new ProcessTerminalTransport())
    this.localClient = initialClient
    this.attachableTransport = new AttachableTerminalTransport(initialClient)
    this.transport = this.attachableTransport
    this.persistentSession = persistentSession
    this.tabsConfig = getTabsConfig({
      tabs: options.tabs ?? config.tabs,
      tabModifier: options.tabModifier ?? config.tabModifier ?? config.tab_modifier,
      shortcutModifiers: options.shortcutModifiers ?? config.shortcutModifiers ?? config.shortcut_modifiers
    })
    this.sessionsConfig = getSessionsConfig(options.sessions ?? config.sessions)
    this.scrollMode = options.scrollMode ?? getScrollMode(config)
    this.statusBarPosition = options.statusBarPosition ?? getStatusBarPosition(config)
    this.routineScheduler = new RoutineScheduler()
  }

  getSessions(): ShellSession[] {
    return [...this.sessions]
  }

  getActiveIndex(): number {
    return this.activeIndex
  }

  getActiveSession(): ShellSession | null {
    if (this.activeIndex < 0 || this.activeIndex >= this.sessions.length) {
      return null
    }
    return this.sessions[this.activeIndex]
  }

  private logEvent(event: string, data: Record<string, unknown> = {}): void {
    if (!this.persistentSession) return
    appendSessionEvent(this.persistentSession.id, {
      event,
      ...data
    })
  }

  private trackTabStatusChanges(): void {
    for (let i = 0; i < this.sessions.length; i++) {
      const session = this.sessions[i]
      const { color, hasActivity } = session.getTabStatus()
      const previousColor = this.lastTabStatuses.get(session)
      if (previousColor !== undefined && previousColor !== color) {
        const output = session.consumeLastTabStatusChangeOutput()
        this.logEvent('tab_status_changed', {
          tabId: session.getSessionId(),
          tabIndex: i + 1,
          label: this.getTabLabel(session),
          previousColor,
          color,
          hasActivity,
          active: i === this.activeIndex,
          ...(output ? { output } : {})
        })
      }
      this.lastTabStatuses.set(session, color)
    }
  }

  private getTabLabel(session: ShellSession): string {
    return this.customTabNames.get(session) || formatTabLabel(session.getCachedCwd(), session.getCachedForegroundProgram())
  }

  private isViewingSplit(): boolean {
    return Boolean(
      this.splitState &&
      (this.activeIndex === this.splitState.firstIndex || this.activeIndex === this.splitState.secondIndex)
    )
  }

  getTabBarItems(): TabBarItem[] {
    const viewingSplit = this.isViewingSplit()
    const mergeSourceIdx = this.draggingTabIndex
    const mergeTargetIdx = this.dragMergeTargetIndex
    const isMerging = mergeSourceIdx !== null && mergeTargetIdx !== null && mergeSourceIdx !== mergeTargetIdx
      && mergeSourceIdx >= 0 && mergeSourceIdx < this.sessions.length
      && mergeTargetIdx >= 0 && mergeTargetIdx < this.sessions.length

    const items: TabBarItem[] = []
    this.sessions.forEach((session, index) => {
      if (isMerging && index === mergeSourceIdx) {
        return
      }
      if (isMerging && index === mergeTargetIdx) {
        const draggedSession = this.sessions[mergeSourceIdx]
        items.push({
          index: index + 1,
          mergeIndex: mergeSourceIdx + 1,
          label: `${this.getTabLabel(session)} + ${this.getTabLabel(draggedSession)}`,
          active: true,
          focused: true,
          color: draggedSession.getTabStatus().color,
          hasActivity: false
        })
        return
      }
      const { color, hasActivity } = session.getTabStatus()
      const isSplitTab = Boolean(
        viewingSplit &&
        this.splitState &&
        (index === this.splitState.firstIndex || index === this.splitState.secondIndex)
      )
      items.push({
        index: index + 1,
        label: this.getTabLabel(session),
        active: index === this.activeIndex || isSplitTab,
        focused: index === this.activeIndex,
        color,
        hasActivity: index !== this.activeIndex && !isSplitTab && hasActivity
      })
    })
    items.push({
      index: -1,
      label: '+',
      active: false,
      isAddButton: true
    })
    return items
  }

  async start(): Promise<void> {
    const envTheme = detectThemeFromColorFgBg(process.env.COLORFGBG)

    if (this.transport.isTTY) {
      if (this.scrollMode === 'managed') {
        this.transport.write(`\x1b[?1049h${MANAGED_MOUSE_ENABLE}${OSC_22_TEXT_CURSOR}`)
      }
      this.transport.write(getTabKeyboardInitSequence(this.tabsConfig))
    }

    this.wasRaw = this.transport.isRaw
    this.transport.setRawMode(true)
    this.transport.resumeInput()

    this.unsubscribeData = this.transport.onData(async (chunk: string) => {
      await this.handleInput(chunk)
    })

    this.unsubscribeResize = this.transport.onResize((cols: number, totalRows: number) => {
      if (this.isViewingSplit()) {
        this.applySplitLayout()
        return
      }
      for (const session of this.sessions) {
        session.handleResize(cols, totalRows)
      }
    })

    if (envTheme) {
      this.currentTheme = envTheme
    }
    if (this.transport.isTTY && this.transport.isInputTTY) {
      this.transport.write(OSC_11_QUERY)
    }

    this.routineScheduler.start()

    process.on('exit', this.exitHandler)
    process.on('SIGINT', this.signalHandler)
    process.on('SIGTERM', this.signalHandler)
    process.on('SIGHUP', this.signalHandler)
    process.on('SIGQUIT', this.signalHandler)

    if (this.persistentSession) {
      markSessionActive(this.persistentSession.id, process.pid)
      this.startCheckpointTimer()
      this.logEvent('session_started', {
        pid: process.pid,
        restored: (this.persistentSession.saved?.tabs?.length ?? 0) > 0,
        savedTabCount: this.persistentSession.saved?.tabs?.length ?? 0
      })
    }

    const savedTabs = this.persistentSession?.saved?.tabs ?? []
    if (savedTabs.length > 0) {
      const targetActiveIndex = Math.max(
        0,
        Math.min(savedTabs.length - 1, this.persistentSession?.saved?.activeTabIndex ?? 0)
      )
      this.isRestoringTabs = true
      try {
        for (let i = 0; i < savedTabs.length; i++) {
          const tab = savedTabs[i]
          const tabCwd = tab.cwd && fs.existsSync(tab.cwd)
            ? tab.cwd
            : (this.options.cwd || process.cwd())
          await this.createTab(tabCwd, i === targetActiveIndex, tab)
        }
      } finally {
        this.isRestoringTabs = false
      }
      this.activeIndex = targetActiveIndex
      const savedSplit = this.persistentSession?.saved?.splitState
      if (
        savedSplit &&
        savedSplit.firstIndex >= 0 &&
        savedSplit.firstIndex < this.sessions.length &&
        savedSplit.secondIndex >= 0 &&
        savedSplit.secondIndex < this.sessions.length &&
        savedSplit.firstIndex !== savedSplit.secondIndex
      ) {
        if (targetActiveIndex === savedSplit.firstIndex || targetActiveIndex === savedSplit.secondIndex) {
          this.splitTabs(savedSplit.firstIndex, savedSplit.secondIndex, savedSplit.direction)
        } else {
          this.splitState = { ...savedSplit }
          this.getActiveSession()?.refreshStatusBar()
          this.persistSession(false)
        }
      } else {
        this.getActiveSession()?.refreshStatusBar()
        this.persistSession(false)
      }
    } else {
      await this.createTab(this.options.cwd || process.cwd())
    }

    if (this.persistentSession && this.options.enableAttachServer !== false) {
      this.attachServer = new AttachServer(getSessionAttachSocketPath(this.persistentSession.id), {
        onClientAttach: (client) => this.handleClientAttach(client),
        onClientDetach: (client) => this.handleClientDetach(client)
      })
      await this.attachServer.start()
    }
  }

  async createTab(cwd?: string, switchTo = true, restoredTab?: SavedTab): Promise<ShellSession | null> {
    if (this.isCreatingTab) return null
    this.isCreatingTab = true
    this.isHoveringTab = false

    try {
      const current = this.getActiveSession()
      const targetCwd = cwd || current?.getCwd() || process.cwd()
      const shouldActivate = this.isRestoringTabs ? switchTo : (switchTo || !current)
      const tabId = restoredTab?.id ?? (
        this.persistentSession && !this.primaryTabCreated
          ? this.persistentSession.id
          : generateSessionId()
      )
      this.primaryTabCreated = true
      const conversationsDir = (this.persistentSession && !process.env.HAL_CONVERSATIONS_DIR)
        ? getSessionTabConversationsDir(this.persistentSession.id, tabId)
        : this.options.conversationsDir
      const tabStateDir = this.persistentSession
        ? getSessionTabAppsDir(this.persistentSession.id, tabId)
        : this.options.tabStateDir

      if (shouldActivate && current) {
        current.detach()
      }

      const session = new ShellSession({
        ...this.options,
        statusBarPosition: this.statusBarPosition,
        transport: this.transport,
        cwd: targetCwd,
        managed: true,
        scrollMode: this.scrollMode,
        sessionId: tabId,
        persistentSessionId: this.persistentSession?.id,
        conversationsDir,
        tabStateDir,
        isolateConversation: !this.persistentSession && this.sessions.length > 0,
        restoredScreen: restoredTab?.screen,
        restoredPromptHistory: restoredTab?.promptHistory,
        restoredCommand: restoredTab?.runningCommand,
        restoredAppState: restoredTab?.appState,
        tabBarProvider: () => this.getTabBarItems(),
        onStateChange: () => {
          this.trackTabStatusChanges()
          this.scheduleTabBarRefresh()
        },
        onSessionDirty: (includeScreen = false) => this.scheduleDirtyPersist(includeScreen),
        getClaimedAgyConversationIds: (excludeId) => this.getClaimedAgyConversationIds(excludeId),
        getClaimedClaudeSessionIds: (excludeId) => this.getClaimedClaudeSessionIds(excludeId),
        onExit: (exitedSession) => this.handleSessionExit(exitedSession),
        onReload: (reloadCwd) => this.reloadAll(reloadCwd),
        onQuit: () => this.exitAll(),
        onTabAction: (action) => this.executeTabAction(action),
        onStatusBarPositionChange: (position) => this.setStatusBarPosition(position),
        tabController: this.getTabController()
      })

      this.sessions.push(session)
      const restoredName = restoredTab?.name?.trim()
      if (restoredName) {
        this.customTabNames.set(session, restoredName)
      }
      if (shouldActivate) {
        this.activeIndex = this.sessions.length - 1
      } else {
        session.detach()
      }

      if (this.currentTheme) {
        session.setTheme(this.currentTheme, this.currentBgHex)
      }

      await session.start()
      const createdIndex = this.sessions.indexOf(session)
      this.lastTabStatuses.set(session, session.getTabStatus().color)
      this.logEvent('tab_created', {
        tabId: session.getSessionId(),
        tabIndex: createdIndex + 1,
        label: this.getTabLabel(session),
        cwd: targetCwd,
        restored: Boolean(restoredTab)
      })
      if (!shouldActivate) {
        this.getActiveSession()?.refreshStatusBar()
      }
      if (!this.isRestoringTabs) {
        this.persistSession(false)
      }
      return session
    } finally {
      this.isCreatingTab = false
    }
  }

  private getClaimedAgyConversationIds(excludeSessionId: string): Set<string> {
    const claimed = new Set<string>()
    for (const session of this.sessions) {
      if (session.getSessionId() === excludeSessionId) continue
      const convId = session.getAgyConversationId()
      if (convId) {
        claimed.add(convId)
      }
    }
    return claimed
  }

  private getClaimedClaudeSessionIds(excludeSessionId: string): Set<string> {
    const claimed = new Set<string>()
    for (const session of this.sessions) {
      if (session.getSessionId() === excludeSessionId) continue
      const claudeId = session.getClaudeSessionId()
      if (claudeId) {
        claimed.add(claudeId)
      }
    }
    return claimed
  }

  private scheduleDirtyPersist(includeScreen = false): void {
    if (!this.persistentSession || this.isCleanedUp || this.isRestoringTabs) return
    if (includeScreen) {
      this.dirtyIncludeScreen = true
    }
    if (this.dirtyPersistTimer) {
      clearTimeout(this.dirtyPersistTimer)
    }
    this.dirtyPersistTimer = setTimeout(() => {
      this.dirtyPersistTimer = null
      const withScreen = this.dirtyIncludeScreen
      this.dirtyIncludeScreen = false
      if (!this.isCleanedUp && this.sessions.length > 0) {
        this.persistSession(withScreen)
      }
    }, isMockLLM() ? 10 : 250)
    this.dirtyPersistTimer.unref?.()
  }

  private startCheckpointTimer(): void {
    const intervalSec = this.sessionsConfig.checkpointIntervalSeconds
    if (!this.persistentSession || intervalSec <= 0 || this.checkpointTimer) {
      return
    }
    this.checkpointTimer = setInterval(() => {
      if (this.isCleanedUp || this.sessions.length === 0) return
      for (const session of this.sessions) {
        session.refreshAgyConversationId().catch(() => {})
        session.refreshClaudeSessionId()
      }
      this.persistSession(true)
    }, intervalSec * 1000)
    this.checkpointTimer.unref?.()
  }

  private persistSession(
    includeScreens: boolean,
    sessionsOverride?: ShellSession[],
    activeIndexOverride?: number
  ): void {
    if (!this.persistentSession) return
    const targetSessions = sessionsOverride ?? this.sessions
    if (targetSessions.length === 0) return

    const rawActiveIndex = activeIndexOverride ?? this.activeIndex
    const activeTabIndex = Math.max(0, Math.min(targetSessions.length - 1, rawActiveIndex))
    const tabs: SessionTabSaveRequest[] = targetSessions.map(session => {
      const runningCommand = includeScreens
        ? session.getRunningCommand()
        : session.getCachedRunningCommand()
      const appState = runningCommand ? session.getAppState(runningCommand) : undefined
      const cwd = includeScreens
        ? session.getCwd()
        : session.getCachedCwd()
      const name = this.customTabNames.get(session)
      return {
        id: session.getSessionId(),
        cwd,
        promptHistory: session.getPromptHistory(),
        ...(name ? { name } : {}),
        ...(runningCommand ? { runningCommand } : {}),
        ...(appState ? { appState } : {}),
        ...(includeScreens ? { screen: session.getSerializedScreen() } : {})
      }
    })

    const splitState = !sessionsOverride && this.splitState ? { ...this.splitState } : undefined

    saveSession({
      id: this.persistentSession.id,
      activeTabIndex,
      ...(splitState ? { splitState } : {}),
      tabs
    })
  }

  private computeSplitLayout(direction: SplitDirection): {
    first: ViewportBounds
    second: ViewportBounds
    dividerCol?: number
    dividerRow?: number
    contentStartRow: number
    contentRows: number
    totalCols: number
  } {
    const totalCols = Math.max(2, this.transport.cols)
    const totalRows = Math.max(2, this.transport.rows)
    const pos = this.getActiveSession()?.getStatusBarPosition() ?? this.statusBarPosition
    const barHeight = this.getActiveSession()?.getBaseBarHeight() ?? 3
    const contentStartRow = pos === 'top' ? barHeight + 1 : 1
    const contentRows = Math.max(1, totalRows - barHeight)

    if (direction === 'horizontal') {
      const dividerCol = Math.max(2, Math.floor(totalCols / 2) + 1)
      return {
        first: {
          rowOffset: contentStartRow - 1,
          colOffset: 0,
          rows: contentRows,
          cols: Math.max(1, dividerCol - 1)
        },
        second: {
          rowOffset: contentStartRow - 1,
          colOffset: dividerCol,
          rows: contentRows,
          cols: Math.max(1, totalCols - dividerCol)
        },
        dividerCol,
        contentStartRow,
        contentRows,
        totalCols
      }
    }

    const topRows = Math.max(1, Math.floor((contentRows - 1) / 2))
    const dividerRow = contentStartRow + topRows
    const bottomRows = Math.max(1, contentRows - topRows - 1)
    return {
      first: {
        rowOffset: contentStartRow - 1,
        colOffset: 0,
        rows: topRows,
        cols: totalCols
      },
      second: {
        rowOffset: dividerRow,
        colOffset: 0,
        rows: bottomRows,
        cols: totalCols
      },
      dividerRow,
      contentStartRow,
      contentRows,
      totalCols
    }
  }

  private drawSplitDivider(): void {
    if (!this.splitState || !this.transport.isTTY) return
    const layout = this.computeSplitLayout(this.splitState.direction)
    let seq = '\x1b7\x1b[?25l\x1b[90m'
    if (this.splitState.direction === 'horizontal' && layout.dividerCol) {
      for (let r = 0; r < layout.contentRows; r++) {
        seq += `\x1b[${layout.contentStartRow + r};${layout.dividerCol}H│`
      }
    } else if (this.splitState.direction === 'vertical' && layout.dividerRow) {
      seq += `\x1b[${layout.dividerRow};1H${'─'.repeat(layout.totalCols)}`
    }
    seq += '\x1b[0m\x1b8'
    this.transport.write(seq)
  }

  private applySplitLayout(): void {
    if (!this.splitState) return
    const { direction, firstIndex, secondIndex } = this.splitState
    const first = this.sessions[firstIndex]
    const second = this.sessions[secondIndex]
    if (!first || !second) return

    const layout = this.computeSplitLayout(direction)
    first.setViewportBounds(layout.first)
    second.setViewportBounds(layout.second)
    first.setPaneFocused(this.activeIndex === firstIndex)
    second.setPaneFocused(this.activeIndex === secondIndex)

    const unfocused = this.activeIndex === firstIndex ? second : first
    const focused = this.activeIndex === firstIndex ? first : second
    focused.setOnUnfocusedRepaint(undefined)
    unfocused.setOnOverlayClear(undefined)
    unfocused.setOnUnfocusedRepaint(() => {
      focused.focusCursor()
    })
    focused.setOnOverlayClear(() => {
      unfocused.repaintViewport()
      this.drawSplitDivider()
      focused.focusCursor()
    })
    unfocused.attach()
    focused.attach(() => {
      this.drawSplitDivider()
      this.reapplyHoverCursor()
      focused.refreshStatusBar()
      focused.focusCursor()
    })
  }

  splitTabs(
    firstIndex?: number,
    secondIndex?: number,
    direction: SplitDirection = 'horizontal'
  ): { ok: boolean, message: string, result?: TabSplitResult } {
    if (this.sessions.length < 2) {
      return { ok: false, message: 'At least 2 tabs are required to split.' }
    }
    const rawFirst = firstIndex ?? (this.activeIndex >= 0 ? this.activeIndex : 0)
    const rawSecond = secondIndex ?? ((rawFirst + 1) % this.sessions.length)
    if (
      rawFirst < 0 || rawFirst >= this.sessions.length ||
      rawSecond < 0 || rawSecond >= this.sessions.length ||
      rawFirst === rawSecond
    ) {
      return { ok: false, message: `Invalid tab indices for split (${rawFirst + 1}, ${rawSecond + 1}).` }
    }

    const [low, high] = rawFirst < rawSecond ? [rawFirst, rawSecond] : [rawSecond, rawFirst]
    for (let i = 0; i < this.sessions.length; i++) {
      if (i !== low && i !== high) {
        this.sessions[i].setPaneFocused(true)
        this.sessions[i].setViewportBounds(null)
        this.sessions[i].detach()
      }
    }

    this.splitState = { direction, firstIndex: low, secondIndex: high }
    if (this.activeIndex !== low && this.activeIndex !== high) {
      this.activeIndex = low
    }
    this.applySplitLayout()
    this.trackTabStatusChanges()
    this.persistSession(false)

    const allTabs = this.getTabInfoList()
    return {
      ok: true,
      message: `Split tabs ${low + 1} and ${high + 1} (${direction}).`,
      result: {
        direction,
        firstTab: allTabs[low],
        secondTab: allTabs[high],
        focusedTab: allTabs[this.activeIndex]
      }
    }
  }

  switchSplitPane(): TabInfo | null {
    if (!this.splitState) return null
    const { firstIndex, secondIndex } = this.splitState
    const nextIndex = this.activeIndex === firstIndex ? secondIndex : firstIndex
    const prev = this.getActiveSession()
    const next = this.sessions[nextIndex]
    if (!next) return null

    prev?.setPaneFocused(false)
    this.activeIndex = nextIndex
    next.setOnUnfocusedRepaint(undefined)
    prev?.setOnOverlayClear(undefined)
    prev?.setOnUnfocusedRepaint(() => {
      next.focusCursor()
    })
    if (prev) {
      next.setOnOverlayClear(() => {
        prev.repaintViewport()
        this.drawSplitDivider()
        next.focusCursor()
      })
    }
    next.setPaneFocused(true)
    next.refreshStatusBar()
    next.focusCursor()
    this.trackTabStatusChanges()
    this.persistSession(false)
    return this.getTabInfoList()[this.activeIndex] || null
  }

  unsplitTabs(): TabInfo | null {
    if (!this.splitState) return null
    const { firstIndex, secondIndex } = this.splitState
    const wasViewingSplit = this.isViewingSplit()
    const focused = this.getActiveSession()
    const otherIdx = this.activeIndex === firstIndex ? secondIndex : firstIndex
    const other = this.sessions[otherIdx]

    this.splitState = null
    if (wasViewingSplit) {
      other?.setOnUnfocusedRepaint(undefined)
      other?.setOnOverlayClear(undefined)
      other?.setPaneFocused(true)
      other?.setViewportBounds(null)
      other?.detach()

      focused?.setOnUnfocusedRepaint(undefined)
      focused?.setOnOverlayClear(undefined)
      focused?.setPaneFocused(true)
      focused?.setViewportBounds(null)
      focused?.attach(() => this.reapplyHoverCursor())
    }
    this.trackTabStatusChanges()
    this.persistSession(false)
    return this.getTabInfoList()[this.activeIndex] || null
  }

  private suspendSplitView(): void {
    if (!this.splitState) return
    const { firstIndex, secondIndex } = this.splitState
    for (const idx of [firstIndex, secondIndex]) {
      const s = this.sessions[idx]
      if (!s) continue
      s.setOnUnfocusedRepaint(undefined)
      s.setOnOverlayClear(undefined)
      s.setPaneFocused(true)
      s.setViewportBounds(null)
      s.detach()
    }
  }

  switchToTab(index: number): void {
    if (index < 0 || index >= this.sessions.length || index === this.activeIndex) {
      return
    }

    const previousIndex = this.activeIndex
    if (this.splitState) {
      const isTargetInSplit = index === this.splitState.firstIndex || index === this.splitState.secondIndex
      if (isTargetInSplit) {
        if (this.isViewingSplit()) {
          this.switchSplitPane()
          return
        }
        // Returning from a non-split tab to one of the split tabs: restore split view
        this.getActiveSession()?.detach()
        this.activeIndex = index
        this.applySplitLayout()
        this.logEvent('tab_switched', {
          fromIndex: previousIndex + 1,
          toIndex: index + 1,
          tabId: this.sessions[index].getSessionId(),
          label: this.getTabLabel(this.sessions[index])
        })
        this.trackTabStatusChanges()
        this.persistSession(false)
        return
      }
      // Switching to a tab outside the split: show it full-screen while preserving splitState
      if (this.isViewingSplit()) {
        this.suspendSplitView()
      } else {
        this.getActiveSession()?.detach()
      }
    } else {
      const previous = this.getActiveSession()
      if (previous) {
        previous.detach()
      }
    }

    this.activeIndex = index
    const next = this.getActiveSession()
    if (next) {
      next.attach(() => this.reapplyHoverCursor())
      this.logEvent('tab_switched', {
        fromIndex: previousIndex + 1,
        toIndex: index + 1,
        tabId: next.getSessionId(),
        label: this.getTabLabel(next)
      })
    }
    this.trackTabStatusChanges()
    this.persistSession(false)
  }

  nextTab(): void {
    if (this.sessions.length <= 1) return
    this.switchToTab((this.activeIndex + 1) % this.sessions.length)
  }

  prevTab(): void {
    if (this.sessions.length <= 1) return
    this.switchToTab((this.activeIndex - 1 + this.sessions.length) % this.sessions.length)
  }

  moveTab(fromIndex: number, toIndex: number): boolean {
    if (fromIndex < 0 || fromIndex >= this.sessions.length) {
      return false
    }
    const clampedTo = Math.max(0, Math.min(this.sessions.length - 1, toIndex))
    if (fromIndex === clampedTo) {
      return false
    }
    if (this.splitState) {
      this.unsplitTabs()
    }

    const activeSession = this.getActiveSession()
    const [movedSession] = this.sessions.splice(fromIndex, 1)
    this.sessions.splice(clampedTo, 0, movedSession)
    this.activeIndex = activeSession ? this.sessions.indexOf(activeSession) : -1
    this.logEvent('tab_moved', {
      fromIndex: fromIndex + 1,
      toIndex: clampedTo + 1,
      tabId: movedSession.getSessionId(),
      label: this.getTabLabel(movedSession)
    })
    this.getActiveSession()?.refreshStatusBar()
    this.persistSession(false)
    return true
  }

  renameTab(index: number, name: string): boolean {
    if (index < 0 || index >= this.sessions.length) {
      return false
    }
    const session = this.sessions[index]
    const previousLabel = this.getTabLabel(session)
    const trimmed = name.trim()
    if (trimmed) {
      this.customTabNames.set(session, trimmed)
    } else {
      this.customTabNames.delete(session)
    }
    const newLabel = this.getTabLabel(session)
    this.logEvent('tab_renamed', {
      tabId: session.getSessionId(),
      tabIndex: index + 1,
      previousLabel,
      newLabel
    })
    this.getActiveSession()?.refreshStatusBar()
    this.persistSession(false)
    return true
  }

  closeActiveTab(): void {
    const active = this.getActiveSession()
    if (!active) return
    active.terminate()
    this.handleSessionExit(active)
  }

  closeTabAt(index: number): void {
    if (index < 0 || index >= this.sessions.length) return
    if (index === this.activeIndex) {
      this.closeActiveTab()
      return
    }
    const target = this.sessions[index]
    target.terminate()
    this.handleSessionExit(target)
  }

  private getTabInfoList(): TabInfo[] {
    return this.sessions.map((session, idx) => {
      const cwd = session.getCachedCwd()
      const program = session.getCachedForegroundProgram()
      const { color } = session.getTabStatus()
      return {
        index: idx + 1,
        label: this.getTabLabel(session),
        cwd,
        ...(program ? { program } : {}),
        active: idx === this.activeIndex,
        status: color
      }
    })
  }

  private findTabIndex(target?: { index?: number, label?: string }): number {
    if (!target) return this.activeIndex
    if (target.index !== undefined) {
      const idx = target.index - 1
      return (idx >= 0 && idx < this.sessions.length) ? idx : -1
    }
    if (target.label) {
      const needle = target.label.trim().toLowerCase()
      if (!needle) return -1
      const infoList = this.getTabInfoList()
      const exactIdx = infoList.findIndex(t => t.label.toLowerCase() === needle)
      if (exactIdx !== -1) return exactIdx
      return infoList.findIndex(t => t.label.toLowerCase().includes(needle))
    }
    return this.activeIndex
  }

  setStatusBarPosition(position: StatusBarPosition, persist = true): void {
    this.statusBarPosition = position
    if (persist) {
      setConfigValue('status_bar_position', position, this.options.configPath)
    }
    for (const session of this.sessions) {
      session.setStatusBarPosition(position)
    }
    if (this.splitState) {
      this.applySplitLayout()
      this.drawSplitDivider()
    } else {
      this.getActiveSession()?.refreshStatusBar()
    }
  }

  getTabController(): TabController {
    return {
      listTabs: () => this.getTabInfoList(),
      openTab: async (options = {}) => {
        const count = Math.max(1, Math.min(9, options.count ?? 1))
        const switchTo = options.switchTo ?? true
        const createdSessions: ShellSession[] = []

        for (let i = 0; i < count; i++) {
          const activateThis = switchTo && i === count - 1
          const session = await this.createTab(options.cwd, activateThis)
          if (session) {
            createdSessions.push(session)
          }
        }

        const allTabs = this.getTabInfoList()
        return createdSessions
          .map(session => {
            const idx = this.sessions.indexOf(session)
            return idx >= 0 ? allTabs[idx] : null
          })
          .filter((item): item is TabInfo => item !== null)
      },
      switchTab: (target) => {
        if (target.direction === 'next') {
          this.nextTab()
          return this.getTabInfoList()[this.activeIndex] || null
        }
        if (target.direction === 'previous') {
          this.prevTab()
          return this.getTabInfoList()[this.activeIndex] || null
        }
        const idx = this.findTabIndex({ index: target.index, label: target.label })
        if (idx === -1) return null
        this.switchToTab(idx)
        return this.getTabInfoList()[this.activeIndex] || null
      },
      moveTab: (target): TabMoveResult | null => {
        const hasSource = target.index !== undefined || target.label !== undefined
        const fromIdx = this.findTabIndex(hasSource ? { index: target.index, label: target.label } : undefined)
        if (fromIdx === -1) return null

        let toIdx: number
        if (target.position !== undefined) {
          if (target.position < 1) return null
          toIdx = Math.max(0, Math.min(this.sessions.length - 1, target.position - 1))
        } else if (target.direction === 'left') {
          const steps = Math.max(1, target.steps ?? 1)
          toIdx = Math.max(0, fromIdx - steps)
        } else if (target.direction === 'right') {
          const steps = Math.max(1, target.steps ?? 1)
          toIdx = Math.min(this.sessions.length - 1, fromIdx + steps)
        } else {
          return null
        }

        const moved = this.moveTab(fromIdx, toIdx)
        const tab = this.getTabInfoList()[toIdx]
        if (!tab) return null

        return {
          tab,
          fromIndex: fromIdx + 1,
          toIndex: toIdx + 1,
          moved
        }
      },
      renameTab: (target): TabRenameResult | null => {
        const hasSource = target.index !== undefined || target.label !== undefined
        const idx = this.findTabIndex(hasSource ? { index: target.index, label: target.label } : undefined)
        if (idx === -1) return null

        const before = this.getTabInfoList()[idx]
        if (!before) return null

        if (!this.renameTab(idx, target.name)) return null
        const after = this.getTabInfoList()[idx]
        if (!after) return null

        return {
          tab: after,
          previousLabel: before.label,
          newLabel: after.label
        }
      },
      closeTab: (target): TabCloseResult => {
        const before = this.getTabInfoList()
        const idx = this.findTabIndex(target)
        if (idx === -1 || !before[idx]) {
          return { closed: [], remaining: before }
        }
        const closedInfo = before[idx]
        this.closeTabAt(idx)
        return {
          closed: [closedInfo],
          remaining: this.getTabInfoList()
        }
      },
      splitTabs: (options) => this.splitTabs(options?.firstIndex, options?.secondIndex, options?.direction ?? 'horizontal'),
      switchSplitPane: () => this.switchSplitPane(),
      unsplitTabs: () => this.unsplitTabs(),
      closeOtherTabs: (keep): TabCloseResult => {
        const before = this.getTabInfoList()
        const keepIdx = this.findTabIndex(keep)
        if (keepIdx === -1 || this.sessions.length <= 1) {
          return { closed: [], remaining: before }
        }
        const keptSession = this.sessions[keepIdx]
        const closedInfos: TabInfo[] = []
        const sessionsToClose: ShellSession[] = []

        this.sessions.forEach((session, idx) => {
          if (idx !== keepIdx) {
            closedInfos.push(before[idx])
            sessionsToClose.push(session)
          }
        })

        if (keepIdx !== this.activeIndex) {
          this.switchToTab(keepIdx)
        }

        for (const session of sessionsToClose) {
          const currentIdx = this.sessions.indexOf(session)
          if (currentIdx !== -1 && session !== keptSession) {
            this.closeTabAt(currentIdx)
          }
        }

        return {
          closed: closedInfos,
          remaining: this.getTabInfoList()
        }
      }
    }
  }

  private scheduleTabBarRefresh(): void {
    if (this.tabRefreshTimer) return
    this.tabRefreshTimer = setTimeout(() => {
      this.tabRefreshTimer = null
      this.getActiveSession()?.refreshStatusBar()
    }, isMockLLM() ? 5 : 40)
  }

  private handleSessionExit(exitedSession: ShellSession): void {
    if (this.isReloading || this.isCleanedUp) return

    const idx = this.sessions.indexOf(exitedSession)
    if (idx === -1) return

    if (this.splitState) {
      if (idx === this.splitState.firstIndex || idx === this.splitState.secondIndex) {
        const otherIdx = idx === this.splitState.firstIndex ? this.splitState.secondIndex : this.splitState.firstIndex
        const surviving = this.sessions[otherIdx]
        this.splitState = null
        surviving?.setOnUnfocusedRepaint(undefined)
        surviving?.setOnOverlayClear(undefined)
        surviving?.setPaneFocused(true)
        surviving?.setViewportBounds(null)
      } else {
        if (idx < this.splitState.firstIndex) this.splitState.firstIndex--
        if (idx < this.splitState.secondIndex) this.splitState.secondIndex--
      }
    }

    const wasActive = idx === this.activeIndex
    const closedLabel = this.getTabLabel(exitedSession)
    this.logEvent('tab_closed', {
      tabId: exitedSession.getSessionId(),
      tabIndex: idx + 1,
      label: closedLabel,
      wasActive
    })
    this.lastTabStatuses.delete(exitedSession)
    if (this.sessions.length === 1) {
      this.persistSession(true, [exitedSession], 0)
    }
    this.sessions.splice(idx, 1)

    if (this.sessions.length === 0) {
      this.activeIndex = -1
      this.cleanup()
      this.printRestoreHint()
      setTimeout(() => process.exit(0), isMockLLM() ? 0 : 10)
      return
    }

    if (wasActive) {
      this.activeIndex = Math.min(idx, this.sessions.length - 1)
      this.getActiveSession()?.attach()
    } else {
      if (idx < this.activeIndex) {
        this.activeIndex--
      }
      this.getActiveSession()?.refreshStatusBar()
    }
    this.persistSession(false)
  }

  private async executeTabAction(action: TabAction): Promise<void> {
    if (action.type === 'new') {
      await this.createTab()
    } else if (action.type === 'next') {
      this.nextTab()
    } else if (action.type === 'prev') {
      this.prevTab()
    } else if (action.type === 'close') {
      this.closeActiveTab()
    } else if (action.type === 'switch') {
      this.switchToTab(action.index)
    } else if (action.type === 'move') {
      this.getTabController().moveTab({
        position: action.position,
        direction: action.direction,
        steps: action.steps
      })
    } else if (action.type === 'split') {
      this.splitTabs(action.firstIndex, action.secondIndex, action.direction)
    } else if (action.type === 'split_switch') {
      this.switchSplitPane()
    } else if (action.type === 'unsplit') {
      this.unsplitTabs()
    }
  }

  private reapplyHoverCursor(): void {
    const active = this.getActiveSession()
    if (this.isHoveringTab && this.transport.isTTY && (!active || !active.isPtyMouseTrackingEnabled())) {
      this.transport.write(`${OSC_22_TEXT_CURSOR}${OSC_22_POINTER_CURSOR}`)
    }
  }

  private syncHoverCursorAt(
    col: number,
    row: number,
    active: ShellSession,
    forceWrite: boolean,
    hasLinkModifier: boolean
  ): void {
    if (active.isPtyMouseTrackingEnabled()) return
    const hoveringClickable =
      active.getTabIndexAt(col, row) !== null ||
      (hasLinkModifier && active.getLinkAtScreenPoint(col, row) !== null)
    if (!forceWrite && hoveringClickable === this.isHoveringTab) return
    this.isHoveringTab = hoveringClickable
    if (this.transport.isTTY) {
      if (hoveringClickable) {
        this.transport.write(forceWrite ? `${OSC_22_TEXT_CURSOR}${OSC_22_POINTER_CURSOR}` : OSC_22_POINTER_CURSOR)
      } else {
        this.transport.write(OSC_22_TEXT_CURSOR)
      }
    }
  }

  private startTabDrag(hitIndex: number, active: ShellSession): void {
    this.draggingTabIndex = hitIndex
    this.dragMergeTargetIndex = null
    this.dragSnapshots = active.getTabBarHitTargets().filter(t => t.index < this.sessions.length)
    if (this.transport.isTTY && !active.isPtyMouseTrackingEnabled()) {
      this.transport.write(OSC_22_GRABBING_CURSOR)
    }
  }

  private handleTabDragMotion(col: number, active: ShellSession): void {
    if (this.draggingTabIndex === null || this.dragSnapshots.length === 0) return

    let target = this.dragSnapshots.find(t => col >= t.startCol && col <= t.endCol)
    if (!target) {
      const first = this.dragSnapshots[0]
      const last = this.dragSnapshots[this.dragSnapshots.length - 1]
      if (col < first.startCol) {
        target = first
      } else if (col > last.endCol) {
        target = last
      } else {
        target = this.dragSnapshots.reduce((best, curr) => {
          const bestDist = Math.min(Math.abs(col - best.startCol), Math.abs(col - best.endCol))
          const currDist = Math.min(Math.abs(col - curr.startCol), Math.abs(col - curr.endCol))
          return currDist < bestDist ? curr : best
        })
      }
    }

    if (target.index === this.draggingTabIndex) {
      if (this.dragMergeTargetIndex !== null) {
        this.dragMergeTargetIndex = null
        active.refreshStatusBar()
      }
      return
    }

    const width = target.endCol - target.startCol + 1
    const edgeThreshold = Math.max(1, Math.floor(width * 0.25))
    const draggingRight = target.index > this.draggingTabIndex
    const pastMergeZone = draggingRight
      ? col >= target.endCol - edgeThreshold
      : col <= target.startCol + edgeThreshold

    if (!pastMergeZone) {
      if (this.dragMergeTargetIndex !== target.index) {
        this.dragMergeTargetIndex = target.index
        active.refreshStatusBar()
      }
      return
    }

    const fromIndex = this.draggingTabIndex
    const toIndex = target.index
    this.dragMergeTargetIndex = null
    if (this.moveTab(fromIndex, toIndex)) {
      this.draggingTabIndex = toIndex
      const updatedActive = this.getActiveSession() ?? active
      this.dragSnapshots = updatedActive.getTabBarHitTargets().filter(t => t.index < this.sessions.length)
    }
  }

  private finishTabDrag(col: number, row: number, active: ShellSession, hasLinkModifier: boolean): void {
    const dragFrom = this.draggingTabIndex
    const mergeTarget = this.dragMergeTargetIndex
    this.draggingTabIndex = null
    this.dragMergeTargetIndex = null
    this.dragSnapshots = []

    if (dragFrom !== null && mergeTarget !== null && dragFrom !== mergeTarget) {
      this.splitTabs(dragFrom, mergeTarget, 'horizontal')
    } else if (dragFrom !== null) {
      active.refreshStatusBar()
    }
    this.syncHoverCursorAt(col, row, this.getActiveSession() ?? active, true, hasLinkModifier)
  }

  private handleTabBarMouseInput(chunk: string, active: ShellSession): { consumed: boolean, remaining: string } {
    let consumed = false

    // eslint-disable-next-line no-control-regex
    const remaining = chunk.replace(/\x1b\[<(\d+);(\d+);(\d+)([Mm])/g, (match, btnStr: string, colStr: string, rowStr: string, kind: string) => {
      const button = parseInt(btnStr, 10)
      const col = parseInt(colStr, 10)
      const row = parseInt(rowStr, 10)
      const isRelease = kind === 'm'
      const isMotion = (button & 32) !== 0
      const isWheel = (button & 64) !== 0
      const baseButton = button & 0b11
      const hasLinkModifier = (button & 24) !== 0

      if (isWheel) {
        return match
      }

      // Hover motion (no button held): switch cursor to pointer over clickable tabs,
      // or over links when Ctrl/Alt is held.
      if (isMotion && !isRelease && baseButton === 3) {
        if (!active.isPtyMouseTrackingEnabled()) {
          this.syncHoverCursorAt(col, row, active, false, hasLinkModifier)
          consumed = true
          return ''
        }
        if (this.splitState) {
          const otherIdx = this.activeIndex === this.splitState.firstIndex ? this.splitState.secondIndex : this.splitState.firstIndex
          const otherBounds = this.sessions[otherIdx]?.getViewportBounds()
          if (
            otherBounds &&
            col >= otherBounds.colOffset + 1 &&
            col <= otherBounds.colOffset + otherBounds.cols &&
            row >= otherBounds.rowOffset + 1 &&
            row <= otherBounds.rowOffset + otherBounds.rows
          ) {
            this.switchSplitPane()
          }
        }
        return match
      }

      if (baseButton !== 0) {
        return match
      }

      if (!isRelease && !isMotion) {
        const hitIndex = active.getTabIndexAt(col, row)
        if (hitIndex !== null) {
          this.suppressTabBarMouseUntilRelease = true
          if (hitIndex === this.sessions.length) {
            void this.createTab()
          } else {
            this.switchToTab(hitIndex)
            const currentActive = this.getActiveSession() ?? active
            this.startTabDrag(hitIndex, currentActive)
          }
          consumed = true
          return ''
        }
        if (this.splitState) {
          const otherIdx = this.activeIndex === this.splitState.firstIndex ? this.splitState.secondIndex : this.splitState.firstIndex
          const otherBounds = this.sessions[otherIdx]?.getViewportBounds()
          if (
            otherBounds &&
            col >= otherBounds.colOffset + 1 &&
            col <= otherBounds.colOffset + otherBounds.cols &&
            row >= otherBounds.rowOffset + 1 &&
            row <= otherBounds.rowOffset + otherBounds.rows
          ) {
            this.switchSplitPane()
          }
        }
        return match
      }

      if (this.suppressTabBarMouseUntilRelease) {
        if (isMotion && !isRelease) {
          this.handleTabDragMotion(col, this.getActiveSession() ?? active)
        } else if (isRelease) {
          this.suppressTabBarMouseUntilRelease = false
          this.finishTabDrag(col, row, this.getActiveSession() ?? active, hasLinkModifier)
        }
        consumed = true
        return ''
      }

      if (isRelease) {
        this.syncHoverCursorAt(col, row, active, true, hasLinkModifier)
      }

      return match
    })

    return { consumed, remaining }
  }

  private async handleInput(rawChunk: string): Promise<void> {
    let chunk = rawChunk

    if (chunk.includes('\x1b[I') || chunk.includes('\x1b[O')) {
      const lastIn = chunk.lastIndexOf('\x1b[I')
      const lastOut = chunk.lastIndexOf('\x1b[O')
      if (lastIn > lastOut) {
        for (const session of this.sessions) {
          session.setFocused(true)
        }
        if (this.transport.isTTY && this.transport.isInputTTY) {
          this.transport.write(OSC_11_QUERY)
        }
      } else if (lastOut > lastIn) {
        for (const session of this.sessions) {
          session.setFocused(false)
        }
      }
      // eslint-disable-next-line no-control-regex
      chunk = chunk.replace(/\x1b\[[IO]/g, '')
      if (!chunk) {
        return
      }
    }

    if (chunk.includes('\x1b]11;') || chunk.includes('\x1b[?997;')) {
      const { theme, bgHex, cleaned } = parseOsc11Theme(chunk)
      if (theme) {
        this.currentTheme = theme
        this.currentBgHex = bgHex
        for (const session of this.sessions) {
          session.setTheme(theme, bgHex)
        }
      }
      chunk = cleaned
      if (!chunk) {
        return
      }
    }

    if (chunk.includes('\x1b[<')) {
      const active = this.getActiveSession()
      if (active) {
        const handled = this.handleTabBarMouseInput(chunk, active)
        if (handled.consumed) {
          chunk = handled.remaining
          if (!chunk) {
            return
          }
        }
      }
    }

    const tabAction = parseTabShortcut(chunk, this.tabsConfig)
    if (tabAction) {
      await this.executeTabAction(tabAction)
      return
    }

    const active = this.getActiveSession()
    if (active) {
      await active.handleInput(chunk)
    }
  }

  private exitAll(): void {
    this.cleanup()
    this.printRestoreHint()
    setTimeout(() => process.exit(0), isMockLLM() ? 0 : 10)
  }

  private printRestoreHint(): void {
    if (this.persistentSession) {
      console.log(chalk.green(formatSessionRestoreHint(this.persistentSession.id)))
    }
  }

  private reloadAll(cwd: string): void {
    const stripEnvKeys = new Set([
      'HAL_SHELL',
      'HAL_SHELL_SOCKET',
      'HAL_SHELL_TOKEN',
      'HAL_SESSION_ID',
      'HAL_TAB_STATE_DIR',
      'HAL_VIM_HELPER',
      'HAL_VIM_SESSION_INTERVAL',
      'HAL_VIM_RESTORE_SWAP',
      'HAL_VIM_RESTORING'
    ])
    const reloadEnv: Record<string, string> = {}

    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && !stripEnvKeys.has(key)) {
        reloadEnv[key] = value
      }
    }

    let signaledVim = false
    for (const session of this.sessions) {
      if (session.signalForegroundVimSave()) {
        signaledVim = true
      }
    }

    const finishReload = () => {
      this.isReloading = true
      this.logEvent('session_reloaded', {
        cwd,
        tabCount: this.sessions.length
      })
      if (!isMockLLM()) {
        stopSecurityServicesForReload()
      }
      this.cleanup()

      if (this.transport.isTTY) {
        this.transport.write('\x1b[2J\x1b[H')
      }

      process.on('SIGINT', () => {})
      const reloadArgs = this.persistentSession
        ? buildReloadArgs(process.argv.slice(1), this.persistentSession.id)
        : process.argv.slice(1)
      const child = spawn(process.execPath, reloadArgs, {
        cwd,
        env: reloadEnv,
        stdio: 'inherit'
      })
      child.on('exit', (code, signal) => {
        if (signal) {
          process.exit(1)
        }
        process.exit(code ?? 0)
      })
    }

    if (signaledVim) {
      setTimeout(finishReload, 100)
      return
    }
    finishReload()
  }

  private initializeClientTerminal(client: TerminalTransport): void {
    if (!client.isTTY) return
    if (this.scrollMode === 'managed') {
      client.write(`\x1b[?1049h${MANAGED_MOUSE_ENABLE}`)
    }
    client.write(getTabKeyboardInitSequence(this.tabsConfig))
    if (client.isInputTTY) {
      client.write(OSC_11_QUERY)
    }
  }

  private syncColorLevel(): void {
    const levels: number[] = []
    if (this.localClient?.isTTY) {
      levels.push(this.localColorLevel)
    }
    for (const remote of this.remoteClients) {
      if (remote.isTTY) {
        levels.push(remote.colorLevel)
      }
    }
    if (levels.length > 0) {
      chalk.level = Math.min(...levels) as 0 | 1 | 2 | 3
    }
  }

  private handleClientAttach(client: RemoteClientTransport): void {
    this.remoteClients.add(client)
    this.syncColorLevel()
    this.attachableTransport.attach(client)
    this.initializeClientTerminal(client)
    this.getActiveSession()?.attach()
  }

  private handleClientDetach(client: RemoteClientTransport): void {
    if (!this.remoteClients.delete(client)) {
      return
    }
    this.attachableTransport.detach(client)
    this.syncColorLevel()
  }

  private cleanup(): void {
    if (this.isCleanedUp) return
    this.isCleanedUp = true

    if (this.unsubscribeResize) {
      this.unsubscribeResize()
      this.unsubscribeResize = undefined
    }

    if (this.unsubscribeData) {
      this.unsubscribeData()
      this.unsubscribeData = undefined
    }

    try {
      if (this.transport.isTTY) {
        const managedCleanup = this.scrollMode === 'managed' ? `${MANAGED_MOUSE_DISABLE}\x1b[?1049l` : ''
        this.transport.write(`\x1b[?2004l\x1b[?1004l\x1b[?2031l\x1b[=0u\x1b[<u\x1b[<2u\x1b[>4;0m${managedCleanup}`)
      }
      if (this.transport.isInputTTY) {
        this.transport.setRawMode(this.wasRaw)
        this.transport.pauseInput()
      }
    } catch {
      // ignore
    }

    if (this.tabRefreshTimer) {
      clearTimeout(this.tabRefreshTimer)
      this.tabRefreshTimer = null
    }
    if (this.checkpointTimer) {
      clearInterval(this.checkpointTimer)
      this.checkpointTimer = null
    }
    if (this.dirtyPersistTimer) {
      clearTimeout(this.dirtyPersistTimer)
      this.dirtyPersistTimer = null
    }

    if (this.sessions.length > 0) {
      this.persistSession(true)
    }

    this.logEvent('session_ended', {
      reloading: this.isReloading,
      tabCount: this.sessions.length
    })
    this.lastTabStatuses.clear()

    for (const session of this.sessions) {
      session.terminate()
    }
    this.sessions = []
    this.activeIndex = -1

    if (this.persistentSession) {
      clearSessionActive(this.persistentSession.id)
    }

    if (this.attachServer) {
      this.attachServer.close(0)
      this.attachServer = null
    }
    this.remoteClients.clear()

    process.off('exit', this.exitHandler)
    process.off('SIGINT', this.signalHandler)
    process.off('SIGTERM', this.signalHandler)
    process.off('SIGHUP', this.signalHandler)
    process.off('SIGQUIT', this.signalHandler)

    this.routineScheduler.stop()
  }
}
