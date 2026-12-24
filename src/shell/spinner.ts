import chalk from 'chalk'
import stripAnsi from 'strip-ansi'
import { StatusBarPosition } from '../config'
import { ProcessTerminalTransport, TerminalTransport } from './transport'

export type SpinnerColor = 'green' | 'orange' | 'yellow' | 'red'
export type SpinnerStatus = 'Watching' | 'Working' | 'Thinking' | 'Waiting' | 'Ask' | 'Response' | 'Failed' | 'Listening' | 'Running' | 'Error' | 'Warning'
type ChatHistoryRole = 'user' | 'hal' | 'action'
export type TerminalTheme = 'light' | 'dark'

export interface ChatHistoryLine {
  role: ChatHistoryRole
  text: string
  isContinuation?: boolean
}

export interface TabBarItem {
  index: number
  label: string
  active: boolean
  focused?: boolean
  color?: SpinnerColor
  hasActivity?: boolean
  isAddButton?: boolean
  mergeIndex?: number
}

export interface TabBarHitTarget {
  index: number
  startCol: number
  endCol: number
  startRow: number
  endRow: number
}

export interface OverlaySelectionRange {
  startRow: number
  startCol: number
  endRow: number
  endCol: number
}

interface TabBarColSpan {
  index: number
  startCol: number
  endCol: number
}

interface TabStripSpan {
  index: number
  offset: number
  len: number
}

export interface SpinnerStatusSnapshot {
  state: 'idle' | 'busy' | 'done'
  status: SpinnerStatus
  color: SpinnerColor
  message: string
  runningCmd: string
}

interface ThemePalette {
  bg: string
  text: string
  userText: string
  accent: string
  activeTabText: string
  activeTabBorder: string
  success: string
  muted: string
  rule: string
  warn: string
  danger: string
  corrected: string
}

const HAL_EYE = '⦿'
const TAB_STATUS_DOT = '●'
const TAB_UNFOCUSED_DOT = '○'
const BULLET = '•'
const ARROW_UP = '↑'
const ARROW_DOWN = '↓'
const OVERFLOW_LEFT = '‹'
const OVERFLOW_RIGHT = '›'

const BORDER_TOP_LEFT = '┏'
const BORDER_TOP_RIGHT = '┓'
const BORDER_BOTTOM_LEFT = '┗'
const BORDER_BOTTOM_RIGHT = '┛'
const BORDER_HORIZONTAL = '━'
const BORDER_VERTICAL = '┃'

const TAB_INACTIVE_TOP_LEFT = '┌'
const TAB_INACTIVE_TOP_RIGHT = '┐'
const TAB_INACTIVE_BOTTOM_JUNCTION = '┷'
const TAB_INACTIVE_HORIZONTAL = '─'
const TAB_INACTIVE_VERTICAL = '│'

const BASE_BAR_HEIGHT = 1
const TOP_BASE_BAR_HEIGHT = 3
const BASE_DIALOG_HEIGHT = 2
const TOP_BASE_DIALOG_HEIGHT = 4
const USER_PREFIX = `you ${OVERFLOW_RIGHT} `
const WAIT_BLINK_INTERVAL_MS = 550

const THEMES: Record<TerminalTheme, ThemePalette> = {
  light: {
    bg: '#e4e4e4',
    text: '#1f1f1f',
    userText: '#0b5394',
    accent: '#00668c',
    activeTabText: '#000000',
    activeTabBorder: '#1f90b8',
    success: '#1b7f37',
    muted: '#5c5c5c',
    rule: '#a8a8a8',
    warn: '#d97706',
    danger: '#c01c28',
    corrected: '#7b1fa2'
  },
  dark: {
    bg: '#2b2b2b',
    text: '#e6e6e6',
    userText: '#6cb6ff',
    accent: '#56d4dd',
    activeTabText: '#ffffff',
    activeTabBorder: '#9bf4fb',
    success: '#57d176',
    muted: '#a0a0a0',
    rule: '#5a5a5a',
    warn: '#f0a04b',
    danger: '#ff6b6b',
    corrected: '#c792ea'
  }
}

export const OSC_11_QUERY = '\x1b]11;?\x07'

export function detectThemeFromColorFgBg(colorFgBg?: string): TerminalTheme | undefined {
  if (!colorFgBg) return undefined
  const parts = colorFgBg.split(';').map(part => part.trim()).filter(Boolean)
  if (parts.length === 0) return undefined
  const bg = parseInt(parts[parts.length - 1], 10)
  if (isNaN(bg)) return undefined
  if ((bg >= 0 && bg <= 6) || bg === 8) return 'dark'
  if (bg === 7 || (bg >= 9 && bg <= 15)) return 'light'
  return undefined
}

export function parseOsc11Theme(input: string): { theme?: TerminalTheme, cleaned: string } {
  // eslint-disable-next-line no-control-regex
  const osc11Regex = /\x1b\]11;rgba?:([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})(?:\/[0-9a-fA-F]{1,4})?(?:\x07|\x1b\\)/g
  // eslint-disable-next-line no-control-regex
  const csi997Regex = /\x1b\[\?997;([12])n/g
  let theme: TerminalTheme | undefined
  let cleaned = input.replace(osc11Regex, (_match, rHex: string, gHex: string, bHex: string) => {
    const r = parseInt(rHex, 16) / ((1 << (rHex.length * 4)) - 1)
    const g = parseInt(gHex, 16) / ((1 << (gHex.length * 4)) - 1)
    const b = parseInt(bHex, 16) / ((1 << (bHex.length * 4)) - 1)
    const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b
    theme = luminance < 0.5 ? 'dark' : 'light'
    return ''
  })
  cleaned = cleaned.replace(csi997Regex, (_match, mode: string) => {
    theme = mode === '1' ? 'dark' : 'light'
    return ''
  })
  return { theme, cleaned }
}

export class Spinner {
  private state: 'idle' | 'busy' | 'done' = 'idle'
  private message = ''
  private status: SpinnerStatus = 'Watching'
  private color: SpinnerColor = 'green'
  private paused = false
  private promptMode = false
  private promptText = ''
  private promptCursor = 0
  private runningCmd = ''
  private barHeight = BASE_BAR_HEIGHT
  private responseMode = false
  private responseLines: string[] = []
  private allResponseLines: string[] = []
  private responseScrollOffset = 0
  private chatMode = false
  private chatHistory: ChatHistoryLine[] = []
  private chatThinking = false
  private chatThinkingMsg = 'Thinking'
  private chatScrollOffset = 0
  private alertMode = false
  private alertLines: string[] = []
  private alertPrompt = ''
  private alertScrollOffset = 0
  private alertStatus: SpinnerStatus = 'Warning'
  private alertColor: SpinnerColor = 'red'
  private shortcutHint = 'Ctrl + Space'
  private theme: TerminalTheme = 'light'
  private position: StatusBarPosition = 'bottom'
  private overlayClearHandler?: (startRow: number, endRow: number) => void
  private cursorPositionProvider?: () => { row: number, col: number } | null
  private cursorHiddenProvider?: () => boolean
  private tabBarProvider?: () => TabBarItem[]
  private tabBarHitTargets: TabBarHitTarget[] = []
  private stateChangeHandler?: () => void
  private savedCursorPos: { row: number, col: number } | null = null
  private consoleScrollOffset = 0
  private consoleScrollTotal = 0
  private blinkTimer: ReturnType<typeof setInterval> | null = null
  private blinkOn = true
  private voiceMessage: { text: string, color?: SpinnerColor } | null = null
  private voiceTimer: ReturnType<typeof setTimeout> | null = null
  private voiceMarqueeOffset = 0
  private voiceMarqueeTimer: ReturnType<typeof setInterval> | null = null
  private cveAlert: string | null = null
  private cveMarqueeOffset = 0
  private cveMarqueeTimer: ReturnType<typeof setInterval> | null = null
  private overlaySelection: OverlaySelectionRange | null = null
  private renderedOverlayRows = new Map<number, { text: string, startCol: number }>()
  private transport: TerminalTransport

  constructor(position: StatusBarPosition = 'bottom', transport: TerminalTransport = new ProcessTerminalTransport()) {
    this.position = position
    this.transport = transport
    this.barHeight = this.getBaseBarHeight()
  }

  getBaseBarHeight(): number {
    return this.position === 'top' ? TOP_BASE_BAR_HEIGHT : BASE_BAR_HEIGHT
  }

  private getBaseDialogHeight(): number {
    return this.position === 'top' ? TOP_BASE_DIALOG_HEIGHT : BASE_DIALOG_HEIGHT
  }

  private getResponseVisibleRowCount(): number {
    return Math.max(1, this.barHeight)
  }

  getPosition(): StatusBarPosition {
    return this.position
  }

  setPosition(position: StatusBarPosition) {
    this.position = position
    if (!this.chatMode && !this.alertMode && !this.responseMode && !this.promptMode) {
      this.barHeight = this.getBaseBarHeight()
    }
  }

  private getRowForIndex(i: number, height: number, totalRows: number): number {
    if (this.position === 'top') {
      return 1 + i
    }
    return totalRows - height + 1 + i
  }

  private getScrollRegionSeq(height: number, totalRows: number): string {
    if (this.position === 'top') {
      const top = Math.min(totalRows, height + 1)
      return `\x1b[${top};${totalRows}r`
    }
    const bottom = Math.max(1, totalRows - height)
    return `\x1b[1;${bottom}r`
  }

  private palette(): ThemePalette {
    return THEMES[this.theme]
  }

  getTheme(): TerminalTheme {
    return this.theme
  }

  setTheme(theme: TerminalTheme) {
    if (this.theme === theme) return
    this.theme = theme
    if (this.paused) return
    if (this.alertMode) {
      this.renderAlert()
    } else {
      this.refresh()
    }
  }

  setOverlayClearHandler(handler?: (startRow: number, endRow: number) => void) {
    this.overlayClearHandler = handler
  }

  setCursorPositionProvider(provider?: () => { row: number, col: number } | null) {
    this.cursorPositionProvider = provider
  }

  setCursorHiddenProvider(provider?: () => boolean) {
    this.cursorHiddenProvider = provider
  }

  setTabBarProvider(provider?: () => TabBarItem[]) {
    this.tabBarProvider = provider
    if (!provider) {
      this.tabBarHitTargets = []
    }
  }

  getTabBarHitTargets(): TabBarHitTarget[] {
    return this.tabBarHitTargets.map(target => ({ ...target }))
  }

  getTabIndexAt(col: number, row: number): number | null {
    for (const target of this.tabBarHitTargets) {
      if (row >= target.startRow && row <= target.endRow && col >= target.startCol && col <= target.endCol) {
        return target.index
      }
    }
    return null
  }

  private setTabBarHitTargets(spans: TabBarColSpan[], startRow: number, endRow: number) {
    if (spans.length === 0 || endRow < startRow) {
      this.tabBarHitTargets = []
      return
    }
    this.tabBarHitTargets = spans.map(span => ({
      index: span.index,
      startCol: span.startCol,
      endCol: span.endCol,
      startRow,
      endRow
    }))
  }

  setStateChangeHandler(handler?: () => void) {
    this.stateChangeHandler = handler
  }

  getStatusColor(): SpinnerColor {
    return this.color
  }

  getStatus(): SpinnerStatus {
    return this.status
  }

  private notifyStateChange() {
    this.stateChangeHandler?.()
  }

  private getCursorSaveRestore(): { save: string, restore: string } {
    const pos = this.cursorPositionProvider?.()
    if (pos && pos.row >= 1 && pos.col >= 1) {
      return {
        save: '',
        restore: `\x1b[${pos.row};${pos.col}H`
      }
    }
    return {
      save: '\x1b7',
      restore: '\x1b8'
    }
  }

  setShortcutHint(shortcut?: string) {
    if (!shortcut || shortcut === 'none') {
      this.shortcutHint = 'Ctrl + Space'
      return
    }
    const formatPart = (part: string) => {
      const trimmed = part.trim()
      return trimmed.charAt(0).toUpperCase() + trimmed.slice(1)
    }
    const bindings = shortcut
      .split(' / ')
      .map(binding => binding.split('+').map(formatPart).filter(Boolean))
      .filter(parts => parts.length > 0)

    if (bindings.length > 1 && bindings.every(parts => parts.length === 2 && parts[1] === bindings[0][1])) {
      this.shortcutHint = `${bindings.map(parts => parts[0]).join('/')} + ${bindings[0][1]}`
      return
    }

    this.shortcutHint = bindings.map(parts => parts.join(' + ')).join(' / ')
  }

  getShortcutHint(): string {
    return this.shortcutHint
  }

  setConsoleScrollIndicator(offset: number, total: number, render = true) {
    const nextOffset = Math.max(0, Math.floor(offset))
    const nextTotal = Math.max(nextOffset, Math.floor(total))
    if (this.consoleScrollOffset === nextOffset && this.consoleScrollTotal === nextTotal) {
      return
    }
    this.consoleScrollOffset = nextOffset
    this.consoleScrollTotal = nextTotal
    if (render && !this.paused && !this.chatMode && !this.alertMode && !this.promptMode && !this.responseMode) {
      this.refresh()
    }
  }

  getConsoleScrollOffset(): number {
    return this.consoleScrollOffset
  }

  setupScrollRegion() {
    if (this.paused) return
    const rows = this.transport.rows
    const baseHeight = this.getBaseBarHeight()
    const { save, restore } = this.getCursorSaveRestore()

    if (rows <= baseHeight) return
    if (this.position === 'top') {
      this.transport.write(`${save}\x1b[${baseHeight + 1};${rows}r${restore}`)
    } else {
      this.transport.write(`\n\x1b[1A${save}\x1b[1;${rows - baseHeight}r${restore}`)
    }
  }

  applyScrollRegion() {
    if (this.paused) return
    const rows = this.transport.rows
    const baseHeight = this.getBaseBarHeight()
    const { save, restore } = this.getCursorSaveRestore()

    if (rows <= baseHeight) return
    const seq = this.getScrollRegionSeq(this.barHeight, rows)
    this.transport.write(`${save}${seq}${restore}`)
  }

  pause() {
    this.paused = true
    this.stopBlinkTimer()
  }

  resume() {
    this.paused = false
    this.applyScrollRegion()
    this.refresh()
  }

  private stopBlinkTimer() {
    if (this.blinkTimer) {
      clearInterval(this.blinkTimer)
      this.blinkTimer = null
    }
    this.blinkOn = true
  }

  private syncBlinkTimer() {
    const shouldBlink = !this.paused &&
      !this.chatMode &&
      !this.alertMode &&
      !this.responseMode &&
      !this.promptMode &&
      this.status === 'Waiting'

    if (shouldBlink) {
      if (!this.blinkTimer) {
        this.blinkOn = true
        this.blinkTimer = setInterval(() => {
          this.blinkOn = !this.blinkOn
          this.refresh()
        }, WAIT_BLINK_INTERVAL_MS)
        this.blinkTimer.unref?.()
      }
    } else {
      this.stopBlinkTimer()
    }
  }

  private formatEyeStatus(eye: string, statusText: string): string {
    return this.position === 'top' ? `${statusText} ${eye}` : `${eye} ${statusText}`
  }

  private formatStatusWithDetail(statusPart: string, detailStyled?: string): string {
    const bullet = chalk.hex(this.palette().rule)(BULLET)
    if (!detailStyled) return statusPart
    if (this.position === 'top') {
      return `${detailStyled} ${bullet} ${statusPart}`
    }
    return `${statusPart} ${bullet} ${detailStyled}`
  }

  isIdleWatching(): boolean {
    return this.state === 'idle' &&
      !this.promptMode &&
      !this.chatMode &&
      !this.alertMode &&
      !this.responseMode &&
      this.status === 'Watching' &&
      this.color === 'green' &&
      this.message === '' &&
      this.runningCmd === ''
  }

  getStatusSnapshot(): SpinnerStatusSnapshot {
    return {
      state: this.state,
      status: this.status,
      color: this.color,
      message: this.message,
      runningCmd: this.runningCmd
    }
  }

  restoreStatusSnapshot(snapshot: SpinnerStatusSnapshot) {
    this.clearExtraRows(this.getBaseBarHeight())
    this.responseMode = false
    this.responseLines = []
    this.overlaySelection = null
    this.renderedOverlayRows.clear()
    this.chatMode = false
    this.alertMode = false
    this.promptMode = false
    this.state = snapshot.state
    this.status = snapshot.status
    this.color = snapshot.color
    this.message = snapshot.message
    this.runningCmd = snapshot.runningCmd
    this.refresh()
  }

  idle(force = false) {
    if (this.state === 'done' && !force) return
    if (this.state === 'busy' && !force) return
    if (this.promptMode && !force) return
    if (this.chatMode && !force) return
    if (this.alertMode && !force) return
    this.clearExtraRows(this.getBaseBarHeight())
    this.responseMode = false
    this.responseLines = []
    this.overlaySelection = null
    this.renderedOverlayRows.clear()
    this.chatMode = false
    this.chatHistory = []
    this.chatThinking = false
    this.chatScrollOffset = 0
    this.alertMode = false
    this.alertLines = []
    this.alertPrompt = ''
    this.alertScrollOffset = 0
    this.state = 'idle'
    this.promptMode = false
    this.runningCmd = ''
    if (this.cveAlert) {
      this.message = this.getCveDisplayMessage()
      this.status = 'Warning'
      this.color = 'orange'
    } else {
      this.message = ''
      this.status = 'Watching'
      this.color = 'green'
    }
    this.syncCveMarqueeTimer()
    this.refresh()
  }

  private getCveMaxWidth(): number {
    const targetWidth = Math.max(40, (this.transport.cols || 80) - 1)
    const tabs = this.tabBarProvider?.() || []
    const tabsWidth = tabs.reduce((sum, tab) => sum + (tab.isAddButton ? 5 : tab.label.length + 7), 0)
    const reservedForTabs = tabs.length > 0
      ? (this.position === 'top' ? Math.min(Math.floor(targetWidth * 0.5), tabsWidth) : 0)
      : 0
    const minGap = tabs.length > 0 && this.position === 'top' ? 6 : 0
    return Math.max(24, targetWidth - 4 - 12 - 3 - reservedForTabs - minGap)
  }

  private getMarqueeSlice(text: string, maxLen: number, offset: number): string {
    if (maxLen <= 0) return ''
    if (text.length <= maxLen) return text
    const padded = `${text}   •   `
    const start = offset % padded.length
    return `${padded}${padded}`.slice(start, start + maxLen)
  }

  private getCveDisplayMessage(): string {
    if (!this.cveAlert) return ''
    return this.getMarqueeSlice(this.cveAlert, this.getCveMaxWidth(), this.cveMarqueeOffset)
  }

  private syncCveMarqueeTimer(): void {
    const maxLen = this.getCveMaxWidth()
    const shouldRun = Boolean(
      this.cveAlert &&
      this.cveAlert.length > maxLen &&
      this.state === 'idle' &&
      !this.paused &&
      !this.chatMode &&
      !this.alertMode &&
      !this.responseMode &&
      !this.promptMode
    )
    if (!shouldRun) {
      if (this.cveMarqueeTimer) {
        clearInterval(this.cveMarqueeTimer)
        this.cveMarqueeTimer = null
      }
      return
    }
    if (!this.cveMarqueeTimer) {
      this.cveMarqueeTimer = setInterval(() => {
        if (!this.cveAlert || this.state !== 'idle' || this.paused) {
          this.syncCveMarqueeTimer()
          return
        }
        this.cveMarqueeOffset += 1
        this.message = this.getCveDisplayMessage()
        this.refresh()
      }, 333)
      this.cveMarqueeTimer.unref?.()
    }
  }

  setCveAlert(message: string | null) {
    if (this.cveAlert !== message) {
      this.cveMarqueeOffset = 0
    }
    this.cveAlert = message
    if (this.state === 'idle' && !this.promptMode && !this.chatMode && !this.alertMode && !this.responseMode) {
      this.idle(true)
    } else {
      this.syncCveMarqueeTimer()
    }
  }

  watching(force = false) {
    this.idle(force)
  }

  listening(force = false) {
    this.idle(force)
  }

  running(cmd: string, force = false) {
    if (this.state === 'done' && !force) return
    if (this.state === 'busy' && !force) return
    this.clearExtraRows(this.getBaseBarHeight())
    this.clearVoice()
    this.responseMode = false
    this.responseLines = []
    this.state = 'busy'
    this.promptMode = false
    this.runningCmd = cmd.trim()
    this.updateRunningMessage()
    this.status = 'Working'
    this.color = 'orange'
    this.refresh()
  }

  private updateRunningMessage() {
    if (!this.runningCmd) {
      this.message = 'Running'
      return
    }
    const cols = this.transport.cols
    const maxCmdLen = Math.max(20, Math.floor(cols / 2))
    const displayCmd = this.runningCmd.length > maxCmdLen
      ? `${this.runningCmd.slice(0, maxCmdLen - 3)}...`
      : this.runningCmd
    this.message = `Running '${displayCmd}'`
  }

  start(message?: string, force = false) {
    if (this.state === 'busy' && !force) return
    this.clearExtraRows(this.getBaseBarHeight())
    this.clearVoice()
    this.responseMode = false
    this.responseLines = []
    this.state = 'busy'
    this.promptMode = false
    this.runningCmd = ''
    this.message = message || ''
    this.status = 'Thinking'
    this.color = 'orange'
    this.refresh()
  }

  thinking(message?: string, force = false) {
    this.start(message, force)
  }

  waiting(message?: string, force = false) {
    if (this.state === 'busy' && !force) return
    this.clearExtraRows(this.getBaseBarHeight())
    this.clearVoice()
    this.responseMode = false
    this.responseLines = []
    this.state = 'done'
    this.promptMode = false
    this.runningCmd = ''
    this.message = message || ''
    this.status = 'Waiting'
    this.color = 'orange'
    this.refresh()
  }

  error(message = 'Failed') {
    this.clearExtraRows(this.getBaseBarHeight())
    this.clearVoice()
    this.responseMode = false
    this.responseLines = []
    this.state = 'done'
    this.promptMode = false
    this.runningCmd = ''
    this.color = 'red'
    this.message = message
    this.status = 'Failed'
    this.refresh()
  }

  private clearVoiceTimer() {
    if (this.voiceTimer) {
      clearTimeout(this.voiceTimer)
      this.voiceTimer = null
    }
    if (this.voiceMarqueeTimer) {
      clearInterval(this.voiceMarqueeTimer)
      this.voiceMarqueeTimer = null
    }
    this.voiceMarqueeOffset = 0
  }

  private syncVoiceMarqueeTimer(shouldRun: boolean): void {
    if (!shouldRun) {
      if (this.voiceMarqueeTimer) {
        clearInterval(this.voiceMarqueeTimer)
        this.voiceMarqueeTimer = null
      }
      return
    }
    if (!this.voiceMarqueeTimer) {
      this.voiceMarqueeTimer = setInterval(() => {
        if (!this.voiceMessage || this.paused || this.chatMode || this.alertMode || this.responseMode || this.promptMode) {
          this.syncVoiceMarqueeTimer(false)
          return
        }
        this.voiceMarqueeOffset += 1
        this.refresh()
      }, 333)
      this.voiceMarqueeTimer.unref?.()
    }
  }

  say(text: string, options: { color?: SpinnerColor, ttlMs?: number } = {}) {
    const trimmed = text.trim()
    const ttlMs = options.ttlMs ?? 8000

    if (!trimmed) {
      this.clearVoice(true)
      return
    }

    this.clearVoiceTimer()
    this.voiceMessage = { text: trimmed, color: options.color }
    if (ttlMs > 0) {
      this.voiceTimer = setTimeout(() => {
        this.voiceTimer = null
        this.voiceMessage = null
        if (!this.paused && !this.promptMode && !this.chatMode && !this.responseMode && !this.alertMode) {
          this.refresh()
        }
      }, ttlMs)
      this.voiceTimer.unref?.()
    }

    if (!this.paused && !this.promptMode && !this.chatMode && !this.responseMode && !this.alertMode) {
      this.refresh()
    }
  }

  clearVoice(redraw = false) {
    const hadVoice = this.voiceMessage !== null
    this.clearVoiceTimer()
    this.voiceMessage = null
    if (redraw && hadVoice && !this.paused && !this.promptMode && !this.chatMode && !this.responseMode && !this.alertMode) {
      this.refresh()
    }
  }

  getVoiceMessage(): string | null {
    return this.voiceMessage?.text ?? null
  }

  fix(message = 'Fix available') {
    this.clearVoice()
    this.waiting(message, true)
  }

  stop(finalChar?: string, color: SpinnerColor = 'green', message?: string, status?: SpinnerStatus) {
    if (this.state !== 'busy') return
    this.clearExtraRows(this.getBaseBarHeight())
    this.responseMode = false
    this.responseLines = []
    this.state = 'done'
    this.promptMode = false
    this.runningCmd = ''
    this.color = color === 'yellow' ? 'orange' : color
    this.message = message || ''
    this.status = status || (color === 'red' ? 'Failed' : (color === 'orange' || color === 'yellow' ? 'Waiting' : 'Watching'))
    this.refresh(finalChar)
  }

  hide() {
    const wasPaused = this.paused
    if (this.cveMarqueeTimer) {
      clearInterval(this.cveMarqueeTimer)
      this.cveMarqueeTimer = null
    }
    const rows = this.transport.rows
    const baseHeight = this.getBaseBarHeight()
    const { save, restore } = this.getCursorSaveRestore()

    this.stopBlinkTimer()
    this.clearVoiceTimer()
    this.voiceMessage = null
    this.clearExtraRows(baseHeight)
    this.responseMode = false
    this.responseLines = []
    this.state = 'idle'
    this.paused = false
    this.promptMode = false
    this.runningCmd = ''
    this.tabBarHitTargets = []
    if (wasPaused) return
    const startBarRow = this.position === 'top' ? 1 : Math.max(1, rows - baseHeight + 1)
    const endBarRow = this.position === 'top' ? Math.min(rows, baseHeight) : rows
    let clearSeq = ''
    for (let r = startBarRow; r <= endBarRow; r++) {
      clearSeq += `\x1b[${r};1H\x1b[0m\x1b[2K`
    }
    this.transport.write(`${save}${clearSeq}\x1b[r${restore}`)
  }

  isActive() {
    return this.state === 'busy'
  }

  isPrompting(): boolean {
    return this.promptMode
  }

  getPromptText(): string {
    return this.promptText
  }

  getPromptCursor(): number {
    return this.promptCursor
  }

  getBarHeight(): number {
    return this.barHeight
  }

  isShowingResponse(): boolean {
    return this.responseMode || this.chatMode || this.alertMode
  }

  isAlertMode(): boolean {
    return this.alertMode
  }

  private formatChatHistoryLine(entry: ChatHistoryLine): string {
    if (entry.role === 'user') {
      const prefix = entry.isContinuation ? ' '.repeat(USER_PREFIX.length) : USER_PREFIX
      return `${prefix}${entry.text}`
    }
    return entry.text
  }

  private pushUserChatLines(query: string, maxWidth: number) {
    const contentWidth = Math.max(10, maxWidth - USER_PREFIX.length)
    const wrapped = this.wrapText(query, contentWidth)
    const lines = wrapped.length > 0 ? wrapped : [query]
    lines.forEach((line, index) => {
      this.chatHistory.push({
        role: 'user',
        text: line,
        ...(index > 0 ? { isContinuation: true } : {})
      })
    })
  }

  private pushHalChatLines(text: string, maxWidth: number, actionMsg?: string) {
    let cleanText = stripAnsi(text).trim()
    if (actionMsg) {
      cleanText = cleanText.replace(/```[\w]*\n?[\s\S]*?```/g, '').trim()
    } else {
      cleanText = cleanText.replace(/```[\w]*\n?/g, '').replace(/```/g, '').trim()
    }

    const wrapped = cleanText ? this.wrapText(cleanText, maxWidth) : []
    wrapped.forEach((line) => {
      this.chatHistory.push({ role: 'hal', text: line })
    })

    if (actionMsg) {
      this.chatHistory.push({ role: 'action', text: actionMsg.trim() })
    } else if (wrapped.length === 0) {
      this.chatHistory.push({ role: 'hal', text: 'Done' })
    }
  }

  getResponseLines(): string[] {
    if (this.chatMode) {
      return this.chatHistory.map(entry => this.formatChatHistoryLine(entry))
    }
    return [...this.responseLines]
  }

  getAllResponseLines(): string[] {
    if (this.chatMode) {
      return this.chatHistory.map(entry => this.formatChatHistoryLine(entry))
    }
    return [...this.allResponseLines]
  }

  private getMaxDialogHeight(totalRows: number): number {
    return Math.max(this.getBaseDialogHeight(), Math.floor((totalRows * 2) / 3))
  }

  private getChatHeight(): number {
    const totalRows = this.transport.rows
    const maxHeight = this.getMaxDialogHeight(totalRows)
    const neededHeight = this.chatHistory.length + this.getBaseDialogHeight()
    return Math.min(maxHeight, neededHeight)
  }

  private getChatHistoryRowCount(): number {
    return Math.max(0, this.barHeight - this.getBaseDialogHeight())
  }

  isResponseScrollable(): boolean {
    if (this.chatMode) {
      return this.chatHistory.length > this.getChatHistoryRowCount()
    }
    return this.responseMode && this.allResponseLines.length > this.getResponseVisibleRowCount()
  }

  isChatMode(): boolean {
    return this.chatMode
  }

  getChatHistory(): string[] {
    return this.chatHistory.map(entry => this.formatChatHistoryLine(entry))
  }

  getChatHistoryEntries(): ChatHistoryLine[] {
    return this.chatHistory.map(entry => ({ ...entry }))
  }

  getChatScrollOffset(): number {
    return this.chatScrollOffset
  }

  isChatScrollable(): boolean {
    return this.chatMode && this.chatHistory.length > this.getChatHistoryRowCount()
  }

  canScrollUp(): boolean {
    if (this.alertMode) {
      return this.alertScrollOffset > 0
    }
    if (this.chatMode) {
      return this.chatScrollOffset > 0
    }
    return this.responseMode && this.responseScrollOffset > 0
  }

  canScrollDown(): boolean {
    if (this.alertMode) {
      return (this.alertScrollOffset + this.getChatHistoryRowCount() < this.alertLines.length)
    }
    if (this.chatMode) {
      return (this.chatScrollOffset + this.getChatHistoryRowCount() < this.chatHistory.length)
    }
    return this.responseMode && (this.responseScrollOffset + this.getResponseVisibleRowCount() < this.allResponseLines.length)
  }

  getScrollOffset(): number {
    if (this.alertMode) {
      return this.alertScrollOffset
    }
    if (this.chatMode) {
      return this.chatScrollOffset
    }
    return this.responseScrollOffset
  }

  scrollUp(delta = 1): boolean {
    if (this.alertMode) {
      if (this.alertScrollOffset <= 0) return false
      this.alertScrollOffset = Math.max(0, this.alertScrollOffset - delta)
      this.renderAlert()
      return true
    }
    if (this.chatMode) {
      if (this.chatScrollOffset <= 0) return false
      this.chatScrollOffset = Math.max(0, this.chatScrollOffset - delta)
      this.renderChat()
      return true
    }
    if (!this.responseMode || this.responseScrollOffset <= 0) return false
    this.responseScrollOffset = Math.max(0, this.responseScrollOffset - delta)
    this.updateVisibleResponseLines()
    this.renderResponse()
    return true
  }

  scrollDown(delta = 1): boolean {
    if (this.alertMode) {
      const maxOffset = Math.max(0, this.alertLines.length - this.getChatHistoryRowCount())
      if (this.alertScrollOffset >= maxOffset) return false
      this.alertScrollOffset = Math.min(maxOffset, this.alertScrollOffset + delta)
      this.renderAlert()
      return true
    }
    if (this.chatMode) {
      const maxOffset = Math.max(0, this.chatHistory.length - this.getChatHistoryRowCount())
      if (this.chatScrollOffset >= maxOffset) return false
      this.chatScrollOffset = Math.min(maxOffset, this.chatScrollOffset + delta)
      this.renderChat()
      return true
    }
    if (!this.responseMode) return false
    const maxOffset = Math.max(0, this.allResponseLines.length - this.getResponseVisibleRowCount())
    if (this.responseScrollOffset >= maxOffset) return false
    this.responseScrollOffset = Math.min(maxOffset, this.responseScrollOffset + delta)
    this.updateVisibleResponseLines()
    this.renderResponse()
    return true
  }

  private updateVisibleResponseLines() {
    this.responseLines = this.allResponseLines.slice(
      this.responseScrollOffset,
      this.responseScrollOffset + this.getResponseVisibleRowCount()
    )
  }

  collapseChat() {
    const baseHeight = this.getBaseBarHeight()
    if (!this.chatMode && this.barHeight <= baseHeight) return
    this.chatMode = false
    this.chatHistory = []
    this.chatThinking = false
    this.chatScrollOffset = 0
    this.promptMode = false
    this.promptText = ''
    this.promptCursor = 0
    const hadExtraRows = this.barHeight > baseHeight
    this.clearExtraRows(baseHeight)
    if (!hadExtraRows || !this.overlayClearHandler) {
      this.restoreCursor()
    }
    this.idle(true)
  }

  minimizeChat(message?: string) {
    const baseHeight = this.getBaseBarHeight()
    if (this.chatMode || this.barHeight > baseHeight) {
      this.chatMode = false
      this.promptMode = false
      this.clearExtraRows(baseHeight)
      if (!this.overlayClearHandler) {
        this.restoreCursor()
      }
    } else {
      this.chatMode = false
      this.promptMode = false
    }
    this.state = 'busy'
    this.color = 'orange'
    this.status = 'Thinking'
    this.message = message || this.chatThinkingMsg || ''
    this.refresh()
  }

  reopenChatThinking() {
    this.chatMode = true
    this.promptMode = true
    this.responseMode = false
    this.chatThinking = true
    this.state = 'busy'
    this.color = 'orange'
    this.status = 'Thinking'
    this.setOverlayHeight(this.getChatHeight())
    this.chatScrollOffset = Math.max(0, this.chatHistory.length - this.getChatHistoryRowCount())
    this.renderChat()
  }

  collapseAlert() {
    const baseHeight = this.getBaseBarHeight()
    if (!this.alertMode && this.barHeight <= baseHeight) return
    this.alertMode = false
    this.alertLines = []
    this.alertPrompt = ''
    this.alertScrollOffset = 0
    const hadExtraRows = this.barHeight > baseHeight
    this.clearExtraRows(baseHeight)
    if (!hadExtraRows || !this.overlayClearHandler) {
      this.restoreCursor()
    }
    this.idle(true)
  }

  collapseResponse() {
    const baseHeight = this.getBaseBarHeight()
    if (this.alertMode) {
      this.collapseAlert()
      return
    }
    if (this.chatMode) {
      this.collapseChat()
      return
    }
    if (!this.responseMode && this.barHeight <= baseHeight) return
    this.responseMode = false
    this.responseLines = []
    this.allResponseLines = []
    this.responseScrollOffset = 0
    const hadExtraRows = this.barHeight > baseHeight
    this.clearExtraRows(baseHeight)
    if (!hadExtraRows || !this.overlayClearHandler) {
      this.restoreCursor()
    }
    this.idle(true)
  }

  private setOverlayHeight(newHeight: number) {
    const oldHeight = this.barHeight
    if (newHeight === oldHeight) return
    if (newHeight > oldHeight) {
      this.barHeight = newHeight
    } else if (newHeight < oldHeight) {
      this.clearExtraRows(newHeight)
    }
  }

  private setBarHeight(newHeight: number) {
    const totalRows = this.transport.rows
    const oldHeight = this.barHeight
    if (newHeight === oldHeight) return
    if (newHeight > oldHeight && totalRows > newHeight) {
      const delta = newHeight - oldHeight
      if (!this.paused) {
        const scrollSeq = this.getScrollRegionSeq(newHeight, totalRows)
        if (this.position === 'top') {
          this.transport.write(`\x1b[?25l${scrollSeq}\x1b[?25h`)
        } else {
          this.transport.write(`\x1b[?25l\x1b[${totalRows};1H${'\n'.repeat(delta)}${scrollSeq}\x1b[?25h`)
        }
      }
      this.barHeight = newHeight
    } else if (newHeight < oldHeight) {
      this.clearExtraRows(newHeight)
    }
  }

  private wrapText(text: string, maxWidth: number): string[] {
    const rawParagraphs = text ? text.split(/\r?\n/) : []
    const wrapped: string[] = []

    for (const para of rawParagraphs) {
      const trimmed = para.trim()
      if (!trimmed) continue
      if (trimmed.length <= maxWidth) {
        wrapped.push(trimmed)
      } else {
        const words = trimmed.split(/\s+/)
        let curLine = ''
        for (const word of words) {
          if (!curLine) {
            curLine = word
          } else if (curLine.length + 1 + word.length <= maxWidth) {
            curLine += ' ' + word
          } else {
            wrapped.push(curLine)
            curLine = word
          }
        }
        if (curLine) {
          wrapped.push(curLine)
        }
      }
    }
    return wrapped
  }

  addChatPrompt(query: string) {
    const cols = this.transport.cols
    const targetWidth = Math.max(0, cols - 1)
    const maxWidth = Math.max(10, targetWidth - 2)

    this.chatMode = true
    this.promptMode = true
    this.responseMode = false
    this.state = 'busy'
    this.color = 'orange'
    this.status = 'Thinking'
    this.chatThinking = true
    this.chatThinkingMsg = 'Thinking'

    this.pushUserChatLines(query, maxWidth)

    this.setOverlayHeight(this.getChatHeight())
    this.chatScrollOffset = Math.max(0, this.chatHistory.length - this.getChatHistoryRowCount())

    this.renderChat()
  }

  setChatThinking(msg = 'Thinking') {
    this.chatThinking = true
    this.chatThinkingMsg = msg
    if (this.chatMode) {
      this.renderChat()
    } else if (this.state === 'busy') {
      this.message = msg
      this.status = 'Thinking'
      this.color = 'orange'
      this.refresh()
    }
  }

  addChatResponse(text: string, actionMsg?: string) {
    const cols = this.transport.cols
    const targetWidth = Math.max(0, cols - 1)
    const maxWidth = Math.max(10, targetWidth - 2)

    this.chatMode = true
    this.promptMode = true
    this.responseMode = false
    this.chatThinking = false
    this.state = 'done'
    this.color = 'green'
    this.status = 'Watching'

    this.pushHalChatLines(text, maxWidth, actionMsg)

    this.promptText = ''
    this.promptCursor = 0
    this.promptMode = true

    this.setOverlayHeight(this.getChatHeight())
    this.chatScrollOffset = Math.max(0, this.chatHistory.length - this.getChatHistoryRowCount())

    this.renderChat()
  }

  loadChatHistory(entries: Array<{ role: 'user' | 'hal', text: string, action?: string }>) {
    const cols = this.transport.cols
    const targetWidth = Math.max(0, cols - 1)
    const maxWidth = Math.max(10, targetWidth - 2)

    this.chatHistory = []
    for (const entry of entries) {
      if (entry.role === 'user') {
        this.pushUserChatLines(entry.text, maxWidth)
      } else {
        this.pushHalChatLines(entry.text, maxWidth, entry.action)
      }
    }
  }

  clearChatHistory() {
    this.chatHistory = []
    this.chatScrollOffset = 0
    this.promptText = ''
    this.promptCursor = 0
    if (this.chatMode) {
      this.setOverlayHeight(this.getChatHeight())
      this.renderChat()
    }
  }

  openChatView(promptText = '', promptCursor?: number) {
    const newHeight = this.getChatHeight()

    this.chatMode = true
    this.promptMode = true
    this.responseMode = false
    this.chatThinking = false
    this.promptText = promptText
    this.promptCursor = promptCursor !== undefined ? Math.max(0, Math.min(promptText.length, promptCursor)) : promptText.length

    this.setOverlayHeight(newHeight)
    this.chatScrollOffset = Math.max(0, this.chatHistory.length - this.getChatHistoryRowCount())
    this.renderChat()
  }

  showResponse(text: string, actionMsg?: string) {
    this.state = 'done'
    this.promptMode = false
    this.runningCmd = ''
    this.responseMode = true
    this.color = 'green'
    this.status = 'Watching'

    const cols = this.transport.cols
    const totalRows = this.transport.rows
    const targetWidth = Math.max(0, cols - 1)
    const rightSideSample = `Response ${HAL_EYE}`
    const rightLen = stripAnsi(rightSideSample).length
    const maxTextWidth = Math.max(10, targetWidth - rightLen - 2)

    let cleanText = stripAnsi(text).trim()
    if (actionMsg) {
      cleanText = cleanText.replace(/```[\w]*\n?[\s\S]*?```/g, '').trim()
    } else {
      cleanText = cleanText.replace(/```[\w]*\n?/g, '').replace(/```/g, '').trim()
    }

    const wrapped = this.wrapText(cleanText, maxTextWidth)

    const maxLines = Math.min(10, Math.max(1, totalRows - 3))
    const allLines: string[] = []

    if (actionMsg) {
      allLines.push(...wrapped)
      allLines.push(actionMsg.trim())
    } else if (wrapped.length > 0) {
      allLines.push(...wrapped)
    } else {
      allLines.push('Done')
    }

    this.allResponseLines = allLines
    this.responseScrollOffset = 0
    const newHeight = Math.max(this.getBaseBarHeight(), Math.min(maxLines, allLines.length))
    this.setBarHeight(newHeight)
    this.updateVisibleResponseLines()

    this.renderResponse()
  }

  private clearExtraRows(newHeight = this.getBaseBarHeight()) {
    const totalRows = this.transport.rows
    if (this.barHeight > newHeight) {
      const startRow = this.position === 'top' ? (newHeight + 1) : (totalRows - this.barHeight + 1)
      const endRow = this.position === 'top' ? this.barHeight : (totalRows - newHeight)
      this.barHeight = newHeight

      if (this.paused) return

      const scrollSeq = this.getScrollRegionSeq(newHeight, totalRows)
      if (this.overlayClearHandler) {
        this.transport.write(scrollSeq)
        this.overlayClearHandler(startRow, endRow)
      } else {
        let clearSeq = '\x1b[?25l'
        for (let r = startRow; r <= endRow; r++) {
          clearSeq += `\x1b[${r};1H\x1b[2K`
        }
        clearSeq += `${scrollSeq}\x1b[?25h`
        this.transport.write(clearSeq)
      }
    }
  }

  private renderResponse() {
    this.stopBlinkTimer()
    if (this.paused) {
      this.notifyStateChange()
      return
    }
    const palette = this.palette()
    const cols = this.transport.cols
    const totalRows = this.transport.rows
    const targetWidth = Math.max(0, cols - 1)
    const K = this.barHeight
    const bgSeq = chalk.bgHex(palette.bg)(' ').replace(' ', '').replace('\x1b[49m', '')

    this.tabBarHitTargets = []
    let buffer = '\x1b[?25l'

    for (let i = 0; i < K; i++) {
      const r = this.getRowForIndex(i, K, totalRows)
      const lineText = this.responseLines[i] || ''
      let content = ''

      if (i === 0) {
        const eyeGlyph = HAL_EYE
        const eye = chalk.bold.hex(palette.accent)(eyeGlyph)
        const statusText = chalk.bold.hex(palette.accent)('Response')
        let hint = ''
        if (targetWidth >= 45 && this.isResponseScrollable()) {
          hint = `${ARROW_UP}${ARROW_DOWN} to scroll ${BULLET} <Escape> to exit`
        } else if (targetWidth >= 35) {
          hint = '<Escape> to exit'
        }
        const hintStyled = hint ? `${chalk.hex(palette.muted)(hint)} ${chalk.hex(palette.rule)(BULLET)} ` : ''
        const rightSide = `${hintStyled}${statusText} ${eye}`
        const rightLen = stripAnsi(rightSide).length
        const leftStyled = chalk.hex(palette.text)(lineText)
        const leftLen = stripAnsi(lineText).length
        const padLen = Math.max(1, targetWidth - leftLen - rightLen)
        content = `${leftStyled}${' '.repeat(padLen)}${rightSide}`
      } else {
        const leftStyled = chalk.hex(palette.text)(lineText)
        const leftLen = stripAnsi(lineText).length
        const padLen = Math.max(0, targetWidth - leftLen)
        content = `${leftStyled}${' '.repeat(padLen)}`
      }

      const styledBar = chalk.bgHex(palette.bg)(content)
      // eslint-disable-next-line no-control-regex
      const coloredBar = bgSeq ? styledBar.replace(/\x1b\[0m/g, `\x1b[0m${bgSeq}`).replace(/\x1b\[49m$/, '') : styledBar
      const finalLine = bgSeq ? `${coloredBar}${bgSeq}\x1b[K\x1b[0m` : `${coloredBar}\x1b[K`

      buffer += `\x1b[${r};1H${finalLine}`
    }

    buffer += '\x1b[?25h'
    this.transport.write(buffer)
  }

  private wrapIndentedText(text: string, maxWidth: number): string[] {
    const rawLines = text ? text.split(/\r?\n/) : []
    const wrapped: string[] = []

    for (const rawLine of rawLines) {
      const clean = stripAnsi(rawLine)
      if (!clean.trim()) {
        wrapped.push('')
        continue
      }
      const indentMatch = clean.match(/^(\s*)/)
      const indent = indentMatch ? indentMatch[1] : ''
      const content = clean.slice(indent.length).trim()
      const availableWidth = Math.max(10, maxWidth - indent.length)

      if (content.length <= availableWidth) {
        wrapped.push(`${indent}${content}`)
      } else {
        const words = content.split(/\s+/)
        let curLine = ''
        const bulletPrefix = `${BULLET} `
        const continuationIndent = content.startsWith(bulletPrefix) ? `${indent}  ` : indent
        for (const word of words) {
          if (!curLine) {
            curLine = word
          } else if (curLine.length + 1 + word.length <= availableWidth) {
            curLine += ' ' + word
          } else {
            wrapped.push(`${wrapped.length === 0 || curLine.startsWith(bulletPrefix) ? indent : continuationIndent}${curLine}`)
            curLine = word
          }
        }
        if (curLine) {
          wrapped.push(`${curLine.startsWith(bulletPrefix) ? indent : continuationIndent}${curLine}`)
        }
      }
    }
    return wrapped
  }

  private buildFramedRow(innerStyled: string, innerVisibleLen: number, targetWidth: number): string {
    const innerWidth = Math.max(0, targetWidth - 2)
    const padLen = Math.max(0, innerWidth - innerVisibleLen)
    return ` ${innerStyled}${' '.repeat(padLen)} `
  }

  private normalizeOverlaySelection(sel: OverlaySelectionRange): OverlaySelectionRange {
    if (sel.startRow > sel.endRow || (sel.startRow === sel.endRow && sel.startCol > sel.endCol)) {
      return {
        startRow: sel.endRow,
        startCol: sel.endCol,
        endRow: sel.startRow,
        endCol: sel.startCol
      }
    }
    return { ...sel }
  }

  setOverlaySelection(sel: OverlaySelectionRange | null): void {
    this.overlaySelection = sel ? this.normalizeOverlaySelection(sel) : null
    if (this.alertMode) {
      this.renderAlert()
    } else if (this.chatMode) {
      this.renderChat()
    }
  }

  clearOverlaySelection(redraw = false): void {
    const hadSelection = this.overlaySelection !== null
    this.overlaySelection = null
    if (redraw && hadSelection) {
      if (this.alertMode) {
        this.renderAlert()
      } else if (this.chatMode) {
        this.renderChat()
      }
    }
  }

  hasOverlaySelection(): boolean {
    return Boolean(this.overlaySelection && this.getOverlaySelectionText().length > 0)
  }

  getOverlayWordRangeAt(row: number, col: number): OverlaySelectionRange | null {
    const info = this.renderedOverlayRows.get(row)
    if (!info || info.text.length === 0) return null
    const rawIdx = col - info.startCol
    if (rawIdx < 0 || rawIdx >= info.text.length) return null
    let startIdx = rawIdx
    let endIdx = rawIdx
    const targetChar = info.text[rawIdx]
    const wordCharRegex = /[A-Za-z0-9_./:~@-]/
    const matchesClass = /\s/.test(targetChar)
      ? (ch: string) => /\s/.test(ch)
      : (wordCharRegex.test(targetChar)
        ? (ch: string) => wordCharRegex.test(ch)
        : (ch: string) => !/\s/.test(ch) && !wordCharRegex.test(ch))
    while (startIdx > 0 && matchesClass(info.text[startIdx - 1])) startIdx--
    while (endIdx + 1 < info.text.length && matchesClass(info.text[endIdx + 1])) endIdx++
    return {
      startRow: row,
      startCol: info.startCol + startIdx,
      endRow: row,
      endCol: info.startCol + endIdx
    }
  }

  getOverlayLineRangeAt(row: number): OverlaySelectionRange | null {
    const info = this.renderedOverlayRows.get(row)
    if (!info || info.text.length === 0) return null
    return {
      startRow: row,
      startCol: info.startCol,
      endRow: row,
      endCol: info.startCol + info.text.length - 1
    }
  }

  getOverlaySelectionText(): string {
    const sel = this.overlaySelection
    if (!sel) return ''
    const lines: string[] = []
    for (let r = sel.startRow; r <= sel.endRow; r++) {
      const info = this.renderedOverlayRows.get(r)
      if (!info) continue
      const from = r === sel.startRow ? Math.max(0, sel.startCol - info.startCol) : 0
      const to = r === sel.endRow ? Math.min(info.text.length, sel.endCol - info.startCol + 1) : info.text.length
      if (to > from) {
        lines.push(info.text.slice(from, to).trimEnd())
      }
    }
    return lines.join('\n')
  }

  private getRowSelectionSpan(row: number, textLen: number, startCol: number): { from: number, to: number } | null {
    const sel = this.overlaySelection
    if (!sel || row < sel.startRow || row > sel.endRow) return null
    const from = row === sel.startRow ? Math.max(0, sel.startCol - startCol) : 0
    const to = row === sel.endRow ? Math.min(textLen, sel.endCol - startCol + 1) : textLen
    return to > from ? { from, to } : null
  }

  private applyInverseSelection(styled: string, from: number, to: number): string {
    if (to <= from) return styled
    let out = ''
    let visibleIdx = 0
    let inSelection = false
    let i = 0
    while (i < styled.length) {
      if (styled[i] === '\x1b' && styled[i + 1] === '[') {
        const end = styled.indexOf('m', i + 2)
        if (end !== -1) {
          out += styled.slice(i, end + 1)
          i = end + 1
          continue
        }
      }
      if (!inSelection && visibleIdx === from) {
        out += '\x1b[7m'
        inSelection = true
      }
      out += styled[i]
      visibleIdx += 1
      if (inSelection && visibleIdx === to) {
        out += '\x1b[27m'
        inSelection = false
      }
      i += 1
    }
    if (inSelection) {
      out += '\x1b[27m'
    }
    return out
  }

  private styleOverlayRow(row: number, plainText: string, styledText: string): string {
    this.renderedOverlayRows.set(row, { text: plainText, startCol: 2 })
    const span = this.getRowSelectionSpan(row, plainText.length, 2)
    return span ? this.applyInverseSelection(styledText, span.from, span.to) : styledText
  }

  private getTabDotColor(color?: SpinnerColor): string {
    const palette = this.palette()
    if (color === 'red') return palette.danger
    if (color === 'orange' || color === 'yellow') return palette.warn
    return palette.success
  }

  private formatSingleTab(item: TabBarItem, maxLabelLen: number | null): { styled: string, len: number } {
    const palette = this.palette()
    let rawLabel = item.label
    let text = ''
    let wrapped = ''

    if (item.isAddButton) {
      const thinPipe = chalk.dim.hex(palette.rule)(TAB_INACTIVE_VERTICAL)
      if (maxLabelLen === 0) {
        return {
          styled: `${thinPipe}${chalk.dim.hex(palette.muted)('+')}${thinPipe}`,
          len: 3
        }
      }
      return {
        styled: `${thinPipe} ${chalk.dim.hex(palette.muted)('+')} ${thinPipe}`,
        len: 5
      }
    }

    if (maxLabelLen === 0) {
      text = item.mergeIndex !== undefined ? `${item.index}◫${item.mergeIndex}` : `${item.index}`
      if (item.active || item.mergeIndex !== undefined) {
        const borderColor = item.mergeIndex !== undefined ? palette.accent : palette.activeTabBorder
        const thickPipe = chalk.bold.hex(borderColor)(BORDER_VERTICAL)
        const activeText = chalk.bold.hex(palette.activeTabText)(text)
        wrapped = `${BORDER_VERTICAL}${text}${BORDER_VERTICAL}`
        return {
          styled: `${thickPipe}${activeText}${thickPipe}`,
          len: wrapped.length
        }
      }
      const thinPipe = chalk.dim.hex(palette.rule)(TAB_INACTIVE_VERTICAL)
      return {
        styled: `${thinPipe}${chalk.dim.hex(palette.muted)(text)}${thinPipe}`,
        len: text.length + 2
      }
    }

    if (maxLabelLen !== null) {
      const trimmed = rawLabel.trimEnd()
      if (trimmed.length > maxLabelLen) {
        rawLabel = maxLabelLen > 3 ? `${trimmed.slice(0, maxLabelLen - 3)}...` : trimmed.slice(0, maxLabelLen)
      } else {
        rawLabel = trimmed
      }
    }
    const dotColor = this.getTabDotColor(item.color)
    const dotGlyph = (item.active && item.focused === false) ? TAB_UNFOCUSED_DOT : TAB_STATUS_DOT
    const dot = chalk.bold.hex(dotColor)(dotGlyph)

    const prefix = item.mergeIndex !== undefined ? `${item.index}◫${item.mergeIndex}` : `${item.index}`
    text = rawLabel ? `${prefix}: ${rawLabel}` : prefix
    if (item.active || item.mergeIndex !== undefined) {
      const borderColor = item.mergeIndex !== undefined ? palette.accent : palette.activeTabBorder
      const thickPipe = chalk.bold.hex(borderColor)(BORDER_VERTICAL)
      return {
        styled: `${thickPipe} ${dot} ${chalk.bold.hex(palette.activeTabText)(text)} ${thickPipe}`,
        len: text.length + 6
      }
    }

    const thinPipe = chalk.dim.hex(palette.rule)(TAB_INACTIVE_VERTICAL)
    return {
      styled: `${thinPipe} ${dot} ${chalk.dim.hex(palette.muted)(text)} ${thinPipe}`,
      len: text.length + 6
    }
  }

  private selectProgressiveTabParts<T extends { len: number }>(
    items: TabBarItem[],
    maxWidth: number,
    formatFn: (item: TabBarItem, maxLabelLen: number | null) => T
  ): T[] | null {
    const sumLen = (parts: T[]) => parts.reduce((sum, part) => sum + part.len, 0)
    for (const maxLabelLen of [null, 16] as Array<number | null>) {
      const parts = items.map(item => formatFn(item, maxLabelLen))
      if (sumLen(parts) <= maxWidth) return parts
    }

    // Compact inactive tabs from right to left so left-to-right tabs and the active tab keep their names
    const progressive = items.map(item => formatFn(item, 16))
    let totalLen = sumLen(progressive)
    for (let idx = items.length - 1; idx >= 0; idx--) {
      if (items[idx].active || items[idx].isAddButton) continue
      const compacted = formatFn(items[idx], 0)
      totalLen -= progressive[idx].len - compacted.len
      progressive[idx] = compacted
      if (totalLen <= maxWidth) return progressive
    }

    const allCompact = items.map(item => formatFn(item, 0))
    return sumLen(allCompact) <= maxWidth ? allCompact : null
  }

  private formatTabStrip(items: TabBarItem[], maxWidth: number): { styled: string, visibleLen: number, spans: TabStripSpan[] } | null {
    const palette = this.palette()

    if (!items || items.length === 0 || maxWidth < 3) return null

    const fitted = this.selectProgressiveTabParts(items, maxWidth, (item, len) => this.formatSingleTab(item, len))
    if (fitted) {
      const spans: TabStripSpan[] = []
      let offset = 0
      for (let idx = 0; idx < fitted.length; idx++) {
        spans.push({ index: idx, offset, len: fitted[idx].len })
        offset += fitted[idx].len
      }
      return {
        styled: fitted.map(part => part.styled).join(''),
        visibleLen: offset,
        spans
      }
    }

    const activeIdx = Math.max(0, items.findIndex(item => item.active))
    const compactParts = items.map(item => this.formatSingleTab(item, 0))
    const sep = ''
    let start = activeIdx
    let end = activeIdx
    let currentLen = compactParts[activeIdx].len

    if (currentLen > maxWidth) return null

    while (start > 0 || end < items.length - 1) {
      let expanded = false
      const leftIndicator = start > 1 ? 2 : 0
      const rightIndicator = end < items.length - 1 ? 2 : 0

      if (end < items.length - 1) {
        const nextRightInd = end + 1 < items.length - 1 ? 2 : 0
        const nextLeftInd = start > 0 ? 2 : 0
        const candidate = currentLen + sep.length + compactParts[end + 1].len
        if (candidate + nextLeftInd + nextRightInd <= maxWidth) {
          end++
          currentLen = candidate
          expanded = true
        }
      }

      if (start > 0) {
        const nextLeftInd = start - 1 > 0 ? 2 : 0
        const nextRightInd = end < items.length - 1 ? 2 : 0
        const candidate = currentLen + sep.length + compactParts[start - 1].len
        if (candidate + nextLeftInd + nextRightInd <= maxWidth) {
          start--
          currentLen = candidate
          expanded = true
        }
      }

      if (!expanded && leftIndicator >= 0 && rightIndicator >= 0) {
        break
      }
    }

    const visibleParts = compactParts.slice(start, end + 1)
    const spans: TabStripSpan[] = []
    let styled = visibleParts.map(part => part.styled).join(sep)
    let visibleLen = currentLen
    let offset = 0

    if (start > 0) {
      styled = `${chalk.hex(palette.muted)(OVERFLOW_LEFT)} ${styled}`
      spans.push({ index: start - 1, offset: 0, len: 2 })
      offset += 2
      visibleLen += 2
    }
    for (let idx = start; idx <= end; idx++) {
      spans.push({ index: idx, offset, len: compactParts[idx].len })
      offset += compactParts[idx].len
    }
    if (end < items.length - 1) {
      styled = `${styled} ${chalk.hex(palette.muted)(OVERFLOW_RIGHT)}`
      spans.push({ index: end + 1, offset, len: 2 })
      visibleLen += 2
    }

    return { styled, visibleLen, spans }
  }

  private formatSingleTopTab(item: TabBarItem, maxLabelLen: number | null): { top: string, middle: string, bottom: string, len: number } {
    const palette = this.palette()
    let rawLabel = item.label
    let text = ''

    if (item.isAddButton) {
      const wall = chalk.dim.hex(palette.rule)(TAB_INACTIVE_VERTICAL)
      const junction = chalk.hex(palette.accent)(TAB_INACTIVE_BOTTOM_JUNCTION)
      if (maxLabelLen === 0) {
        const lightCap = `${TAB_INACTIVE_TOP_LEFT}${TAB_INACTIVE_HORIZONTAL}${TAB_INACTIVE_TOP_RIGHT}`
        return {
          top: chalk.dim.hex(palette.rule)(lightCap),
          middle: `${wall}${chalk.dim.hex(palette.muted)('+')}${wall}`,
          bottom: `${junction}${chalk.hex(palette.accent)(BORDER_HORIZONTAL)}${junction}`,
          len: 3
        }
      }
      const innerLen = 3
      const lightCap = `${TAB_INACTIVE_TOP_LEFT}${TAB_INACTIVE_HORIZONTAL.repeat(innerLen)}${TAB_INACTIVE_TOP_RIGHT}`
      const bottomFill = chalk.hex(palette.accent)(BORDER_HORIZONTAL.repeat(innerLen))
      return {
        top: chalk.dim.hex(palette.rule)(lightCap),
        middle: `${wall} ${chalk.dim.hex(palette.muted)('+')} ${wall}`,
        bottom: `${junction}${bottomFill}${junction}`,
        len: innerLen + 2
      }
    }

    if (maxLabelLen === 0) {
      text = item.mergeIndex !== undefined ? `${item.index}◫${item.mergeIndex}` : `${item.index}`
      const cap = `${BORDER_TOP_LEFT}${BORDER_HORIZONTAL.repeat(text.length)}${BORDER_TOP_RIGHT}`
      if (item.active || item.mergeIndex !== undefined) {
        const borderColor = item.mergeIndex !== undefined ? palette.accent : palette.activeTabBorder
        const wall = chalk.bold.hex(borderColor)(BORDER_VERTICAL)
        const leftCorner = chalk.bold.hex(borderColor)(BORDER_BOTTOM_RIGHT)
        const rightCorner = chalk.bold.hex(borderColor)(BORDER_BOTTOM_LEFT)
        const activeText = chalk.bold.hex(palette.activeTabText)(text)
        return {
          top: chalk.bold.hex(borderColor)(cap),
          middle: `${wall}${activeText}${wall}`,
          bottom: `${leftCorner}${' '.repeat(text.length)}${rightCorner}`,
          len: text.length + 2
        }
      }
      const wall = chalk.dim.hex(palette.rule)(TAB_INACTIVE_VERTICAL)
      const junction = chalk.hex(palette.accent)(TAB_INACTIVE_BOTTOM_JUNCTION)
      const bottomFill = chalk.hex(palette.accent)(BORDER_HORIZONTAL.repeat(text.length))
      const lightCap = `${TAB_INACTIVE_TOP_LEFT}${TAB_INACTIVE_HORIZONTAL.repeat(text.length)}${TAB_INACTIVE_TOP_RIGHT}`
      return {
        top: chalk.dim.hex(palette.rule)(lightCap),
        middle: `${wall}${chalk.dim.hex(palette.muted)(text)}${wall}`,
        bottom: `${junction}${bottomFill}${junction}`,
        len: text.length + 2
      }
    }

    if (maxLabelLen !== null) {
      const trimmed = rawLabel.trimEnd()
      if (trimmed.length > maxLabelLen) {
        rawLabel = maxLabelLen > 3 ? `${trimmed.slice(0, maxLabelLen - 3)}...` : trimmed.slice(0, maxLabelLen)
      } else {
        rawLabel = trimmed
      }
    }

    const dotColor = this.getTabDotColor(item.color)
    const dotGlyph = (item.active && item.focused === false) ? TAB_UNFOCUSED_DOT : TAB_STATUS_DOT
    const dot = chalk.bold.hex(dotColor)(dotGlyph)

    const prefix = item.mergeIndex !== undefined ? `${item.index}◫${item.mergeIndex}` : `${item.index}`
    text = rawLabel ? `${prefix}: ${rawLabel}` : prefix
    const innerLen = text.length + 4
    const cap = `${BORDER_TOP_LEFT}${BORDER_HORIZONTAL.repeat(innerLen)}${BORDER_TOP_RIGHT}`

    if (item.active || item.mergeIndex !== undefined) {
      const borderColor = item.mergeIndex !== undefined ? palette.accent : palette.activeTabBorder
      const wall = chalk.bold.hex(borderColor)(BORDER_VERTICAL)
      const leftCorner = chalk.bold.hex(borderColor)(BORDER_BOTTOM_RIGHT)
      const rightCorner = chalk.bold.hex(borderColor)(BORDER_BOTTOM_LEFT)
      return {
        top: chalk.bold.hex(borderColor)(cap),
        middle: `${wall} ${dot} ${chalk.bold.hex(palette.activeTabText)(text)} ${wall}`,
        bottom: `${leftCorner}${' '.repeat(innerLen)}${rightCorner}`,
        len: innerLen + 2
      }
    }

    const wall = chalk.dim.hex(palette.rule)(TAB_INACTIVE_VERTICAL)
    const junction = chalk.hex(palette.accent)(TAB_INACTIVE_BOTTOM_JUNCTION)
    const bottomFill = chalk.hex(palette.accent)(BORDER_HORIZONTAL.repeat(innerLen))
    const lightCap = `${TAB_INACTIVE_TOP_LEFT}${TAB_INACTIVE_HORIZONTAL.repeat(innerLen)}${TAB_INACTIVE_TOP_RIGHT}`
    return {
      top: chalk.dim.hex(palette.rule)(lightCap),
      middle: `${wall} ${dot} ${chalk.dim.hex(palette.muted)(text)} ${wall}`,
      bottom: `${junction}${bottomFill}${junction}`,
      len: innerLen + 2
    }
  }

  private formatTopTabStrip(items: TabBarItem[], maxWidth: number): { top: string, middle: string, bottom: string, visibleLen: number, spans: TabStripSpan[] } | null {
    const palette = this.palette()
    const topSep = ''
    const middleSep = ''
    const bottomSep = ''
    const overflowSep = chalk.hex(palette.accent)(BORDER_HORIZONTAL)

    if (!items || items.length === 0 || maxWidth < 3) return null

    const fitted = this.selectProgressiveTabParts(items, maxWidth, (item, len) => this.formatSingleTopTab(item, len))
    if (fitted) {
      const spans: TabStripSpan[] = []
      let offset = 0
      for (let idx = 0; idx < fitted.length; idx++) {
        spans.push({ index: idx, offset, len: fitted[idx].len })
        offset += fitted[idx].len
      }
      return {
        top: fitted.map(part => part.top).join(topSep),
        middle: fitted.map(part => part.middle).join(middleSep),
        bottom: fitted.map(part => part.bottom).join(bottomSep),
        visibleLen: offset,
        spans
      }
    }

    const activeIdx = Math.max(0, items.findIndex(item => item.active))
    const compactParts = items.map(item => this.formatSingleTopTab(item, 0))
    let start = activeIdx
    let end = activeIdx
    let currentLen = compactParts[activeIdx].len

    if (currentLen > maxWidth) return null

    while (start > 0 || end < items.length - 1) {
      let expanded = false
      const leftIndicator = start > 1 ? 2 : 0
      const rightIndicator = end < items.length - 1 ? 2 : 0

      if (end < items.length - 1) {
        const nextRightInd = end + 1 < items.length - 1 ? 2 : 0
        const nextLeftInd = start > 0 ? 2 : 0
        const candidate = currentLen + compactParts[end + 1].len
        if (candidate + nextLeftInd + nextRightInd <= maxWidth) {
          end++
          currentLen = candidate
          expanded = true
        }
      }

      if (start > 0) {
        const nextLeftInd = start - 1 > 0 ? 2 : 0
        const nextRightInd = end < items.length - 1 ? 2 : 0
        const candidate = currentLen + compactParts[start - 1].len
        if (candidate + nextLeftInd + nextRightInd <= maxWidth) {
          start--
          currentLen = candidate
          expanded = true
        }
      }

      if (!expanded && leftIndicator >= 0 && rightIndicator >= 0) {
        break
      }
    }

    const visibleParts = compactParts.slice(start, end + 1)
    const spans: TabStripSpan[] = []
    let top = visibleParts.map(part => part.top).join(topSep)
    let middle = visibleParts.map(part => part.middle).join(middleSep)
    let bottom = visibleParts.map(part => part.bottom).join(bottomSep)
    let visibleLen = currentLen
    let offset = 0

    if (start > 0) {
      top = `  ${top}`
      middle = `${chalk.hex(palette.muted)(OVERFLOW_LEFT)} ${middle}`
      bottom = `${overflowSep}${overflowSep}${bottom}`
      spans.push({ index: start - 1, offset: 0, len: 2 })
      offset += 2
      visibleLen += 2
    }
    for (let idx = start; idx <= end; idx++) {
      spans.push({ index: idx, offset, len: compactParts[idx].len })
      offset += compactParts[idx].len
    }
    if (end < items.length - 1) {
      top = `${top}  `
      middle = `${middle} ${chalk.hex(palette.muted)(OVERFLOW_RIGHT)}`
      bottom = `${bottom}${overflowSep}${overflowSep}`
      spans.push({ index: end + 1, offset, len: 2 })
      visibleLen += 2
    }

    return { top, middle, bottom, visibleLen, spans }
  }

  private buildTopStatusRows(targetWidth: number, leftSide: string, topRightSide?: string): { topRow: string, middleRow: string, bottomRow: string, tabSpans: TabBarColSpan[] } {
    const palette = this.palette()
    const tabs = this.tabBarProvider?.() || []
    const statusLen = stripAnsi(leftSide).length
    const topRightLen = topRightSide ? stripAnsi(topRightSide).length : 0
    const rightWidth = Math.max(statusLen, topRightLen)
    const leadTop = ' '
    const leadMiddle = ' '
    const leadBottom = chalk.hex(palette.accent)(BORDER_HORIZONTAL)
    const rightWall = ' '
    const rightCorner = chalk.hex(palette.accent)(BORDER_HORIZONTAL)
    const minGap = 6
    const maxTabWidth = Math.max(Math.floor(targetWidth * 0.5), targetWidth - 1 - rightWidth - minGap)
    const tabStrip = tabs.length > 0 ? this.formatTopTabStrip(tabs, maxTabWidth) : null

    if (tabStrip) {
      const prefixLen = 1 + tabStrip.visibleLen
      const topFillLen = topRightSide
        ? Math.max(1, targetWidth - prefixLen - topRightLen - 1)
        : Math.max(0, targetWidth - prefixLen - 1)
      const gapLen = Math.max(1, targetWidth - prefixLen - statusLen - 1)
      const bottomFillLen = Math.max(0, targetWidth - prefixLen - 1)
      const tabSpans = tabStrip.spans.map(span => ({
        index: span.index,
        startCol: 2 + span.offset,
        endCol: 2 + span.offset + span.len - 1
      }))
      return {
        topRow: topRightSide
          ? `${leadTop}${tabStrip.top}${' '.repeat(topFillLen)}${topRightSide}${rightWall}`
          : `${leadTop}${tabStrip.top}${' '.repeat(topFillLen)}${rightWall}`,
        middleRow: `${leadMiddle}${tabStrip.middle}${' '.repeat(gapLen)}${leftSide}${rightWall}`,
        bottomRow: `${leadBottom}${tabStrip.bottom}${chalk.hex(palette.accent)(BORDER_HORIZONTAL.repeat(bottomFillLen))}${rightCorner}`,
        tabSpans
      }
    }

    const bottomRow = chalk.hex(palette.accent)(BORDER_HORIZONTAL.repeat(targetWidth))
    const topPadLen = topRightSide
      ? Math.max(0, targetWidth - topRightLen - 2)
      : Math.max(0, targetWidth - 2)
    const padLen = Math.max(0, targetWidth - statusLen - 2)

    return {
      topRow: topRightSide
        ? `${leadTop}${' '.repeat(topPadLen)}${topRightSide}${rightWall}`
        : `${leadTop}${' '.repeat(topPadLen)}${rightWall}`,
      middleRow: `${leadMiddle}${' '.repeat(padLen)}${leftSide}${rightWall}`,
      bottomRow,
      tabSpans: []
    }
  }

  private buildHeaderBorderRowWithSpans(targetWidth: number, leftSide?: string): { line: string, tabSpans: TabBarColSpan[] } {
    const palette = this.palette()
    const tabs = this.tabBarProvider?.() || []
    const rightCap = chalk.hex(palette.accent)(BORDER_HORIZONTAL)
    const rightCapLen = 1

    if (!leftSide) {
      return {
        line: chalk.hex(palette.accent)(BORDER_HORIZONTAL.repeat(targetWidth)),
        tabSpans: []
      }
    }

    const leftCap = chalk.hex(palette.accent)(`${BORDER_HORIZONTAL}${BORDER_HORIZONTAL} `)
    const leftCapLen = 3
    const statusLen = stripAnsi(leftSide).length

    if (tabs.length > 0) {
      const maxTabWidth = targetWidth - leftCapLen - statusLen - rightCapLen - 5
      const tabStrip = this.formatTabStrip(tabs, maxTabWidth)
      if (tabStrip) {
        const fillLen = targetWidth - leftCapLen - statusLen - 1 - 1 - tabStrip.visibleLen - 2 - rightCapLen
        if (fillLen >= 1) {
          const ruleFill = chalk.hex(palette.accent)(BORDER_HORIZONTAL.repeat(fillLen))
          const rightRule = chalk.hex(palette.accent)(BORDER_HORIZONTAL)
          const baseCol = 1 + leftCapLen + statusLen + 1 + fillLen + 1
          const tabSpans = tabStrip.spans.map(span => ({
            index: span.index,
            startCol: baseCol + span.offset,
            endCol: baseCol + span.offset + span.len - 1
          }))
          return {
            line: `${leftCap}${leftSide} ${ruleFill} ${tabStrip.styled} ${rightRule}${rightCap}`,
            tabSpans
          }
        }
      }
    }

    const remaining = targetWidth - leftCapLen - statusLen - rightCapLen
    if (remaining >= 2) {
      const ruleFill = chalk.hex(palette.accent)(BORDER_HORIZONTAL.repeat(remaining - 1))
      return {
        line: `${leftCap}${leftSide} ${ruleFill}${rightCap}`,
        tabSpans: []
      }
    }
    const padLen = Math.max(0, remaining)
    return {
      line: `${leftCap}${leftSide}${' '.repeat(padLen)}${rightCap}`,
      tabSpans: []
    }
  }

  showAlert(
    message: string,
    promptText: string,
    status: SpinnerStatus = 'Warning',
    color: SpinnerColor = 'red'
  ) {
    const cols = this.transport.cols
    const totalRows = this.transport.rows
    const targetWidth = Math.max(0, cols - 1)
    const maxWidth = Math.max(10, targetWidth - 2)
    const maxHeight = Math.max(this.getBaseDialogHeight() + 1, this.getMaxDialogHeight(totalRows))

    this.alertMode = true
    this.chatMode = false
    this.responseMode = false
    this.promptMode = false
    this.state = 'done'
    this.status = status
    this.color = color
    this.alertStatus = status
    this.alertColor = color
    this.alertPrompt = promptText
    this.alertLines = this.wrapIndentedText(message, maxWidth)
    this.alertScrollOffset = 0

    const neededHeight = this.alertLines.length + this.getBaseDialogHeight()
    const newHeight = Math.max(this.getBaseDialogHeight() + 1, Math.min(maxHeight, neededHeight))
    this.setOverlayHeight(newHeight)
    this.renderAlert()
  }

  private renderAlert() {
    this.stopBlinkTimer()
    if (this.paused) {
      this.notifyStateChange()
      return
    }
    const palette = this.palette()
    const cols = this.transport.cols
    const totalRows = this.transport.rows
    const targetWidth = Math.max(0, cols - 1)
    const innerWidth = Math.max(0, targetWidth - 2)
    const K = this.barHeight
    const bgSeq = chalk.bgHex(palette.bg)(' ').replace(' ', '').replace('\x1b[49m', '')
    const bodyRowCount = this.getChatHistoryRowCount()
    const visibleLines = this.alertLines.slice(this.alertScrollOffset, this.alertScrollOffset + bodyRowCount)
    const isScrollable = this.alertLines.length > bodyRowCount
    this.renderedOverlayRows.clear()

    let buffer = '\x1b[?25l'
    let promptRow: number | undefined
    let promptCol: number | undefined

    const isTop = this.position === 'top'
    const headerIdx = isTop ? K - 1 : 0
    const headerMidIdx = isTop ? K - 2 : -1
    const headerTopIdx = isTop ? K - 3 : -1
    const promptIdx = isTop ? K - 4 : K - 1
    const eyeGlyph = HAL_EYE
    const eyeColor = this.alertColor === 'red'
      ? palette.danger
      : (this.alertColor === 'green' ? palette.success : palette.warn)
    const eye = chalk.bold.hex(eyeColor)(eyeGlyph)
    const statusText = chalk.bold.hex(eyeColor)(this.alertStatus)
    const hint = (targetWidth >= 50 && isScrollable) ? `${ARROW_UP}${ARROW_DOWN} to scroll` : ''
    const hintStyled = hint ? chalk.hex(palette.muted)(hint) : ''
    const headerLeftSide = this.formatStatusWithDetail(this.formatEyeStatus(eye, statusText), hintStyled)
    const topHeaderRows = isTop ? this.buildTopStatusRows(targetWidth, headerLeftSide) : null
    const bottomHeaderRow = !topHeaderRows ? this.buildHeaderBorderRowWithSpans(targetWidth, headerLeftSide) : null

    if (isTop && topHeaderRows) {
      this.setTabBarHitTargets(
        topHeaderRows.tabSpans,
        this.getRowForIndex(headerTopIdx, K, totalRows),
        this.getRowForIndex(headerIdx, K, totalRows)
      )
    } else if (bottomHeaderRow) {
      const headerRow = this.getRowForIndex(headerIdx, K, totalRows)
      this.setTabBarHitTargets(bottomHeaderRow.tabSpans, headerRow, headerRow)
    }

    for (let i = 0; i < K; i++) {
      const r = this.getRowForIndex(i, K, totalRows)
      let content = ''

      if (isTop && i === headerTopIdx && topHeaderRows) {
        content = topHeaderRows.topRow
      } else if (isTop && i === headerMidIdx && topHeaderRows) {
        content = topHeaderRows.middleRow
      } else if (i === headerIdx) {
        content = topHeaderRows
          ? topHeaderRows.bottomRow
          : (bottomHeaderRow?.line ?? '')
      } else if (i === promptIdx) {
        promptRow = r
        const promptText = this.alertPrompt.slice(0, Math.max(0, innerWidth))
        const leftStyled = chalk.bold.hex(palette.warn)(promptText)
        content = this.buildFramedRow(leftStyled, promptText.length, targetWidth)
        promptCol = 3 + promptText.length
      } else {
        const lineText = visibleLines[isTop ? i : i - 1] ?? ''
        let leftStyled = chalk.hex(palette.text)(lineText)
        if (lineText.startsWith('Hal detected ')) {
          leftStyled = chalk.bold.hex(palette.danger)(lineText)
        } else if (lineText.trimStart().startsWith('Command:')) {
          const idx = lineText.indexOf('Command:')
          const prefix = lineText.slice(0, idx + 'Command:'.length)
          const rest = lineText.slice(idx + 'Command:'.length)
          leftStyled = `${chalk.bold.hex(palette.warn)(prefix)}${chalk.bold.hex(palette.accent)(rest)}`
        } else if (lineText.trimStart().startsWith('Corrected Command to Execute:')) {
          const idx = lineText.indexOf('Corrected Command to Execute:')
          const prefix = lineText.slice(0, idx + 'Corrected Command to Execute:'.length)
          const rest = lineText.slice(idx + 'Corrected Command to Execute:'.length)
          leftStyled = `${chalk.bold.hex(palette.corrected)(prefix)}${chalk.bold.hex(palette.text)(rest)}`
        } else if (lineText.trimStart().startsWith('Issues Identified:')) {
          leftStyled = chalk.bold.hex(palette.text)(lineText)
        } else if (lineText.includes('[CRITICAL]')) {
          leftStyled = chalk.hex(palette.text)(lineText).replace('[CRITICAL]', chalk.bold.hex(palette.danger)('[CRITICAL]'))
        } else if (/\[(HIGH|MEDIUM|LOW)\]/.test(lineText)) {
          leftStyled = chalk.hex(palette.text)(lineText).replace(/\[(HIGH|MEDIUM|LOW)\]/, (m) => chalk.bold.hex(palette.warn)(m))
        }
        const leftLen = stripAnsi(lineText).length
        const selectedStyled = this.styleOverlayRow(r, lineText, leftStyled)
        content = this.buildFramedRow(selectedStyled, leftLen, targetWidth)
      }

      const styledBar = chalk.bgHex(palette.bg)(content)
      // eslint-disable-next-line no-control-regex
      const coloredBar = bgSeq ? styledBar.replace(/\x1b\[0m/g, `\x1b[0m${bgSeq}`).replace(/\x1b\[49m$/, '') : styledBar
      const finalLine = bgSeq ? `${coloredBar}${bgSeq}\x1b[K\x1b[0m` : `${coloredBar}\x1b[K`

      buffer += `\x1b[${r};1H${finalLine}`
    }

    if (promptRow !== undefined && promptCol !== undefined) {
      buffer += `\x1b[${promptRow};${promptCol}H\x1b[?25h`
    } else {
      buffer += '\x1b[?25l'
    }

    this.transport.write(buffer)
  }

  private renderChat() {
    this.stopBlinkTimer()
    if (this.paused) {
      this.notifyStateChange()
      return
    }
    const palette = this.palette()
    const cols = this.transport.cols
    const totalRows = this.transport.rows
    const targetWidth = Math.max(0, cols - 1)
    const innerWidth = Math.max(0, targetWidth - 2)
    const K = this.barHeight
    const bgSeq = chalk.bgHex(palette.bg)(' ').replace(' ', '').replace('\x1b[49m', '')
    const historyRowCount = this.getChatHistoryRowCount()
    const visibleHistory = this.chatHistory.slice(this.chatScrollOffset, this.chatScrollOffset + historyRowCount)
    this.renderedOverlayRows.clear()

    let buffer = '\x1b[?25l'
    let activePromptRow: number | undefined
    let activePromptCol: number | undefined

    const isTop = this.position === 'top'
    const headerIdx = isTop ? K - 1 : 0
    const headerMidIdx = isTop ? K - 2 : -1
    const headerTopIdx = isTop ? K - 3 : -1
    const promptIdx = isTop ? K - 4 : K - 1
    const eyeGlyph = HAL_EYE
    const eye = this.chatThinking ? chalk.bold.hex(palette.warn)(eyeGlyph) : chalk.bold.hex(palette.accent)(eyeGlyph)
    const statusText = this.chatThinking ? chalk.bold.hex(palette.warn)('Thinking') : chalk.bold.hex(palette.accent)('Ask')
    let hint = ''
    if (targetWidth >= 50 && this.isChatScrollable()) {
      hint = `${ARROW_UP}${ARROW_DOWN} to scroll ${BULLET} <Escape> to exit`
    } else if (targetWidth >= 35) {
      hint = '<Escape> to exit'
    }
    const hintStyled = hint ? chalk.hex(palette.muted)(hint) : ''
    const headerLeftSide = this.formatStatusWithDetail(this.formatEyeStatus(eye, statusText), hintStyled)
    const topHeaderRows = isTop ? this.buildTopStatusRows(targetWidth, headerLeftSide) : null
    const bottomHeaderRow = !topHeaderRows ? this.buildHeaderBorderRowWithSpans(targetWidth, headerLeftSide) : null

    if (isTop && topHeaderRows) {
      this.setTabBarHitTargets(
        topHeaderRows.tabSpans,
        this.getRowForIndex(headerTopIdx, K, totalRows),
        this.getRowForIndex(headerIdx, K, totalRows)
      )
    } else if (bottomHeaderRow) {
      const headerRow = this.getRowForIndex(headerIdx, K, totalRows)
      this.setTabBarHitTargets(bottomHeaderRow.tabSpans, headerRow, headerRow)
    }

    for (let i = 0; i < K; i++) {
      const r = this.getRowForIndex(i, K, totalRows)
      let content = ''

      if (isTop && i === headerTopIdx && topHeaderRows) {
        content = topHeaderRows.topRow
      } else if (isTop && i === headerMidIdx && topHeaderRows) {
        content = topHeaderRows.middleRow
      } else if (i === headerIdx) {
        content = topHeaderRows
          ? topHeaderRows.bottomRow
          : (bottomHeaderRow?.line ?? '')
      } else if (i === promptIdx) {
        if (this.chatThinking) {
          const leftText = `... ${this.chatThinkingMsg || 'Thinking'}`
          const leftStyled = chalk.bold.hex(palette.warn)(leftText)
          const leftLen = stripAnsi(leftText).length
          content = this.buildFramedRow(leftStyled, leftLen, targetWidth)
        } else {
          activePromptRow = r
          const prefix = '> '
          const prefixLen = prefix.length
          const maxTextLen = Math.max(0, innerWidth - prefixLen)

          let displayStart = 0
          if (this.promptCursor > maxTextLen - 1) {
            displayStart = Math.min(this.promptCursor - maxTextLen + 5, this.promptText.length - maxTextLen)
            if (displayStart < 0) displayStart = 0
          }
          const visibleText = this.promptText.slice(displayStart, displayStart + maxTextLen)
          const relativeCursor = this.promptCursor - displayStart

          const prefixStyled = chalk.bold.hex(palette.accent)(prefix)
          const textStyled = chalk.hex(palette.text)(visibleText)
          const leftPart = `${prefixStyled}${textStyled}`
          const leftLen = prefixLen + visibleText.length
          content = this.buildFramedRow(leftPart, leftLen, targetWidth)
          activePromptCol = 3 + prefixLen + relativeCursor
        }
      } else {
        const historyIdx = isTop ? i : i - 1
        const entry = visibleHistory[historyIdx]
        if (entry) {
          const displayText = this.formatChatHistoryLine(entry)
          let leftStyled = ''
          if (entry.role === 'user') {
            if (entry.isContinuation) {
              leftStyled = `${' '.repeat(USER_PREFIX.length)}${chalk.hex(palette.userText)(entry.text)}`
            } else {
              leftStyled = `${chalk.bold.hex(palette.accent)(USER_PREFIX)}${chalk.hex(palette.userText)(entry.text)}`
            }
          } else if (entry.role === 'action') {
            leftStyled = chalk.bold.hex(palette.warn)(entry.text)
          } else if (entry.text.startsWith('> Auto-executing:')) {
            leftStyled = chalk.bold.hex(palette.warn)(entry.text)
          } else {
            leftStyled = chalk.hex(palette.text)(entry.text)
          }
          const leftLen = stripAnsi(displayText).length
          const selectedStyled = this.styleOverlayRow(r, displayText, leftStyled)
          content = this.buildFramedRow(selectedStyled, leftLen, targetWidth)
        } else {
          content = this.buildFramedRow('', 0, targetWidth)
        }
      }

      const styledBar = chalk.bgHex(palette.bg)(content)
      // eslint-disable-next-line no-control-regex
      const coloredBar = bgSeq ? styledBar.replace(/\x1b\[0m/g, `\x1b[0m${bgSeq}`).replace(/\x1b\[49m$/, '') : styledBar
      const finalLine = bgSeq ? `${coloredBar}${bgSeq}\x1b[K\x1b[0m` : `${coloredBar}\x1b[K`

      buffer += `\x1b[${r};1H${finalLine}`
    }

    if (activePromptRow !== undefined && activePromptCol !== undefined) {
      buffer += `\x1b[${activePromptRow};${activePromptCol}H\x1b[?25h`
    } else {
      buffer += '\x1b[?25l'
    }

    this.transport.write(buffer)
  }

  saveCursor() {
    const pos = this.cursorPositionProvider?.()
    if (pos && pos.row >= 1 && pos.col >= 1) {
      this.savedCursorPos = { row: pos.row, col: pos.col }
      return
    }
    this.savedCursorPos = null
    if (!this.paused) {
      this.transport.write('\x1b7')
    }
  }

  restoreCursor() {
    if (this.paused) return
    if (this.savedCursorPos) {
      const { row, col } = this.savedCursorPos
      this.savedCursorPos = null
      this.transport.write(`\x1b[${row};${col}H`)
      return
    }
    const pos = this.cursorPositionProvider?.()
    if (pos && pos.row >= 1 && pos.col >= 1) {
      this.transport.write(`\x1b[${pos.row};${pos.col}H`)
      return
    }
    this.transport.write('\x1b8')
  }

  prompt(text: string, cursorOffset?: number) {
    if (this.chatMode) {
      this.promptMode = true
      this.promptText = text
      this.promptCursor = cursorOffset !== undefined ? Math.max(0, Math.min(text.length, cursorOffset)) : text.length
      this.setOverlayHeight(this.getChatHeight())
      const maxOffset = Math.max(0, this.chatHistory.length - this.getChatHistoryRowCount())
      this.chatScrollOffset = maxOffset
      this.renderChat()
      return
    }
    this.responseMode = false
    this.responseLines = []
    this.promptMode = true
    this.promptText = text
    this.promptCursor = cursorOffset !== undefined ? Math.max(0, Math.min(text.length, cursorOffset)) : text.length
    this.setOverlayHeight(this.getBaseDialogHeight())
    this.refresh()
  }

  endPrompt() {
    this.promptMode = false
    this.promptText = ''
    this.promptCursor = 0
  }

  refresh(char?: string, color?: SpinnerColor, message?: string, status?: SpinnerStatus | string) {
    if (this.paused) {
      this.stopBlinkTimer()
      this.notifyStateChange()
      return
    }

    if (this.alertMode) {
      this.renderAlert()
      return
    }

    if (this.chatMode) {
      this.setOverlayHeight(this.getChatHeight())
      const maxOffset = Math.max(0, this.chatHistory.length - this.getChatHistoryRowCount())
      this.chatScrollOffset = Math.min(this.chatScrollOffset, maxOffset)
      this.renderChat()
      return
    }

    if (this.responseMode) {
      this.renderResponse()
      return
    }

    const palette = this.palette()
    const cols = this.transport.cols
    const targetWidth = Math.max(0, cols - 1)
    const innerWidth = Math.max(0, targetWidth - 2)

    if (this.promptMode) {
      this.stopBlinkTimer()
      const eyeGlyph = char || HAL_EYE
      let hint = ''
      if (targetWidth >= 35) {
        hint = '<Escape> to exit'
      }
      const hintStyled = hint ? chalk.hex(palette.muted)(hint) : ''
      const leftSide = this.formatStatusWithDetail(
        this.formatEyeStatus(chalk.bold.hex(palette.accent)(eyeGlyph), chalk.bold.hex(palette.accent)('Ask')),
        hintStyled
      )
      const prefix = '> '
      const prefixLen = prefix.length
      const maxTextLen = Math.max(0, innerWidth - prefixLen)

      let displayStart = 0
      if (this.promptCursor > maxTextLen - 1) {
        displayStart = Math.min(this.promptCursor - maxTextLen + 5, this.promptText.length - maxTextLen)
        if (displayStart < 0) displayStart = 0
      }
      const visibleText = this.promptText.slice(displayStart, displayStart + maxTextLen)
      const relativeCursor = this.promptCursor - displayStart

      const prefixStyled = chalk.bold.hex(palette.accent)(prefix)
      const textStyled = chalk.hex(palette.text)(visibleText)
      const leftPart = `${prefixStyled}${textStyled}`
      const leftLen = prefixLen + visibleText.length
      const content = this.buildFramedRow(leftPart, leftLen, targetWidth)

      const styledBar = chalk.bgHex(palette.bg)(content)
      const bgSeq = chalk.bgHex(palette.bg)(' ').replace(' ', '').replace('\x1b[49m', '')
      // eslint-disable-next-line no-control-regex
      const coloredBar = bgSeq ? styledBar.replace(/\x1b\[0m/g, `\x1b[0m${bgSeq}`).replace(/\x1b\[49m$/, '') : styledBar
      const finalContent = bgSeq ? `${coloredBar}${bgSeq}\x1b[K\x1b[0m` : `${coloredBar}\x1b[K`

      const cursorCol = 3 + prefixLen + relativeCursor
      this.renderBottomBar(finalContent, leftSide, cursorCol)
      return
    }

    if ((this.status === 'Working' || (this.status as string) === 'Running') && this.runningCmd && message === undefined) {
      this.updateRunningMessage()
    }

    const activeColor = color || this.color
    const activeStatus = (status || (message && ['Watching', 'Working', 'Thinking', 'Waiting', 'Ask', 'Response', 'Failed', 'Listening', 'Running', 'Error'].includes(message) ? message : undefined) || (color ? (color === 'green' ? 'Watching' : (color === 'red' ? 'Failed' : 'Thinking')) : this.status)) as SpinnerStatus
    const rawMsg = message !== undefined ? message : this.message
    const activeMsg = (rawMsg && ['Watching', 'Working', 'Thinking', 'Waiting', 'Ask', 'Response', 'Failed', 'Listening', 'Running', 'Error'].includes(rawMsg)) ? '' : rawMsg
    const eyeGlyph = char || HAL_EYE

    this.syncBlinkTimer()
    const isWaitingBlinkOff = activeStatus === 'Waiting' && !this.blinkOn
    let eye = ''
    let statusText = ''

    if (isWaitingBlinkOff) {
      eye = chalk.dim.hex(palette.rule)(eyeGlyph)
      statusText = chalk.dim.hex(palette.rule)(activeStatus)
    } else if (activeColor === 'green') {
      eye = chalk.bold.hex(palette.success)(eyeGlyph)
      statusText = chalk.bold.hex(palette.success)(activeStatus)
    } else if (activeColor === 'orange' || activeColor === 'yellow') {
      eye = chalk.bold.hex(palette.warn)(eyeGlyph)
      statusText = chalk.bold.hex(palette.warn)(activeStatus)
    } else {
      eye = chalk.bold.hex(palette.danger)(eyeGlyph)
      statusText = chalk.bold.hex(palette.danger)(activeStatus)
    }

    const leftPrefix = this.formatEyeStatus(eye, statusText)
    const leftPrefixLen = stripAnsi(leftPrefix).length
    let leftSide = leftPrefix
    let topRightSide: string | undefined

    const tabs = this.tabBarProvider?.() || []
    const tabsWidth = tabs.reduce((sum, tab) => sum + (tab.isAddButton ? 5 : tab.label.length + 7), 0)
    const hasRightMessage = Boolean(activeMsg || this.voiceMessage)
    const reservedForTabs = tabs.length > 0
      ? (!hasRightMessage
        ? Math.min(Math.floor(targetWidth * 0.45), tabsWidth)
        : (this.position === 'top' ? Math.min(Math.floor(targetWidth * 0.5), tabsWidth) : 0))
      : 0

    const minGap = tabs.length > 0 && this.position === 'top' ? 6 : 0

    if (this.consoleScrollOffset > 0) {
      this.syncVoiceMarqueeTimer(false)
      const scrollLabel = `↑${this.consoleScrollOffset}/${this.consoleScrollTotal} (Esc)`
      const maxMsgLen = Math.max(0, targetWidth - 4 - leftPrefixLen - 3 - reservedForTabs - minGap)
      if (maxMsgLen >= 6) {
        const displayScroll = scrollLabel.length > maxMsgLen ? `↑${this.consoleScrollOffset}` : scrollLabel
        leftSide = this.formatStatusWithDetail(leftPrefix, chalk.bold.hex(palette.warn)(displayScroll))
      }
    } else if (activeMsg) {
      this.syncVoiceMarqueeTimer(false)
      const rawLeft = activeMsg.trim()
      const maxMsgLen = Math.max(0, targetWidth - 4 - leftPrefixLen - 3 - reservedForTabs - minGap)
      if (maxMsgLen > 0) {
        const rawLeftLen = stripAnsi(rawLeft).length
        const displayLeft = rawLeftLen > maxMsgLen
          ? (maxMsgLen > 3 ? `${rawLeft.slice(0, maxMsgLen - 3)}...` : rawLeft.slice(0, maxMsgLen))
          : rawLeft

        let leftStyled = displayLeft
        if (!displayLeft.includes('\x1b[')) {
          if (displayLeft.startsWith('Fix:')) {
            leftStyled = `${chalk.bold.hex(palette.success)('Fix:')}${chalk.hex(palette.text)(displayLeft.slice(4))}`
          } else if (displayLeft.startsWith('Diagnosing failure')) {
            leftStyled = chalk.bold.hex(palette.warn)(displayLeft)
          } else {
            leftStyled = chalk.hex(palette.text)(displayLeft)
          }
        }

        leftSide = this.formatStatusWithDetail(leftPrefix, leftStyled)
      }
    } else if (this.voiceMessage) {
      const voiceColor = this.voiceMessage.color
      const voiceHex = voiceColor === 'green'
        ? palette.success
        : (voiceColor === 'red'
          ? palette.danger
          : (voiceColor === 'orange' || voiceColor === 'yellow' ? palette.warn : palette.text))
      const maxVoiceWidth = Math.max(0, targetWidth - 4 - leftPrefixLen - 3 - reservedForTabs - minGap)
      const normalizedVoice = this.voiceMessage.text.replace(/\s+/g, ' ').trim()
      if (maxVoiceWidth >= 10 && normalizedVoice) {
        const needsMarquee = normalizedVoice.length > maxVoiceWidth
        const display = needsMarquee
          ? this.getMarqueeSlice(normalizedVoice, maxVoiceWidth, this.voiceMarqueeOffset)
          : normalizedVoice
        leftSide = this.formatStatusWithDetail(leftPrefix, chalk.italic.hex(voiceHex)(display))
        this.syncVoiceMarqueeTimer(needsMarquee && !this.paused && !this.chatMode && !this.alertMode && !this.responseMode && !this.promptMode)
      } else {
        this.syncVoiceMarqueeTimer(false)
      }
    } else if (targetWidth - reservedForTabs >= (tabs.length > 0 ? 44 : 35)) {
      this.syncVoiceMarqueeTimer(false)
      const hint = `<${this.shortcutHint}> to chat`
      leftSide = this.formatStatusWithDetail(leftPrefix, chalk.hex(palette.muted)(hint))
    } else {
      this.syncVoiceMarqueeTimer(false)
    }

    if (this.position === 'top') {
      this.renderTopThreeLineBar(leftSide, topRightSide)
      return
    }

    this.renderSingleLineBar(leftSide)
  }

  private renderTopThreeLineBar(leftSide: string, topRightSide?: string) {
    const palette = this.palette()
    const cols = this.transport.cols
    const rows = this.transport.rows
    const targetWidth = Math.max(0, cols - 1)
    const { save, restore } = this.getCursorSaveRestore()
    const bgSeq = chalk.bgHex(palette.bg)(' ').replace(' ', '').replace('\x1b[49m', '')
    const styleLine = (raw: string) => {
      const styled = chalk.bgHex(palette.bg)(raw)
      // eslint-disable-next-line no-control-regex
      const colored = bgSeq ? styled.replace(/\x1b\[0m/g, `\x1b[0m${bgSeq}`).replace(/\x1b\[49m$/, '') : styled
      return bgSeq ? `${colored}${bgSeq}\x1b[K\x1b[0m` : `${colored}\x1b[K`
    }

    const { topRow, middleRow, bottomRow, tabSpans } = this.buildTopStatusRows(targetWidth, leftSide, topRightSide)
    this.setTabBarHitTargets(tabSpans, 1, Math.min(3, rows))
    const finalTop = styleLine(topRow)
    const finalMiddle = styleLine(middleRow)
    const finalBottom = styleLine(bottomRow)
    const showCursor = this.cursorHiddenProvider?.() ? '' : '\x1b[?25h'
    const row2Seq = rows > 1 ? `\x1b[2;1H${finalMiddle}` : ''
    const row3Seq = rows > 2 ? `\x1b[3;1H${finalBottom}` : ''

    this.transport.write(`\x1b[?25l${save}\x1b[1;1H${finalTop}${row2Seq}${row3Seq}${restore}${showCursor}`)
  }

  private renderSingleLineBar(leftSide: string) {
    const palette = this.palette()
    const cols = this.transport.cols
    const rows = this.transport.rows
    const targetWidth = Math.max(0, cols - 1)
    const { save, restore } = this.getCursorSaveRestore()
    const bgSeq = chalk.bgHex(palette.bg)(' ').replace(' ', '').replace('\x1b[49m', '')
    const styleLine = (raw: string) => {
      const styled = chalk.bgHex(palette.bg)(raw)
      // eslint-disable-next-line no-control-regex
      const colored = bgSeq ? styled.replace(/\x1b\[0m/g, `\x1b[0m${bgSeq}`).replace(/\x1b\[49m$/, '') : styled
      return bgSeq ? `${colored}${bgSeq}\x1b[K\x1b[0m` : `${colored}\x1b[K`
    }

    const { line: lineRaw, tabSpans } = this.buildHeaderBorderRowWithSpans(targetWidth, leftSide)
    this.setTabBarHitTargets(tabSpans, rows, rows)
    const finalLine = styleLine(lineRaw)
    const showCursor = this.cursorHiddenProvider?.() ? '' : '\x1b[?25h'

    this.transport.write(`\x1b[?25l${save}\x1b[${rows};1H${finalLine}${restore}${showCursor}`)
  }

  private renderBottomBar(content: string, leftSide?: string, cursorCol?: number) {
    const palette = this.palette()
    const cols = this.transport.cols
    const rows = this.transport.rows
    const targetWidth = Math.max(0, cols - 1)
    const { save, restore } = this.getCursorSaveRestore()
    const bgSeq = chalk.bgHex(palette.bg)(' ').replace(' ', '').replace('\x1b[49m', '')
    const styleLine = (raw: string) => {
      const styled = chalk.bgHex(palette.bg)(raw)
      // eslint-disable-next-line no-control-regex
      const colored = bgSeq ? styled.replace(/\x1b\[0m/g, `\x1b[0m${bgSeq}`).replace(/\x1b\[49m$/, '') : styled
      return bgSeq ? `${colored}${bgSeq}\x1b[K\x1b[0m` : `${colored}\x1b[K`
    }

    const isTop = this.position === 'top'
    const contentRow = isTop ? 1 : rows
    let headerSeq = ''

    if (isTop) {
      const { topRow, middleRow, bottomRow, tabSpans } = this.buildTopStatusRows(targetWidth, leftSide || '')
      const finalHeaderTop = styleLine(topRow)
      const finalHeaderMiddle = styleLine(middleRow)
      const finalHeaderBottom = styleLine(bottomRow)
      if (rows >= 4) {
        headerSeq = `\x1b[2;1H${finalHeaderTop}\x1b[3;1H${finalHeaderMiddle}\x1b[4;1H${finalHeaderBottom}`
        this.setTabBarHitTargets(tabSpans, 2, 4)
      } else if (rows === 3) {
        headerSeq = `\x1b[2;1H${finalHeaderMiddle}\x1b[3;1H${finalHeaderBottom}`
        this.setTabBarHitTargets(tabSpans, 2, 3)
      } else if (rows === 2) {
        headerSeq = `\x1b[2;1H${finalHeaderBottom}`
        this.setTabBarHitTargets(tabSpans, 2, 2)
      } else {
        this.tabBarHitTargets = []
      }
    } else {
      const { line: topBorderRaw, tabSpans } = this.buildHeaderBorderRowWithSpans(targetWidth, leftSide)
      const finalTop = styleLine(topBorderRaw)
      const headerRow = Math.max(1, rows - 1)
      headerSeq = rows > 1 ? `\x1b[${headerRow};1H${finalTop}` : ''
      if (rows > 1) {
        this.setTabBarHitTargets(tabSpans, headerRow, headerRow)
      } else {
        this.tabBarHitTargets = []
      }
    }

    if (cursorCol !== undefined) {
      this.transport.write(`\x1b[?25l${headerSeq}\x1b[${contentRow};1H${content}\x1b[${contentRow};${cursorCol}H\x1b[?25h`)
    } else {
      const showCursor = this.cursorHiddenProvider?.() ? '' : '\x1b[?25h'
      this.transport.write(`\x1b[?25l${save}${headerSeq}\x1b[${contentRow};1H${content}${restore}${showCursor}`)
    }
  }
}
