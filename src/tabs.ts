import { spawn } from 'child_process'
import * as os from 'os'
import * as path from 'path'

import {
  ShellOptions,
  ShellSession,
  TabAction,
  extractProgramName
} from './shell'
import {
  OSC_11_QUERY,
  TabBarItem,
  TerminalTheme,
  detectThemeFromColorFgBg,
  parseOsc11Theme
} from './spinner'
import { RoutineScheduler } from './routines/scheduler'
import { isMockLLM } from './llm'

export type TabShortcutAction = TabAction

export { extractProgramName }

export const TAB_TITLE_MAX_WIDTH = 30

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

export function parseTabShortcut(chunk: string): TabShortcutAction | null {
  let code = -1

  if (chunk === '\x1bt' || chunk === '\x1bT') return { type: 'new' }
  if (chunk === '\x1bn' || chunk === '\x1bN') return { type: 'next' }
  if (chunk === '\x1bp' || chunk === '\x1bP') return { type: 'prev' }
  if (chunk === '\x1bw' || chunk === '\x1bW') return { type: 'close' }

  if (chunk.length === 2 && chunk[0] === '\x1b' && chunk[1] >= '1' && chunk[1] <= '9') {
    return { type: 'switch', index: parseInt(chunk[1], 10) - 1 }
  }

  // Kitty keyboard protocol (\x1b[<codepoint>;3u) and xterm modifyOtherKeys (\x1b[27;3;<codepoint>~)
  // eslint-disable-next-line no-control-regex
  const kittyMatch = chunk.match(/^\x1b\[(\d+);3u$/)
  // eslint-disable-next-line no-control-regex
  const modOtherMatch = chunk.match(/^\x1b\[27;3;(\d+)~$/)
  if (kittyMatch) {
    code = parseInt(kittyMatch[1], 10)
  } else if (modOtherMatch) {
    code = parseInt(modOtherMatch[1], 10)
  }

  if (code === 116 || code === 84) return { type: 'new' }
  if (code === 110 || code === 78) return { type: 'next' }
  if (code === 112 || code === 80) return { type: 'prev' }
  if (code === 119 || code === 87) return { type: 'close' }
  if (code >= 49 && code <= 57) {
    return { type: 'switch', index: code - 49 }
  }

  return null
}

export type TabModeCommand =
  | { type: 'action', action: TabAction, stayInTabMode: boolean }
  | { type: 'exit' }
  | { type: 'ignore' }

export function parseTabModeInput(chunk: string): TabModeCommand {
  let key = chunk

  if (key.includes('\x1b[')) {
    // Decode Kitty CSI u sequences and ignore key-release / standalone modifier events
    // eslint-disable-next-line no-control-regex
    key = key.replace(/\x1b\[(\d+)(?::(\d*))?(?::(\d+))?(?:;(\d+)(?::(\d+))?)?u/g, (match, codeStr, shiftedStr, _baseStr, modStr, eventStr) => {
      const code = parseInt(codeStr, 10)
      const shifted = shiftedStr ? parseInt(shiftedStr, 10) : 0
      const mods = modStr ? parseInt(modStr, 10) : 1
      const event = eventStr ? parseInt(eventStr, 10) : 1

      if (event === 3 || (code >= 57441 && code <= 57454)) return ''
      if (mods === 5 && (code === 32 || (code >= 64 && code <= 122))) {
        return String.fromCharCode(code & 0x1f)
      }
      if (mods === 1 && code === 27) return '\x1b'
      if (mods === 1 && code === 13) return '\r'
      if (mods === 1 && code >= 32 && code <= 126) return String.fromCharCode(code)
      if (mods === 2) {
        const charCode = shifted || code
        if (charCode >= 32 && charCode <= 126) return String.fromCharCode(charCode)
      }
      return match
    // eslint-disable-next-line no-control-regex
    }).replace(/\x1b\[27;5;(\d+)~/g, (_match, codeStr) => {
      const code = parseInt(codeStr, 10)
      return String.fromCharCode(code & 0x1f)
    })
  }

  if (!key) return { type: 'ignore' }
  if (key === 't' || key === 'T' || key === 'c' || key === 'C' || key === '+') {
    return { type: 'action', action: { type: 'new' }, stayInTabMode: false }
  }
  if (key === 'w' || key === 'W' || key === 'x' || key === 'X') {
    return { type: 'action', action: { type: 'close' }, stayInTabMode: false }
  }
  if (key === 'n' || key === 'N' || key === 'l' || key === 'L' || key === '\x1b[C' || key === '\x1bOC') {
    return { type: 'action', action: { type: 'next' }, stayInTabMode: true }
  }
  if (key === 'p' || key === 'P' || key === 'h' || key === 'H' || key === '\x1b[D' || key === '\x1bOD') {
    return { type: 'action', action: { type: 'prev' }, stayInTabMode: true }
  }
  if (key.length === 1 && key >= '1' && key <= '9') {
    return { type: 'action', action: { type: 'switch', index: parseInt(key, 10) - 1 }, stayInTabMode: false }
  }
  return { type: 'exit' }
}

export class TabManager {
  private options: ShellOptions
  private sessions: ShellSession[] = []
  private activeIndex = -1
  private tabMode = false
  private routineScheduler: RoutineScheduler
  private currentTheme: TerminalTheme | undefined
  private wasRaw = false
  private isCleanedUp = false
  private isReloading = false
  private isCreatingTab = false
  private stdinListener?: (chunk: string | Buffer) => void
  private resizeListener?: () => void
  private tabRefreshTimer: NodeJS.Timeout | null = null

  private exitHandler = () => {
    this.cleanup()
  }

  private signalHandler = () => {
    this.cleanup()
    process.exit(0)
  }

  constructor(options: ShellOptions = {}) {
    this.options = options
    this.routineScheduler = new RoutineScheduler()
  }

  getSessions(): ShellSession[] {
    return [...this.sessions]
  }

  getActiveIndex(): number {
    return this.activeIndex
  }

  isTabMode(): boolean {
    return this.tabMode
  }

  enterTabMode(): void {
    this.tabMode = true
    this.getActiveSession()?.setTabModeIndicator(true)
  }

  exitTabMode(): void {
    if (!this.tabMode) return
    this.tabMode = false
    this.getActiveSession()?.setTabModeIndicator(false)
  }

  getActiveSession(): ShellSession | null {
    if (this.activeIndex < 0 || this.activeIndex >= this.sessions.length) {
      return null
    }
    return this.sessions[this.activeIndex]
  }

  getTabBarItems(): TabBarItem[] {
    return this.sessions.map((session, index) => {
      const { color, hasActivity } = session.getTabStatus()
      return {
        index: index + 1,
        label: formatTabLabel(session.getCachedCwd(), session.getCachedForegroundProgram()),
        active: index === this.activeIndex,
        color,
        hasActivity: index !== this.activeIndex && hasActivity
      }
    })
  }

  async start(): Promise<void> {
    const envTheme = detectThemeFromColorFgBg(process.env.COLORFGBG)

    if (process.stdout.isTTY) {
      process.stdout.write('\x1b[?1004h\x1b[=0u\x1b[<u\x1b[<2u\x1b[>4;0m\x1b[2J\x1b[H')
    }

    this.wasRaw = !!process.stdin.isRaw
    if (typeof process.stdin.setRawMode === 'function') {
      process.stdin.setRawMode(true)
    }
    process.stdin.resume()
    process.stdin.setEncoding('utf8')

    this.stdinListener = async (chunk: string | Buffer) => {
      await this.handleInput(chunk.toString())
    }
    process.stdin.on('data', this.stdinListener)

    this.resizeListener = () => {
      const cols = process.stdout.columns || 80
      const totalRows = process.stdout.rows || 24
      for (const session of this.sessions) {
        session.handleResize(cols, totalRows)
      }
    }
    process.stdout.on('resize', this.resizeListener)

    if (envTheme) {
      this.currentTheme = envTheme
    }
    if (process.stdout.isTTY && process.stdin.isTTY) {
      process.stdout.write(OSC_11_QUERY)
    }

    this.routineScheduler.start()

    process.on('exit', this.exitHandler)
    process.on('SIGINT', this.signalHandler)
    process.on('SIGTERM', this.signalHandler)
    process.on('SIGHUP', this.signalHandler)
    process.on('SIGQUIT', this.signalHandler)

    await this.createTab(this.options.cwd || process.cwd())
  }

  async createTab(cwd?: string): Promise<ShellSession | null> {
    if (this.isCreatingTab) return null
    this.isCreatingTab = true

    try {
      const current = this.getActiveSession()
      const targetCwd = cwd || current?.getCwd() || process.cwd()

      if (current) {
        current.detach()
      }

      const session = new ShellSession({
        ...this.options,
        cwd: targetCwd,
        managed: true,
        tabBarProvider: () => this.getTabBarItems(),
        onStateChange: () => this.scheduleTabBarRefresh(),
        onExit: (exitedSession) => this.handleSessionExit(exitedSession),
        onReload: (reloadCwd) => this.reloadAll(reloadCwd),
        onTabAction: (action) => this.executeTabAction(action),
        onEnterTabMode: () => this.enterTabMode()
      })

      this.sessions.push(session)
      this.activeIndex = this.sessions.length - 1

      if (this.currentTheme) {
        session.setTheme(this.currentTheme)
      }

      await session.start()
      return session
    } finally {
      this.isCreatingTab = false
    }
  }

  switchToTab(index: number): void {
    if (index < 0 || index >= this.sessions.length || index === this.activeIndex) {
      return
    }

    const previous = this.getActiveSession()
    if (previous) {
      previous.detach()
    }

    this.activeIndex = index
    const next = this.getActiveSession()
    if (next) {
      next.attach()
    }
  }

  nextTab(): void {
    if (this.sessions.length <= 1) return
    this.switchToTab((this.activeIndex + 1) % this.sessions.length)
  }

  prevTab(): void {
    if (this.sessions.length <= 1) return
    this.switchToTab((this.activeIndex - 1 + this.sessions.length) % this.sessions.length)
  }

  closeActiveTab(): void {
    const active = this.getActiveSession()
    if (!active) return
    active.terminate()
    this.handleSessionExit(active)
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
    this.sessions.splice(idx, 1)

    if (this.sessions.length === 0) {
      this.activeIndex = -1
      this.cleanup()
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
    }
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
        if (process.stdout.isTTY && process.stdin.isTTY) {
          process.stdout.write(OSC_11_QUERY)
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

    if (this.tabMode) {
      const cmd = parseTabModeInput(chunk)
      if (cmd.type === 'ignore') {
        return
      }
      if (cmd.type === 'exit') {
        this.exitTabMode()
        return
      }
      if (cmd.stayInTabMode) {
        await this.executeTabAction(cmd.action)
        this.getActiveSession()?.setTabModeIndicator(true)
      } else {
        this.tabMode = false
        await this.executeTabAction(cmd.action)
        this.getActiveSession()?.setTabModeIndicator(false)
      }
      return
    }

    const tabAction = parseTabShortcut(chunk)
    if (tabAction) {
      await this.executeTabAction(tabAction)
      return
    }

    const active = this.getActiveSession()
    if (active) {
      await active.handleInput(chunk)
    }
  }

  private reloadAll(cwd: string): void {
    const reloadEnv: Record<string, string> = {}

    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && key !== 'HAL_SHELL' && key !== 'HAL_SHELL_SOCKET' && key !== 'HAL_SESSION_ID') {
        reloadEnv[key] = value
      }
    }

    this.isReloading = true
    this.cleanup()

    if (process.stdout.isTTY) {
      process.stdout.write('\x1b[2J\x1b[H')
    }

    process.on('SIGINT', () => {})
    const child = spawn(process.execPath, process.argv.slice(1), {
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

  private cleanup(): void {
    if (this.isCleanedUp) return
    this.isCleanedUp = true

    if (this.tabRefreshTimer) {
      clearTimeout(this.tabRefreshTimer)
      this.tabRefreshTimer = null
    }

    for (const session of this.sessions) {
      session.terminate()
    }
    this.sessions = []
    this.activeIndex = -1

    if (this.resizeListener) {
      process.stdout.off('resize', this.resizeListener)
      this.resizeListener = undefined
    }

    if (this.stdinListener) {
      process.stdin.off('data', this.stdinListener)
      this.stdinListener = undefined
    }

    try {
      if (process.stdout.isTTY) {
        process.stdout.write('\x1b[?2004l\x1b[?1004l\x1b[=0u\x1b[<u\x1b[<2u\x1b[>4;0m')
      }
      if (process.stdin.isTTY) {
        process.stdin.setRawMode(this.wasRaw)
        process.stdin.pause()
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
