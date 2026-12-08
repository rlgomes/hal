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
})
