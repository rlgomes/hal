import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach
} from 'vitest'
import { EventEmitter } from 'events'

const mockPtySpawn = vi.fn(() => {
  const emitter = new EventEmitter()
  return {
    pid: 99999,
    write: vi.fn(),
    resize: vi.fn(),
    kill: vi.fn(),
    onData: vi.fn((cb: (d: string) => void) => {
      emitter.on('data', cb)
      return { dispose: () => emitter.off('data', cb) }
    }),
    onExit: vi.fn((cb: (e: { exitCode: number }) => void) => {
      emitter.on('exit', cb)
      return { dispose: () => emitter.off('exit', cb) }
    })
  }
})

vi.mock('node-pty', () => ({
  spawn: (...args: unknown[]) => mockPtySpawn(...args),
  default: {
    spawn: (...args: unknown[]) => mockPtySpawn(...args)
  }
}))

import { TabManager } from '../src/tabs'
import { ShellSession } from '../src/shell'

describe('TabManager unit tests', () => {
  const origColorFgBg = process.env.COLORFGBG
  let stdoutWriteSpy: ReturnType<typeof vi.spyOn>
  let startSpy: ReturnType<typeof vi.spyOn>
  let attachSpy: ReturnType<typeof vi.spyOn>
  let detachSpy: ReturnType<typeof vi.spyOn>
  let terminateSpy: ReturnType<typeof vi.spyOn>
  let resizeSpy: ReturnType<typeof vi.spyOn>
  let themeSpy: ReturnType<typeof vi.spyOn>
  let focusSpy: ReturnType<typeof vi.spyOn>
  let refreshSpy: ReturnType<typeof vi.spyOn>
  let inputSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.useFakeTimers()
    stdoutWriteSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    startSpy = vi.spyOn(ShellSession.prototype, 'start').mockResolvedValue(undefined)
    attachSpy = vi.spyOn(ShellSession.prototype, 'attach').mockImplementation(() => {})
    detachSpy = vi.spyOn(ShellSession.prototype, 'detach').mockImplementation(() => {})
    terminateSpy = vi.spyOn(ShellSession.prototype, 'terminate').mockImplementation(() => {})
    resizeSpy = vi.spyOn(ShellSession.prototype, 'handleResize').mockImplementation(() => {})
    themeSpy = vi.spyOn(ShellSession.prototype, 'setTheme').mockImplementation(() => {})
    focusSpy = vi.spyOn(ShellSession.prototype, 'setFocused').mockImplementation(() => {})
    refreshSpy = vi.spyOn(ShellSession.prototype, 'refreshStatusBar').mockImplementation(() => {})
    inputSpy = vi.spyOn(ShellSession.prototype, 'handleInput').mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.useRealTimers()
    if (origColorFgBg === undefined) {
      delete process.env.COLORFGBG
    } else {
      process.env.COLORFGBG = origColorFgBg
    }
    stdoutWriteSpy.mockRestore()
    startSpy.mockRestore()
    attachSpy.mockRestore()
    detachSpy.mockRestore()
    terminateSpy.mockRestore()
    resizeSpy.mockRestore()
    themeSpy.mockRestore()
    focusSpy.mockRestore()
    refreshSpy.mockRestore()
    inputSpy.mockRestore()
  })

  it('manages tab lifecycle, theme propagation, resize, switching, and inactive exit', async () => {
    process.env.COLORFGBG = '15;0'
    const manager = new TabManager()
    const rawManager = manager as unknown as {
      handleInput: (chunk: string) => Promise<void>
      handleSessionExit: (session: ShellSession) => void
      scheduleTabBarRefresh: () => void
      exitHandler: () => void
      cleanup: () => void
    }

    await manager.start()

    // Initial tab created with envTheme applied
    expect(manager.getSessions()).toHaveLength(1)
    expect(manager.getActiveIndex()).toBe(0)
    expect(themeSpy).toHaveBeenCalledWith('dark')

    // Single-tab nextTab / prevTab and out-of-bounds switchToTab are no-ops
    manager.nextTab()
    manager.prevTab()
    manager.switchToTab(-1)
    manager.switchToTab(5)
    manager.switchToTab(0)
    expect(manager.getActiveIndex()).toBe(0)

    // Create two more tabs
    await manager.createTab('/tmp')
    await manager.createTab('/tmp')
    expect(manager.getSessions()).toHaveLength(3)
    expect(manager.getActiveIndex()).toBe(2)

    // Resize propagates to all sessions
    process.stdout.emit('resize')
    expect(resizeSpy).toHaveBeenCalledTimes(3)

    // Alt+1 switches to tab 0, Alt+n switches to tab 1
    await rawManager.handleInput('\x1b1')
    expect(manager.getActiveIndex()).toBe(0)
    await rawManager.handleInput('\x1bn')
    expect(manager.getActiveIndex()).toBe(1)

    // Focus events and OSC 11 theme updates propagate to all sessions
    await rawManager.handleInput('\x1b[O')
    expect(focusSpy).toHaveBeenCalledWith(false)
    await rawManager.handleInput('\x1b[I')
    expect(focusSpy).toHaveBeenCalledWith(true)

    themeSpy.mockClear()
    await rawManager.handleInput('\x1b]11;rgb:ffff/ffff/ffff\x07')
    expect(themeSpy).toHaveBeenCalledWith('light')
    expect(inputSpy).not.toHaveBeenCalled()

    // OSC 11 with trailing input forwards remainder to active session
    await rawManager.handleInput('\x1b]11;rgb:0000/0000/0000\x07abc')
    expect(themeSpy).toHaveBeenCalledWith('dark')
    expect(inputSpy).toHaveBeenCalledWith('abc')

    // scheduleTabBarRefresh debounces and refreshes active session status bar
    refreshSpy.mockClear()
    rawManager.scheduleTabBarRefresh()
    rawManager.scheduleTabBarRefresh()
    vi.advanceTimersByTime(50)
    expect(refreshSpy).toHaveBeenCalledTimes(1)

    // Trigger onStateChange callback on a session to schedule tab bar refresh
    const sessions = manager.getSessions()
    const firstSession = sessions[0] as unknown as { onStateChangeCallback?: () => void }
    firstSession.onStateChangeCallback?.()

    // Inactive tab before active tab exits -> activeIndex decrements and status bar refreshes
    refreshSpy.mockClear()
    rawManager.handleSessionExit(sessions[0])
    expect(manager.getSessions()).toHaveLength(2)
    expect(manager.getActiveIndex()).toBe(0)
    expect(refreshSpy).toHaveBeenCalled()

    // Pending tabRefreshTimer is cleared during cleanup via exitHandler
    rawManager.scheduleTabBarRefresh()
    rawManager.exitHandler()
    expect(manager.getSessions()).toHaveLength(0)
    expect(manager.getActiveIndex()).toBe(-1)
  })

  it('handles /tab new, next, previous, switch, and close slash commands', async () => {
    const manager = new TabManager()
    const rawManager = manager as unknown as {
      exitHandler: () => void
    }
    const runSlash = (cmd: string) => {
      const active = manager.getActiveSession() as unknown as { handleSlashCommand: (query: string) => boolean }
      return active.handleSlashCommand(cmd)
    }

    await manager.start()
    expect(manager.getSessions()).toHaveLength(1)

    expect(runSlash('/tab new')).toBe(true)
    await Promise.resolve()
    expect(manager.getSessions()).toHaveLength(2)
    expect(manager.getActiveIndex()).toBe(1)

    expect(runSlash('/tab previous')).toBe(true)
    expect(manager.getActiveIndex()).toBe(0)

    expect(runSlash('/tab next')).toBe(true)
    expect(manager.getActiveIndex()).toBe(1)

    expect(runSlash('/tab 1')).toBe(true)
    expect(manager.getActiveIndex()).toBe(0)

    expect(runSlash('/tab close')).toBe(true)
    expect(manager.getSessions()).toHaveLength(1)
    expect(manager.getActiveIndex()).toBe(0)

    // Invalid /tab subcommand is handled (shows usage) without throwing
    expect(runSlash('/tab unknown')).toBe(true)

    rawManager.exitHandler()
  })

  it('supports double-tap Ctrl+Space Tab Mode for creating, cycling, jumping, and closing tabs', async () => {
    const manager = new TabManager()
    const rawManager = manager as unknown as {
      handleInput: (chunk: string) => Promise<void>
      exitHandler: () => void
    }

    await manager.start()
    expect(manager.getSessions()).toHaveLength(1)
    expect(manager.isTabMode()).toBe(false)

    // Enter Tab Mode via onEnterTabMode (triggered by second Ctrl+Space in ShellSession)
    manager.enterTabMode()
    expect(manager.isTabMode()).toBe(true)

    // Key-release event does not exit Tab Mode
    await rawManager.handleInput('\x1b[32;5:3u')
    expect(manager.isTabMode()).toBe(true)

    // Press 't' -> creates tab 2 and exits Tab Mode
    inputSpy.mockClear()
    await rawManager.handleInput('t')
    expect(manager.getSessions()).toHaveLength(2)
    expect(manager.getActiveIndex()).toBe(1)
    expect(manager.isTabMode()).toBe(false)
    expect(inputSpy).not.toHaveBeenCalled()

    // Enter Tab Mode again and cycle with arrows (stays in Tab Mode)
    manager.enterTabMode()
    await rawManager.handleInput('\x1b[D')
    expect(manager.getActiveIndex()).toBe(0)
    expect(manager.isTabMode()).toBe(true)

    await rawManager.handleInput('\x1b[C')
    expect(manager.getActiveIndex()).toBe(1)
    expect(manager.isTabMode()).toBe(true)

    // Escape exits Tab Mode
    await rawManager.handleInput('\x1b')
    expect(manager.isTabMode()).toBe(false)

    // Jump directly to tab 1 with '1' (exits Tab Mode)
    manager.enterTabMode()
    await rawManager.handleInput('1')
    expect(manager.getActiveIndex()).toBe(0)
    expect(manager.isTabMode()).toBe(false)

    // Close active tab with 'w' (exits Tab Mode)
    manager.enterTabMode()
    await rawManager.handleInput('w')
    expect(manager.getSessions()).toHaveLength(1)
    expect(manager.isTabMode()).toBe(false)

    rawManager.exitHandler()
  })

  it('maintains independent Hal status and conversation logs per tab', async () => {
    const manager = new TabManager()
    const rawManager = manager as unknown as {
      exitHandler: () => void
    }

    await manager.start()
    const tab1 = manager.getSessions()[0]
    const tab1Raw = tab1 as unknown as {
      spinner: {
        running: (cmd: string, force?: boolean) => void
        error: (msg?: string) => void
      }
      startPromptMode: (persistent?: boolean) => void
      cancelPromptMode: () => void
      isForegroundProcessRunning: () => boolean
    }

    // Tab 1 is running a command (orange), user opens prompt + enters Tab Mode + switches to new Tab 2
    vi.spyOn(tab1Raw, 'isForegroundProcessRunning').mockReturnValue(true)
    tab1Raw.spinner.running('sleep 30', true)
    tab1Raw.startPromptMode(true)
    tab1Raw.cancelPromptMode()
    manager.enterTabMode()

    // While in Tab Mode, Tab 1's own status dot stays orange
    expect(manager.getTabBarItems()[0].color).toBe('orange')

    await manager.createTab()
    const tab2 = manager.getSessions()[1]

    // Tab 1 stays orange while Tab 2 is green
    const itemsWhileRunning = manager.getTabBarItems()
    expect(itemsWhileRunning[0].color).toBe('orange')
    expect(itemsWhileRunning[1].color).toBe('green')

    // Tab 1 fails -> red while Tab 2 stays green
    vi.spyOn(tab1Raw, 'isForegroundProcessRunning').mockReturnValue(false)
    tab1Raw.spinner.error('Command failed')
    const itemsAfterError = manager.getTabBarItems()
    expect(itemsAfterError[0].color).toBe('red')
    expect(itemsAfterError[1].color).toBe('green')

    // Per-tab conversation loggers use separate directories
    expect(tab1.getConversationLogger().getDirectory()).not.toBe(tab2.getConversationLogger().getDirectory())
    tab1.getConversationLogger().logPrompt('tab 1 prompt')
    tab2.getConversationLogger().logPrompt('tab 2 prompt')
    expect(tab1.getConversationLogger().getAllEntries(10).map(e => e.text)).toEqual(['tab 1 prompt'])
    expect(tab2.getConversationLogger().getAllEntries(10).map(e => e.text)).toEqual(['tab 2 prompt'])

    rawManager.exitHandler()
  })
})
