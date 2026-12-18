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
  TabBarItem,
  TerminalTheme,
  detectThemeFromColorFgBg,
  parseOsc11Theme
} from './spinner'
import { RoutineScheduler } from '../routines/scheduler'
import { isMockLLM } from '../llm'
import {
  TabCloseResult,
  TabController,
  TabInfo,
  TabMoveResult,
  TabRenameResult
} from '../tools/tabs'
import {
  MANAGED_MOUSE_DISABLE,
  MANAGED_MOUSE_ENABLE,
  OSC_22_POINTER_CURSOR,
  OSC_22_TEXT_CURSOR
} from '../tools/screen'
import {
  ResolvedSessionsConfig,
  ResolvedTabsConfig,
  ScrollMode,
  TabModifier,
  getScrollMode,
  getSessionsConfig,
  getTabsConfig,
  loadConfig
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

const TAB_KEY_ALT_MASK = 2
const TAB_KEY_CTRL_MASK = 4
const TAB_KEY_SUPER_MASK = 8
const TAB_KEY_META_MASK = 32
const TAB_KEY_IGNORED_MODIFIER_BITS = 1 | 64 | 128

function decodeTabShortcutModifier(modifier: number): TabModifier | null {
  if (modifier <= 1) return null
  const bits = (modifier - 1) & ~TAB_KEY_IGNORED_MODIFIER_BITS
  if (bits === TAB_KEY_CTRL_MASK) return 'ctrl'
  if (bits === TAB_KEY_ALT_MASK) return 'alt'
  if (bits === TAB_KEY_SUPER_MASK) return 'cmd'
  if (bits === TAB_KEY_META_MASK) return 'meta'
  return null
}

function decodeCodepointKey(code: number): string | null {
  if (code >= 65 && code <= 90) {
    return String.fromCharCode(code + 32)
  }
  if (code >= 32 && code <= 126) {
    return String.fromCharCode(code)
  }
  return null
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
  // eslint-disable-next-line no-control-regex
  const kittyMatch = chunk.match(/^\x1b\[(\d+)(?::\d*)*;(\d+)(?::(\d+))?u$/)
  // eslint-disable-next-line no-control-regex
  const modOtherMatch = chunk.match(/^\x1b\[27;(\d+);(\d+)~$/)

  if (chunk.length === 1) {
    const code = chunk.charCodeAt(0)
    if (code >= 1 && code <= 26) {
      const key = String.fromCharCode(code + 96)
      return matchTabAction('ctrl', key, config)
    }
  }

  if (chunk.length === 2 && chunk[0] === '\x1b') {
    const key = chunk[1].toLowerCase()
    return matchTabAction('alt', key, config)
  }

  // Kitty keyboard protocol (\x1b[<codepoint>;<mod>u) and xterm modifyOtherKeys (\x1b[27;<mod>;<codepoint>~)
  if (kittyMatch) {
    const code = parseInt(kittyMatch[1], 10)
    const modifier = parseInt(kittyMatch[2], 10)
    const event = kittyMatch[3]
    const decodedModifier = decodeTabShortcutModifier(modifier)
    const decodedKey = decodeCodepointKey(code)
    if (event === '3' || !decodedModifier || !decodedKey) {
      return null
    }
    return matchTabAction(decodedModifier, decodedKey, config)
  }

  if (modOtherMatch) {
    const modifier = parseInt(modOtherMatch[1], 10)
    const code = parseInt(modOtherMatch[2], 10)
    const decodedModifier = decodeTabShortcutModifier(modifier)
    const decodedKey = decodeCodepointKey(code)
    if (!decodedModifier || !decodedKey) {
      return null
    }
    return matchTabAction(decodedModifier, decodedKey, config)
  }

  return null
}

export function getTabKeyboardInitSequence(tabsConfig: ResolvedTabsConfig): string {
  const enhancedKeyboard = tabsConfig.modifiers.length > 0
  const keyboardInit = enhancedKeyboard
    ? '\x1b[=0u\x1b[<u\x1b[<2u\x1b[>4;2m\x1b[>1u'
    : '\x1b[=0u\x1b[<u\x1b[<2u\x1b[>4;0m'
  return `\x1b[?1004h${keyboardInit}\x1b[2J\x1b[H`
}

export class TabManager {
  private options: ShellOptions
  private tabsConfig: ResolvedTabsConfig
  private sessionsConfig: ResolvedSessionsConfig
  private scrollMode: ScrollMode
  private sessions: ShellSession[] = []
  private activeIndex = -1
  private routineScheduler: RoutineScheduler
  private currentTheme: TerminalTheme | undefined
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
      tabModifier: options.tabModifier ?? config.tabModifier ?? config.tab_modifier
    })
    this.sessionsConfig = getSessionsConfig(options.sessions ?? config.sessions)
    this.scrollMode = options.scrollMode ?? getScrollMode(config)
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

  getTabBarItems(): TabBarItem[] {
    const items: TabBarItem[] = this.sessions.map((session, index) => {
      const { color, hasActivity } = session.getTabStatus()
      return {
        index: index + 1,
        label: this.getTabLabel(session),
        active: index === this.activeIndex,
        color,
        hasActivity: index !== this.activeIndex && hasActivity
      }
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
        this.transport.write(`\x1b[?1049h${MANAGED_MOUSE_ENABLE}`)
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
      if (this.options.enableAttachServer !== false) {
        this.attachServer = new AttachServer(getSessionAttachSocketPath(this.persistentSession.id), {
          onClientAttach: (client) => this.handleClientAttach(client),
          onClientDetach: (client) => this.handleClientDetach(client)
        })
        await this.attachServer.start()
      }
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
      this.getActiveSession()?.refreshStatusBar()
      this.persistSession(false)
      return
    }

    await this.createTab(this.options.cwd || process.cwd())
  }

  async createTab(cwd?: string, switchTo = true, restoredTab?: SavedTab): Promise<ShellSession | null> {
    if (this.isCreatingTab) return null
    this.isCreatingTab = true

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
        session.setTheme(this.currentTheme)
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

    saveSession({
      id: this.persistentSession.id,
      activeTabIndex,
      tabs
    })
  }

  switchToTab(index: number): void {
    if (index < 0 || index >= this.sessions.length || index === this.activeIndex) {
      return
    }

    const previousIndex = this.activeIndex
    const previous = this.getActiveSession()
    if (previous) {
      previous.detach()
    }

    this.activeIndex = index
    const next = this.getActiveSession()
    if (next) {
      next.attach()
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
    }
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

      if (isWheel) {
        return match
      }

      // Hover motion (no button held): switch cursor to pointer over clickable tabs
      if (isMotion && !isRelease && baseButton === 3) {
        if (!active.isPtyMouseTrackingEnabled()) {
          const hoveringTab = active.getTabIndexAt(col, row) !== null
          if (hoveringTab !== this.isHoveringTab) {
            this.isHoveringTab = hoveringTab
            if (this.transport.isTTY) {
              this.transport.write(hoveringTab ? OSC_22_POINTER_CURSOR : OSC_22_TEXT_CURSOR)
            }
          }
          consumed = true
          return ''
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
          }
          consumed = true
          return ''
        }
        return match
      }

      if (this.suppressTabBarMouseUntilRelease) {
        if (isRelease) {
          this.suppressTabBarMouseUntilRelease = false
        }
        consumed = true
        return ''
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

    if (chunk.includes('\x1b]11;')) {
      const { theme, cleaned } = parseOsc11Theme(chunk)
      if (theme) {
        this.currentTheme = theme
        for (const session of this.sessions) {
          session.setTheme(theme)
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
        this.transport.write(`\x1b[?2004l\x1b[?1004l\x1b[=0u\x1b[<u\x1b[<2u\x1b[>4;0m${managedCleanup}`)
      }
      if (this.transport.isInputTTY) {
        this.transport.setRawMode(this.wasRaw)
        this.transport.pauseInput()
      }
    } catch {
      // ignore
    }

    process.off('exit', this.exitHandler)
    process.off('SIGINT', this.signalHandler)
    process.off('SIGTERM', this.signalHandler)
    process.off('SIGHUP', this.signalHandler)
    process.off('SIGQUIT', this.signalHandler)

    this.routineScheduler.stop()
  }
}
