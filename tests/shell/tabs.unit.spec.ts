import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach
} from 'vitest'
import { EventEmitter } from 'events'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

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

import { TabManager, getTabKeyboardInitSequence } from '../../src/shell/tabs'
import { getTabsConfig } from '../../src/config'
import { loadSession } from '../../src/sessions'
import { ShellSession, parseTabCommand } from '../../src/shell'
import {
  executeDirectTabIntent,
  getTabTools,
  matchDirectTabIntent
} from '../../src/tools/tabs'
import { selectToolsForInput } from '../../src/tools/router'
import { ToolContext } from '../../src/tools/index'

describe('TabManager unit tests', () => {
  const origColorFgBg = process.env.COLORFGBG
  const origHalConfig = process.env.HAL_CONFIG
  let tmpHalDir: string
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
    tmpHalDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-tabs-unit-cfg-'))
    fs.writeFileSync(path.join(tmpHalDir, 'config.yaml'), '')
    process.env.HAL_CONFIG = tmpHalDir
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
    if (origHalConfig === undefined) {
      delete process.env.HAL_CONFIG
    } else {
      process.env.HAL_CONFIG = origHalConfig
    }
    fs.rmSync(tmpHalDir, { recursive: true, force: true })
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

  it('enables enhanced keyboard reporting when tab modifiers are active and disables when none', () => {
    const enabledSeq = getTabKeyboardInitSequence(getTabsConfig())
    const disabledSeq = getTabKeyboardInitSequence(getTabsConfig({ modifier: 'none' }))

    expect(enabledSeq).toContain('\x1b[?2031h')
    expect(enabledSeq).toContain('\x1b[>4;2m\x1b[>1u')
    expect(disabledSeq).toContain('\x1b[>4;0m')
    expect(disabledSeq).not.toContain('\x1b[>1u')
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
    expect(themeSpy).toHaveBeenCalledWith('dark', undefined)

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

    // Default modifier is Ctrl: Ctrl+1/Ctrl+2 switch tabs via Kitty or modifyOtherKeys, Ctrl+n/Ctrl+p cycle
    await rawManager.handleInput('\x1b[49;5u')
    expect(manager.getActiveIndex()).toBe(0)
    await rawManager.handleInput('\x1b[27;5;50~')
    expect(manager.getActiveIndex()).toBe(1)
    await rawManager.handleInput('\x1b[49;5u')
    expect(manager.getActiveIndex()).toBe(0)
    await rawManager.handleInput('\x0e')
    expect(manager.getActiveIndex()).toBe(1)
    await rawManager.handleInput('\x0e')
    expect(manager.getActiveIndex()).toBe(2)
    await rawManager.handleInput('\x10')
    expect(manager.getActiveIndex()).toBe(1)

    // Alt and Command sequences pass through when default modifier is Ctrl
    inputSpy.mockClear()
    await rawManager.handleInput('\x1b1')
    expect(manager.getActiveIndex()).toBe(1)
    expect(inputSpy).toHaveBeenCalledWith('\x1b1')
    await rawManager.handleInput('\x1b[112;9u')
    expect(manager.getActiveIndex()).toBe(1)
    expect(inputSpy).toHaveBeenCalledWith('\x1b[112;9u')
    inputSpy.mockClear()

    // Focus events and OSC 11 theme updates propagate to all sessions
    await rawManager.handleInput('\x1b[O')
    expect(focusSpy).toHaveBeenCalledWith(false)
    await rawManager.handleInput('\x1b[I')
    expect(focusSpy).toHaveBeenCalledWith(true)

    themeSpy.mockClear()
    await rawManager.handleInput('\x1b]11;rgb:ffff/ffff/ffff\x07')
    expect(themeSpy).toHaveBeenCalledWith('light', '#f2f2f2')
    expect(inputSpy).not.toHaveBeenCalled()

    themeSpy.mockClear()
    await rawManager.handleInput('\x1b[?997;1n')
    expect(themeSpy).toHaveBeenCalledWith('dark', undefined)
    await rawManager.handleInput('\x1b[?997;2n')
    expect(themeSpy).toHaveBeenCalledWith('light', undefined)
    await rawManager.handleInput('\x1b]11;rgba:0000/0000/0000/ffff\x07')
    expect(themeSpy).toHaveBeenCalledWith('dark', undefined)
    expect(inputSpy).not.toHaveBeenCalled()

    // OSC 11 with trailing input forwards remainder to active session
    await rawManager.handleInput('\x1b]11;rgb:0000/0000/0000\x07abc')
    expect(themeSpy).toHaveBeenCalledWith('dark', undefined)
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

    const [firstSession, secondSession] = manager.getSessions()
    expect(runSlash('/tab move right')).toBe(true)
    expect(manager.getActiveIndex()).toBe(1)
    expect(manager.getSessions()).toEqual([secondSession, firstSession])

    expect(runSlash('/tab move 1')).toBe(true)
    expect(manager.getActiveIndex()).toBe(0)
    expect(manager.getSessions()).toEqual([firstSession, secondSession])

    expect(runSlash('/tab move right 2')).toBe(true)
    expect(manager.getActiveIndex()).toBe(1)
    expect(manager.getSessions()).toEqual([secondSession, firstSession])

    expect(runSlash('/tab move left 1')).toBe(true)
    expect(manager.getActiveIndex()).toBe(0)
    expect(manager.getSessions()).toEqual([firstSession, secondSession])

    // Moving an inactive tab updates activeIndex so the same session stays active
    expect(manager.moveTab(1, 0)).toBe(true)
    expect(manager.getActiveIndex()).toBe(1)
    expect(manager.getActiveSession()).toBe(firstSession)
    expect(manager.moveTab(-1, 0)).toBe(false)
    expect(manager.getTabController().moveTab({ position: 0 })).toBeNull()
    expect(manager.getTabController().moveTab({})).toBeNull()
    expect(manager.moveTab(1, 0)).toBe(true)
    expect(manager.getActiveIndex()).toBe(0)

    expect(runSlash('/tab close')).toBe(true)
    expect(manager.getSessions()).toHaveLength(1)
    expect(manager.getActiveIndex()).toBe(0)

    // Invalid /tab subcommand is handled (shows usage) without throwing
    expect(runSlash('/tab unknown')).toBe(true)

    rawManager.exitHandler()
  })

  it('quits all sessions and exits process via /exit slash command', async () => {
    const manager = new TabManager()
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)

    try {
      await manager.start()
      await manager.createTab('/tmp')
      await manager.createTab('/tmp')
      expect(manager.getSessions()).toHaveLength(3)

      terminateSpy.mockClear()
      const active = manager.getActiveSession() as unknown as { handleSlashCommand: (query: string) => boolean }
      expect(active.handleSlashCommand('/exit')).toBe(true)

      expect(terminateSpy).toHaveBeenCalledTimes(3)
      expect(manager.getSessions()).toHaveLength(0)
      expect(manager.getActiveIndex()).toBe(-1)

      vi.advanceTimersByTime(20)
      expect(exitSpy).toHaveBeenCalledWith(0)
    } finally {
      exitSpy.mockRestore()
    }
  })

  it('maintains independent Hal status and conversation logs per tab', async () => {
    const tmpConversationsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-tabs-conv-'))
    const manager = new TabManager({ conversationsDir: tmpConversationsDir })
    const rawManager = manager as unknown as {
      exitHandler: () => void
    }

    try {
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

      // Tab 1 is running a command (orange), user opens/cancels prompt and switches to new Tab 2
      vi.spyOn(tab1Raw, 'isForegroundProcessRunning').mockReturnValue(true)
      tab1Raw.spinner.running('sleep 30', true)
      tab1Raw.startPromptMode(true)
      tab1Raw.cancelPromptMode()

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
    } finally {
      fs.rmSync(tmpConversationsDir, { recursive: true, force: true })
    }
  })

  it('exposes LLM tab tools for listing, opening, switching, and closing tabs', async () => {
    const manager = new TabManager()
    const rawManager = manager as unknown as {
      exitHandler: () => void
    }

    await manager.start()
    const tools = getTabTools({ tabController: manager.getTabController() } as unknown as ToolContext)
    const expectedTabTools = ['list_tabs', 'open_tab', 'switch_tab', 'move_tab', 'rename_tab', 'close_tabs', 'split_tabs', 'switch_split_pane', 'unsplit_tabs']
    expect(tools.map(t => t.name)).toEqual(expectedTabTools)

    // Router selects tab tools only when input mentions tab/tabs
    expect(selectToolsForInput(tools, { input: 'add another tab and switch to it' }).map(t => t.name)).toEqual(expectedTabTools)
    expect(selectToolsForInput(tools, { input: 'move this tab to position 1' }).map(t => t.name)).toEqual(expectedTabTools)
    expect(selectToolsForInput(tools, { input: 'list files in this directory' })).toEqual([])

    const listTool = tools.find(t => t.name === 'list_tabs')!
    const openTool = tools.find(t => t.name === 'open_tab')!
    const switchTool = tools.find(t => t.name === 'switch_tab')!
    const moveTool = tools.find(t => t.name === 'move_tab')!
    const closeTool = tools.find(t => t.name === 'close_tabs')!

    // Open a new tab and switch to it
    const openRes = await openTool.invoke({ count: 1, switchTo: true })
    expect(openRes).toContain('Opened tab 2')
    expect(openRes).toContain('switched to it')
    expect(manager.getSessions()).toHaveLength(2)
    expect(manager.getActiveIndex()).toBe(1)

    // Open a background tab without switching
    const bgRes = await openTool.invoke({ count: 1, switchTo: false })
    expect(bgRes).toContain('Opened tab 3')
    expect(bgRes).toContain('in the background')
    expect(manager.getSessions()).toHaveLength(3)
    expect(manager.getActiveIndex()).toBe(1)

    // List tabs
    const listRes = await listTool.invoke({})
    expect(listRes).toContain('1:')
    expect(listRes).toContain('2:')
    expect(listRes).toContain('(active)')
    expect(listRes).toContain('3:')

    // Switch by index and direction
    const switchRes = await switchTool.invoke({ index: 1 })
    expect(switchRes).toContain('Switched to tab 1')
    expect(manager.getActiveIndex()).toBe(0)

    await switchTool.invoke({ direction: 'next' })
    expect(manager.getActiveIndex()).toBe(1)

    // Move active tab to position 1 and back right via move_tab tool
    const beforeMoveSessions = manager.getSessions()
    const moveToFirstRes = await moveTool.invoke({ position: 1 })
    expect(moveToFirstRes).toContain('from position 2 to position 1')
    expect(manager.getActiveIndex()).toBe(0)
    expect(manager.getSessions()[0]).toBe(beforeMoveSessions[1])
    expect(manager.getSessions()[1]).toBe(beforeMoveSessions[0])

    const alreadyFirstRes = await moveTool.invoke({ position: 1 })
    expect(alreadyFirstRes).toContain('already at position 1')

    const moveRightRes = await moveTool.invoke({ direction: 'right', steps: 1 })
    expect(moveRightRes).toContain('from position 1 to position 2')
    expect(manager.getActiveIndex()).toBe(1)
    expect(manager.getSessions()[1]).toBe(beforeMoveSessions[1])

    const invalidMoveRes = await moveTool.invoke({ index: 9, position: 1 })
    expect(invalidMoveRes).toContain('Could not move tab')

    // Close all other tabs except the active one
    const closeOthersRes = await closeTool.invoke({ mode: 'others' })
    expect(closeOthersRes).toContain('Closed tab 1')
    expect(closeOthersRes).toContain('tab 3')
    expect(manager.getSessions()).toHaveLength(1)
    expect(manager.getActiveIndex()).toBe(0)

    // Open one more tab then close it by index
    await openTool.invoke({ count: 1, switchTo: true })
    expect(manager.getSessions()).toHaveLength(2)
    const closeCurrentRes = await closeTool.invoke({ mode: 'current' })
    expect(closeCurrentRes).toContain('Closed tab 2')
    expect(manager.getSessions()).toHaveLength(1)

    // Direct tab intents execute immediately without LLM confirmation
    expect(matchDirectTabIntent('add another tab')).toEqual({ type: 'open', count: 1, switchTo: true })
    expect(matchDirectTabIntent('add another tab and switch to it')).toEqual({ type: 'open', count: 1, switchTo: true })
    expect(matchDirectTabIntent('open 2 tabs in the background')).toEqual({ type: 'open', count: 2, switchTo: false })
    expect(matchDirectTabIntent('swith to tab 2')).toEqual({ type: 'switch_index', index: 2 })
    expect(matchDirectTabIntent('move to tab 2')).toEqual({ type: 'switch_index', index: 2 })
    expect(matchDirectTabIntent('move this tab to position 1')).toEqual({ type: 'move_position', position: 1 })
    expect(matchDirectTabIntent('move tab 3 to position 1')).toEqual({ type: 'move_position', position: 1, index: 3 })
    expect(matchDirectTabIntent('move this tab to the first position')).toEqual({ type: 'move_position', position: 1 })
    expect(matchDirectTabIntent('move this tab to the start')).toEqual({ type: 'move_position', position: 1 })
    expect(matchDirectTabIntent('move this tab to the end')).toEqual({ type: 'move_position', position: 'last' })
    expect(matchDirectTabIntent('move this tab left by 1')).toEqual({ type: 'move_direction', direction: 'left', steps: 1 })
    expect(matchDirectTabIntent('move this tab right by 2')).toEqual({ type: 'move_direction', direction: 'right', steps: 2 })
    expect(matchDirectTabIntent('move this tab rigth by 1')).toEqual({ type: 'move_direction', direction: 'right', steps: 1 })
    expect(matchDirectTabIntent('move this tab 2 positions left')).toEqual({ type: 'move_direction', direction: 'left', steps: 2 })
    expect(matchDirectTabIntent('move tab 2 left by 1')).toEqual({ type: 'move_direction', direction: 'left', steps: 1, index: 2 })
    expect(matchDirectTabIntent('remove all tabs but this one')).toEqual({ type: 'close_others' })
    expect(matchDirectTabIntent('close this tab')).toEqual({ type: 'close_current' })
    expect(matchDirectTabIntent("rename the current prompt to 'blah blah'")).toEqual({ type: 'rename', name: 'blah blah' })
    expect(matchDirectTabIntent('rename the 3rd prompt to "something else"')).toEqual({ type: 'rename', index: 3, name: 'something else' })
    expect(matchDirectTabIntent('renmae the 3rd tab to "hal cli"')).toEqual({ type: 'rename', index: 3, name: 'hal cli' })
    expect(matchDirectTabIntent('rename tab 2 to logs')).toEqual({ type: 'rename', index: 2, name: 'logs' })
    expect(matchDirectTabIntent('rename this tab to deploy')).toEqual({ type: 'rename', name: 'deploy' })
    expect(matchDirectTabIntent('reset tab name')).toEqual({ type: 'rename', name: '' })
    expect(matchDirectTabIntent('reset the 2nd tab name')).toEqual({ type: 'rename', index: 2, name: '' })
    expect(matchDirectTabIntent('open a tab and run npm test')).toBeNull()

    const directAdd = await executeDirectTabIntent('add another tab', manager.getTabController())
    expect(directAdd).toContain('Opened tab 2')
    expect(manager.getSessions()).toHaveLength(2)
    expect(manager.getActiveIndex()).toBe(1)

    const directSwitch = await executeDirectTabIntent('swith to tab 1', manager.getTabController())
    expect(directSwitch).toContain('Switched to tab 1')
    expect(manager.getActiveIndex()).toBe(0)

    const directRenameCurrent = await executeDirectTabIntent("rename the current prompt to 'blah blah'", manager.getTabController())
    expect(directRenameCurrent).toContain('Renamed tab 1')
    expect(directRenameCurrent).toContain("'blah blah'")
    expect(manager.getTabBarItems()[0].label).toBe('blah blah')

    const directRenameSecond = await executeDirectTabIntent('rename the 2nd prompt to "something else"', manager.getTabController())
    expect(directRenameSecond).toContain('Renamed tab 2')
    expect(directRenameSecond).toContain("'something else'")
    expect(manager.getTabBarItems()[1].label).toBe('something else')

    const directRenameMissing = await executeDirectTabIntent('rename the 9th tab to nope', manager.getTabController())
    expect(directRenameMissing).toContain('Could not rename tab')

    const directReset = await executeDirectTabIntent('reset tab name', manager.getTabController())
    expect(directReset).toContain('Reset tab 1 name')
    expect(manager.getTabBarItems()[0].label).not.toBe('blah blah')

    const renameTool = getTabTools({ tabController: manager.getTabController() } as unknown as ToolContext).find(t => t.name === 'rename_tab')
    expect(renameTool).toBeDefined()
    const toolRenameRes = await renameTool!.invoke({ index: 2, name: 'api-server' })
    expect(toolRenameRes).toContain("to 'api-server'")
    expect(manager.getTabBarItems()[1].label).toBe('api-server')

    const sessionsBeforeDirectMove = manager.getSessions()
    const directMoveRight = await executeDirectTabIntent('move this tab right by 1', manager.getTabController())
    expect(directMoveRight).toContain('from position 1 to position 2')
    expect(manager.getActiveIndex()).toBe(1)
    expect(manager.getSessions()[1]).toBe(sessionsBeforeDirectMove[0])

    const directMovePos1 = await executeDirectTabIntent('move this tab to position 1', manager.getTabController())
    expect(directMovePos1).toContain('from position 2 to position 1')
    expect(manager.getActiveIndex()).toBe(0)
    expect(manager.getSessions()[0]).toBe(sessionsBeforeDirectMove[0])

    const directMoveEnd = await executeDirectTabIntent('move this tab to the end', manager.getTabController())
    expect(directMoveEnd).toContain('from position 1 to position 2')
    expect(manager.getActiveIndex()).toBe(1)
    await executeDirectTabIntent('move this tab left by 1', manager.getTabController())
    expect(manager.getActiveIndex()).toBe(0)

    const directCloseOthers = await executeDirectTabIntent('remove all tabs but this one', manager.getTabController())
    expect(directCloseOthers).toContain('Closed tab 2')
    expect(manager.getSessions()).toHaveLength(1)

    rawManager.exitHandler()
  })

  it('preserves chat dialog open/closed state and scroll position when switching tabs', async () => {
    const tmpConversationsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-tabs-chat-state-'))
    const manager = new TabManager({ conversationsDir: tmpConversationsDir })
    const rawManager = manager as unknown as {
      exitHandler: () => void
    }

    try {
      await manager.start()
      const tab1 = manager.getSessions()[0]
      const tab1Raw = tab1 as unknown as {
        isPromptMode: boolean
        startPromptMode: (persistent?: boolean) => void
        handleSlashCommand: (query: string) => boolean
        spinner: {
          isChatMode: () => boolean
          addChatPrompt: (q: string) => void
          addChatResponse: (r: string) => void
          chatScrollOffset: number
        }
      }

      // Open chat dialog on tab 1 with enough history to scroll up
      tab1Raw.startPromptMode(true)
      for (let i = 0; i < 12; i++) {
        tab1Raw.spinner.addChatPrompt(`question ${i}`)
        tab1Raw.spinner.addChatResponse(`answer ${i}`)
      }
      tab1Raw.spinner.chatScrollOffset = 3

      expect(tab1Raw.isPromptMode).toBe(true)
      expect(tab1Raw.spinner.isChatMode()).toBe(true)

      // Opening a new tab via controller keeps tab 1's chat open while tab 2 starts closed
      await manager.getTabController().openTab({ count: 1, switchTo: true })
      const tab2 = manager.getSessions()[1]
      const tab2Raw = tab2 as unknown as {
        isPromptMode: boolean
        spinner: {
          isChatMode: () => boolean
        }
      }

      expect(manager.getActiveIndex()).toBe(1)
      expect(tab2Raw.isPromptMode).toBe(false)
      expect(tab2Raw.spinner.isChatMode()).toBe(false)
      expect(tab1Raw.isPromptMode).toBe(true)
      expect(tab1Raw.spinner.isChatMode()).toBe(true)
      expect(tab1Raw.spinner.chatScrollOffset).toBe(3)

      // Switching back to tab 1 via controller preserves its open dialog and scroll offset
      manager.getTabController().switchTab({ index: 1 })
      expect(manager.getActiveIndex()).toBe(0)
      expect(tab1Raw.isPromptMode).toBe(true)
      expect(tab1Raw.spinner.isChatMode()).toBe(true)
      expect(tab1Raw.spinner.chatScrollOffset).toBe(3)

      // Switching away via /tab 2 keeps tab 1's chat dialog open and tab 2 closed
      expect(tab1Raw.handleSlashCommand('/tab 2')).toBe(true)
      await Promise.resolve()
      expect(manager.getActiveIndex()).toBe(1)
      expect(tab1Raw.isPromptMode).toBe(true)
      expect(tab1Raw.spinner.isChatMode()).toBe(true)
      expect(tab2Raw.isPromptMode).toBe(false)
      expect(tab2Raw.spinner.isChatMode()).toBe(false)

      rawManager.exitHandler()
    } finally {
      fs.rmSync(tmpConversationsDir, { recursive: true, force: true })
    }
  })

  it('respects custom tabs modifier configured via options or config.yaml', async () => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-tabs-mod-'))
    const prevHalConfig = process.env.HAL_CONFIG
    try {
      fs.writeFileSync(path.join(tmpConfigDir, 'config.yaml'), 'tabs:\n  modifier:\n    - alt\n    - cmd\n')
      process.env.HAL_CONFIG = tmpConfigDir

      const manager = new TabManager()
      const rawManager = manager as unknown as {
        handleInput: (chunk: string) => Promise<void>
        exitHandler: () => void
      }

      await manager.start()
      await manager.createTab('/tmp')
      expect(manager.getSessions()).toHaveLength(2)
      expect(manager.getActiveIndex()).toBe(1)

      // Ctrl+p passes through when modifier is configured to alt/cmd
      inputSpy.mockClear()
      await rawManager.handleInput('\x10')
      expect(manager.getActiveIndex()).toBe(1)
      expect(inputSpy).toHaveBeenCalledWith('\x10')

      // Alt+1 switches to tab 0 and Command+n switches to tab 1
      await rawManager.handleInput('\x1b1')
      expect(manager.getActiveIndex()).toBe(0)
      await rawManager.handleInput('\x1b[110;9u')
      expect(manager.getActiveIndex()).toBe(1)

      rawManager.exitHandler()
    } finally {
      if (prevHalConfig === undefined) {
        delete process.env.HAL_CONFIG
      } else {
        process.env.HAL_CONFIG = prevHalConfig
      }
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
    }
  })

  it('switches tabs when clicking on a top tab header without leaking mouse events to the PTY', async () => {
    const origColumns = process.stdout.columns
    const origRows = process.stdout.rows
    const manager = new TabManager({ statusBarPosition: 'top' })
    const rawManager = manager as unknown as {
      handleInput: (chunk: string) => Promise<void>
      exitHandler: () => void
    }
    let activeSpinner: {
      idle: (force?: boolean) => void
      getTabBarHitTargets: () => Array<{ index: number, startCol: number, endCol: number, startRow: number, endRow: number }>
    }
    let targets: Array<{ index: number, startCol: number, endCol: number, startRow: number, endRow: number }>

    Object.defineProperty(process.stdout, 'columns', { value: 120, configurable: true })
    Object.defineProperty(process.stdout, 'rows', { value: 30, configurable: true })

    try {
      await manager.start()
      await manager.createTab('/tmp')
      expect(manager.getSessions()).toHaveLength(2)
      expect(manager.getActiveIndex()).toBe(1)

      activeSpinner = (manager.getActiveSession() as unknown as { spinner: typeof activeSpinner }).spinner
      activeSpinner.idle(true)
      targets = activeSpinner.getTabBarHitTargets()
      expect(targets).toHaveLength(3)

      // Left-click press + drag + release on tab 1 (index 0) switches to tab 0 and is consumed
      inputSpy.mockClear()
      await rawManager.handleInput(`\x1b[<0;${targets[0].startCol};${targets[0].startRow}M`)
      expect(manager.getActiveIndex()).toBe(0)
      await rawManager.handleInput(`\x1b[<32;${targets[0].startCol + 1};${targets[0].startRow}M`)
      await rawManager.handleInput(`\x1b[<0;${targets[0].startCol + 1};${targets[0].startRow}m`)
      expect(inputSpy).not.toHaveBeenCalled()

      // Click on tab 2 (index 1) switches back to tab 1
      activeSpinner = (manager.getActiveSession() as unknown as { spinner: typeof activeSpinner }).spinner
      activeSpinner.idle(true)
      targets = activeSpinner.getTabBarHitTargets()
      await rawManager.handleInput(`\x1b[<0;${targets[1].startCol};2M\x1b[<0;${targets[1].startCol};2m`)
      expect(manager.getActiveIndex()).toBe(1)
      expect(inputSpy).not.toHaveBeenCalled()

      // Click on the '+' add-tab button (index 2) creates a new tab and is consumed
      activeSpinner = (manager.getActiveSession() as unknown as { spinner: typeof activeSpinner }).spinner
      activeSpinner.idle(true)
      targets = activeSpinner.getTabBarHitTargets()
      expect(targets).toHaveLength(3)
      await rawManager.handleInput(`\x1b[<0;${targets[2].startCol};${targets[2].startRow}M\x1b[<0;${targets[2].startCol};${targets[2].startRow}m`)
      await vi.advanceTimersByTimeAsync(0)
      expect(manager.getSessions()).toHaveLength(3)
      expect(manager.getActiveIndex()).toBe(2)
      expect(inputSpy).not.toHaveBeenCalled()

      // Viewport click (row 10) and mouse wheel still pass through to the active session
      await rawManager.handleInput('\x1b[<0;10;10M\x1b[<0;10;10m')
      expect(inputSpy).toHaveBeenCalledWith('\x1b[<0;10;10M\x1b[<0;10;10m')

      inputSpy.mockClear()
      await rawManager.handleInput('\x1b[<64;10;2M')
      expect(inputSpy).toHaveBeenCalledWith('\x1b[<64;10;2M')

      rawManager.exitHandler()
    } finally {
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true })
    }
  })

  it('logs session and tab lifecycle and status changes to sessions/<id>/events.jsonl', async () => {
    const tmpSessionsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-session-events-'))
    const prevSessionsDir = process.env.HAL_SESSIONS_DIR
    const sessionId = 'test-events-session'
    process.env.HAL_SESSIONS_DIR = tmpSessionsDir

    try {
      const manager = new TabManager({
        persistentSession: { id: sessionId }
      })
      const rawManager = manager as unknown as {
        exitHandler: () => void
        trackTabStatusChanges: () => void
      }

      await manager.start()
      await manager.createTab('/tmp')
      manager.renameTab(1, 'logs')
      manager.moveTab(1, 0)
      manager.switchToTab(1)

      // Trigger a status change on inactive tab 0 (green -> orange)
      const tab0 = manager.getSessions()[0] as unknown as {
        isActive: boolean
        hasUnreadActivity: boolean
        lastTabStatusChangeOutput: string
        spinner: { idle: (force?: boolean) => void }
      }
      tab0.isActive = false
      tab0.spinner.idle(true)
      rawManager.trackTabStatusChanges()
      tab0.hasUnreadActivity = true
      tab0.lastTabStatusChangeOutput = 'build finished'
      rawManager.trackTabStatusChanges()

      manager.closeTabAt(0)
      rawManager.exitHandler()

      const logPath = path.join(tmpSessionsDir, sessionId, 'events.jsonl')
      expect(fs.existsSync(logPath)).toBe(true)

      const entries = fs.readFileSync(logPath, 'utf-8')
        .trim()
        .split('\n')
        .map(line => JSON.parse(line) as Record<string, unknown>)

      const eventTypes = entries.map(e => e.event)
      expect(eventTypes).toContain('session_started')
      expect(eventTypes.filter(e => e === 'tab_created')).toHaveLength(2)
      expect(eventTypes).toContain('tab_renamed')
      expect(eventTypes).toContain('tab_moved')
      expect(eventTypes).toContain('tab_switched')
      expect(eventTypes).toContain('tab_status_changed')
      expect(eventTypes).toContain('tab_closed')
      expect(eventTypes).toContain('session_ended')

      const renameEvent = entries.find(e => e.event === 'tab_renamed')
      expect(renameEvent?.newLabel).toBe('logs')

      const statusEvent = entries.find(e => e.event === 'tab_status_changed')
      expect(statusEvent?.previousColor).toBe('green')
      expect(statusEvent?.color).toBe('orange')
      expect(statusEvent?.active).toBe(false)
      expect(statusEvent?.output).toBe('build finished')
    } finally {
      if (prevSessionsDir === undefined) {
        delete process.env.HAL_SESSIONS_DIR
      } else {
        process.env.HAL_SESSIONS_DIR = prevSessionsDir
      }
      fs.rmSync(tmpSessionsDir, { recursive: true, force: true })
    }
  })

  it('tracks claimed claude session IDs across tabs and refreshes them on checkpoint', async () => {
    const claudeUuid1 = '11111111-1111-4111-8111-111111111111'
    const claudeUuid2 = '22222222-2222-4222-8222-222222222222'
    const fakeClaudeDir = path.join(os.tmpdir(), `hal-tabs-claude-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    const cwd = process.cwd()
    const encoded = cwd.replace(/[^a-zA-Z0-9-]/g, '-')
    const projDir = path.join(fakeClaudeDir, 'projects', encoded)
    fs.mkdirSync(projDir, { recursive: true })
    fs.writeFileSync(path.join(projDir, `${claudeUuid1}.jsonl`), '{}\n')
    fs.writeFileSync(path.join(projDir, `${claudeUuid2}.jsonl`), '{}\n')

    const manager = new TabManager()
    const rawManager = manager as unknown as {
      exitHandler: () => void
      getClaimedClaudeSessionIds: (excludeId: string) => Set<string>
      sessionsConfig: { checkpointIntervalSeconds: number }
      persistentSession: unknown
      startCheckpointTimer: () => void
      persistSession: (includeScreen?: boolean) => void
    }

    try {
      await manager.start()
      await manager.createTab()

      const sessions = manager.getSessions()
      const tab1 = sessions[0] as unknown as { handleShellCommandStart: (cmd: string) => void }
      const tab2 = sessions[1] as unknown as { handleShellCommandStart: (cmd: string) => void }

      tab1.handleShellCommandStart(`claude --resume ${claudeUuid1}`)
      expect(sessions[0].getClaudeSessionId()).toBe(claudeUuid1)
      expect(rawManager.getClaimedClaudeSessionIds(sessions[1].getSessionId())).toEqual(new Set([claudeUuid1]))
      expect(rawManager.getClaimedClaudeSessionIds(sessions[0].getSessionId())).toEqual(new Set())

      // Tab 2 refreshes claude session ID using TabManager's getClaimedClaudeSessionIds callback
      tab2.handleShellCommandStart('claude')
      expect(sessions[1].refreshClaudeSessionId(fakeClaudeDir)).toBe(claudeUuid2)

      // Checkpoint timer refreshes claude session IDs across all tabs
      vi.useFakeTimers()
      const refreshSpy = vi.spyOn(sessions[0], 'refreshClaudeSessionId')
      vi.spyOn(rawManager, 'persistSession').mockImplementation(() => {})
      rawManager.persistentSession = {}
      rawManager.sessionsConfig.checkpointIntervalSeconds = 1
      rawManager.startCheckpointTimer()
      vi.advanceTimersByTime(1000)
      expect(refreshSpy).toHaveBeenCalled()
      rawManager.persistentSession = undefined
      vi.useRealTimers()

      rawManager.exitHandler()
    } finally {
      vi.useRealTimers()
      fs.rmSync(fakeClaudeDir, { recursive: true, force: true })
    }
  })

  it('persists and restores custom tab names across session reloads', async () => {
    const tmpSessionsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-tab-rename-restore-'))
    const prevSessionsDir = process.env.HAL_SESSIONS_DIR
    const sessionId = 'rename-restore-session'
    process.env.HAL_SESSIONS_DIR = tmpSessionsDir

    try {
      const manager = new TabManager({ persistentSession: { id: sessionId } })
      const rawManager = manager as unknown as {
        exitHandler: () => void
        getTabLabel: (session: ShellSession) => string
      }

      await manager.start()
      await manager.createTab()
      expect(manager.renameTab(0, 'backend')).toBe(true)
      expect(manager.renameTab(1, 'frontend')).toBe(true)

      const saved = loadSession(sessionId)
      expect(saved).not.toBeNull()
      expect(saved!.tabs[0].name).toBe('backend')
      expect(saved!.tabs[1].name).toBe('frontend')

      rawManager.exitHandler()

      const restoredManager = new TabManager({
        persistentSession: { id: sessionId, saved: saved! }
      })
      const rawRestored = restoredManager as unknown as {
        exitHandler: () => void
        getTabLabel: (session: ShellSession) => string
      }

      await restoredManager.start()
      const restoredSessions = restoredManager.getSessions()
      expect(restoredSessions).toHaveLength(2)
      expect(rawRestored.getTabLabel(restoredSessions[0])).toBe('backend')
      expect(rawRestored.getTabLabel(restoredSessions[1])).toBe('frontend')

      rawRestored.exitHandler()
    } finally {
      if (prevSessionsDir === undefined) {
        delete process.env.HAL_SESSIONS_DIR
      } else {
        process.env.HAL_SESSIONS_DIR = prevSessionsDir
      }
      fs.rmSync(tmpSessionsDir, { recursive: true, force: true })
    }
  })

  it('persists and restores splitState across session reloads', async () => {
    const tmpSessionsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-tab-split-persist-'))
    const prevSessionsDir = process.env.HAL_SESSIONS_DIR
    process.env.HAL_SESSIONS_DIR = tmpSessionsDir
    try {
      const sessionId = 'split-persist-test'
      const manager = new TabManager({
        persistentSession: { id: sessionId }
      })
      const rawManager = manager as unknown as {
        exitHandler: () => void
      }

      await manager.start()
      await manager.createTab(process.cwd())
      await manager.createTab(process.cwd())
      const splitRes = manager.splitTabs(0, 2, 'vertical')
      expect(splitRes.ok).toBe(true)

      const saved = loadSession(sessionId)
      expect(saved?.splitState).toEqual({
        direction: 'vertical',
        firstIndex: 0,
        secondIndex: 2
      })

      rawManager.exitHandler()

      const restoredManager = new TabManager({
        persistentSession: { id: sessionId, saved: saved! }
      })
      const rawRestored = restoredManager as unknown as {
        exitHandler: () => void
      }
      await restoredManager.start()

      const restoredSessions = restoredManager.getSessions()
      expect(restoredSessions).toHaveLength(3)
      expect(restoredSessions[0].getViewportBounds()).not.toBeNull()
      expect(restoredSessions[1].getViewportBounds()).toBeNull()
      expect(restoredSessions[2].getViewportBounds()).not.toBeNull()
      expect(restoredSessions[2].getViewportBounds()!.rowOffset).toBeGreaterThan(
        restoredSessions[0].getViewportBounds()!.rowOffset
      )

      restoredManager.unsplitTabs()
      expect(loadSession(sessionId)?.splitState).toBeUndefined()

      // Also verify restoring when activeTabIndex is outside the split keeps splitState parked
      const parkedSave = {
        ...saved!,
        activeTabIndex: 1
      }
      const parkedManager = new TabManager({
        persistentSession: { id: sessionId, saved: parkedSave }
      })
      const rawParked = parkedManager as unknown as {
        exitHandler: () => void
      }
      await parkedManager.start()
      expect(parkedManager.getActiveIndex()).toBe(1)
      expect(parkedManager.getSessions()[0].getViewportBounds()).toBeNull()
      expect(parkedManager.getSessions()[1].getViewportBounds()).toBeNull()
      expect(parkedManager.getSessions()[2].getViewportBounds()).toBeNull()
      // Unsplitting while parked clears splitState without changing active tab
      parkedManager.unsplitTabs()
      expect(parkedManager.getActiveIndex()).toBe(1)
      expect(loadSession(sessionId)?.splitState).toBeUndefined()
      rawParked.exitHandler()

      rawRestored.exitHandler()
    } finally {
      if (prevSessionsDir === undefined) {
        delete process.env.HAL_SESSIONS_DIR
      } else {
        process.env.HAL_SESSIONS_DIR = prevSessionsDir
      }
      fs.rmSync(tmpSessionsDir, { recursive: true, force: true })
    }
  })

  it('parses /tab split, vsplit, split switch, and unsplit commands and manages split panes', async () => {
    expect(parseTabCommand('/tab split 1 2')).toEqual({
      type: 'split',
      direction: 'horizontal',
      firstIndex: 0,
      secondIndex: 1
    })
    expect(parseTabCommand('/tab vsplit 2 1')).toEqual({
      type: 'split',
      direction: 'vertical',
      firstIndex: 1,
      secondIndex: 0
    })
    expect(parseTabCommand('/tab split')).toEqual({ type: 'split', direction: 'horizontal' })
    expect(parseTabCommand('/tab vsplit')).toEqual({ type: 'split', direction: 'vertical' })
    expect(parseTabCommand('/tab split switch')).toEqual({ type: 'split_switch' })
    expect(parseTabCommand('/tab unsplit')).toEqual({ type: 'unsplit' })

    const manager = new TabManager()
    const rawManager = manager as unknown as {
      exitHandler: () => void
      handleInput: (chunk: string) => Promise<void>
      executeTabAction: (action: NonNullable<ReturnType<typeof parseTabCommand>>) => Promise<void>
      closeTabAt: (idx: number) => void
    }
    const origIsTTY = process.stdout.isTTY
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true })
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    try {
      await manager.start()
      expect(manager.splitTabs(0, 1).ok).toBe(false)

      await manager.createTab()
      await manager.createTab()
      expect(manager.getSessions()).toHaveLength(3)
      expect(manager.splitTabs(0, 0).ok).toBe(false)

      // Horizontal split orders lower index on the left and higher index on the right
      const hSplit = manager.splitTabs(1, 0, 'horizontal')
      expect(hSplit.ok).toBe(true)
      expect(hSplit.result?.firstTab.index).toBe(1)
      expect(hSplit.result?.secondTab.index).toBe(2)

      const leftBounds = manager.getSessions()[0].getViewportBounds()
      const rightBounds = manager.getSessions()[1].getViewportBounds()
      expect(leftBounds).not.toBeNull()
      expect(rightBounds).not.toBeNull()
      expect(leftBounds!.colOffset).toBe(0)
      expect(leftBounds!.rowOffset).toBe(0)
      expect(rightBounds!.rowOffset).toBe(0)
      expect(rightBounds!.colOffset).toBeGreaterThan(leftBounds!.cols)

      // Both split tabs render as active in the tab bar, with focused=true on active and focused=false on the other
      const barItems = manager.getTabBarItems()
      expect(barItems[0].active).toBe(true)
      expect(barItems[1].active).toBe(true)
      expect(barItems[2].active).toBe(false)
      expect([barItems[0].focused, barItems[1].focused]).toContain(true)
      expect([barItems[0].focused, barItems[1].focused]).toContain(false)

      // Switching split focus toggles between tab 1 and tab 2 (via switchSplitPane & switchToTab)
      const initialActive = manager.getActiveIndex()
      const switched = manager.switchSplitPane()
      expect(switched).not.toBeNull()
      expect(manager.getActiveIndex()).toBe(initialActive === 0 ? 1 : 0)
      manager.switchToTab(initialActive)
      expect(manager.getActiveIndex()).toBe(initialActive)

      // Vertical split stacks top and bottom and handles terminal resize
      const vSplit = manager.splitTabs(0, 1, 'vertical')
      expect(vSplit.ok).toBe(true)
      const topBounds = manager.getSessions()[0].getViewportBounds()
      const bottomBounds = manager.getSessions()[1].getViewportBounds()
      expect(bottomBounds!.rowOffset).toBeGreaterThan(topBounds!.rowOffset + topBounds!.rows)
      process.stdout.emit('resize')

      // Clicking the unfocused pane switches focus to it
      const targetBounds = manager.getActiveIndex() === 0 ? bottomBounds! : topBounds!
      await rawManager.handleInput(`\x1b[<0;${targetBounds.colOffset + 2};${targetBounds.rowOffset + 1}M\x1b[<0;${targetBounds.colOffset + 2};${targetBounds.rowOffset + 1}m`)
      expect(manager.getActiveIndex()).toBe(targetBounds === bottomBounds ? 1 : 0)

      // Execute slash actions for split, split_switch, unsplit and moveTab auto-unsplit
      await rawManager.executeTabAction({ type: 'split_switch' })
      await rawManager.executeTabAction({ type: 'unsplit' })
      await rawManager.executeTabAction({ type: 'split', direction: 'horizontal', firstIndex: 0, secondIndex: 1 })
      manager.moveTab(0, 1)
      expect(manager.getSessions()[0].getViewportBounds()).toBeNull()

      // Cycling via nextTab/prevTab or switching to a 3rd tab leaves the split intact;
      // returning to either split tab restores the split view
      manager.splitTabs(0, 1, 'horizontal')
      manager.switchToTab(0)
      expect(manager.getActiveIndex()).toBe(0)
      manager.nextTab()
      expect(manager.getActiveIndex()).toBe(1)
      expect(manager.getSessions()[0].getViewportBounds()).not.toBeNull()
      expect(manager.getSessions()[1].getViewportBounds()).not.toBeNull()

      // Moving to tab 3 shows tab 3 full-screen without clearing splitState
      manager.nextTab()
      expect(manager.getActiveIndex()).toBe(2)
      expect(manager.getSessions()[0].getViewportBounds()).toBeNull()
      expect(manager.getSessions()[1].getViewportBounds()).toBeNull()
      expect(manager.getSessions()[2].getViewportBounds()).toBeNull()
      expect(manager.getTabBarItems().map(i => i.active)).toEqual([false, false, true, false])

      // Returning to tab 1 restores the split view automatically
      manager.nextTab()
      expect(manager.getActiveIndex()).toBe(0)
      expect(manager.getSessions()[0].getViewportBounds()).not.toBeNull()
      expect(manager.getSessions()[1].getViewportBounds()).not.toBeNull()

      // Explicit unsplit clears splitState
      manager.unsplitTabs()
      expect(manager.getSessions()[0].getViewportBounds()).toBeNull()
      expect(manager.getSessions()[1].getViewportBounds()).toBeNull()

      // Closing a split tab unsplits cleanly
      manager.splitTabs(0, 1, 'horizontal')
      const rawFocused = manager.getActiveSession() as unknown as {
        onOverlayClearCallback?: () => void
      }
      const rawUnfocused = manager.getSessions()[manager.getActiveIndex() === 0 ? 1 : 0] as unknown as {
        onUnfocusedRepaintCallback?: () => void
      }
      rawUnfocused.onUnfocusedRepaintCallback?.()
      rawFocused.onOverlayClearCallback?.()
      expect(manager.getTabController().switchTab({ label: '   ' })).toBeNull()
      expect(manager.getTabController().switchTab({ label: 'does-not-exist' })).toBeNull()
      rawManager.closeTabAt(1)
      expect(manager.getSessions()[0].getViewportBounds()).toBeNull()

      rawManager.exitHandler()
    } finally {
      writeSpy.mockRestore()
      Object.defineProperty(process.stdout, 'isTTY', { value: origIsTTY, configurable: true })
    }
  })

  it('supports click-and-drag tab reordering and overlap-to-split with grabbing cursor', async () => {
    const origIsTTY = process.stdout.isTTY
    const origCols = process.stdout.columns
    const origRows = process.stdout.rows
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true })
    Object.defineProperty(process.stdout, 'columns', { value: 100, configurable: true })
    Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true })
    const written: string[] = []
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      written.push(chunk)
      return true
    }) as typeof process.stdout.write)

    try {
      const manager = new TabManager({})
      const rawManager = manager as unknown as {
        exitHandler: () => void
        handleTabBarMouseInput: (chunk: string, active: ShellSession) => { consumed: boolean, remaining: string }
      }

      await manager.start()
      await manager.createTab(process.cwd())
      await manager.createTab(process.cwd())
      manager.renameTab(0, 'alpha')
      manager.renameTab(1, 'beta')
      manager.renameTab(2, 'gamma')
      manager.switchToTab(0)
      const refreshSpinner = () => {
        const sp = (manager.getActiveSession() as unknown as { spinner: { idle: (force?: boolean) => void } }).spinner
        sp.idle(true)
      }
      refreshSpinner()

      const getTargets = () => (manager.getActiveSession()!).getTabBarHitTargets().filter(t => t.index < 3)
      const initialTargets = getTargets()
      expect(initialTargets).toHaveLength(3)
      const [t0, t1] = initialTargets

      // 1. Mouse down on tab 0 starts drag and sets grabbing cursor
      written.length = 0
      const downRes = rawManager.handleTabBarMouseInput(`\x1b[<0;${t0.startCol + 1};${t0.startRow}M`, manager.getActiveSession()!)
      expect(downRes.consumed).toBe(true)
      expect(written.join('')).toContain('\x1b]22;grabbing\x07')

      // 2. Dragging into tab 1's overlap zone shows merged tab preview (1◫2), and dragging back to tab 0 clears it
      const t1Mid = Math.floor((t1.startCol + t1.endCol) / 2)
      rawManager.handleTabBarMouseInput(`\x1b[<32;${t1Mid};${t0.startRow}M`, manager.getActiveSession()!)
      const mergedItems = manager.getTabBarItems()
      expect(mergedItems.some(i => i.mergeIndex === 1 && i.index === 2)).toBe(true)
      rawManager.handleTabBarMouseInput(`\x1b[<32;${t0.startCol + 1};${t0.startRow}M`, manager.getActiveSession()!)
      expect(manager.getTabBarItems().some(i => i.mergeIndex !== undefined)).toBe(false)
      // Drag back into tab 1's overlap zone and release -> splits tabs 0 and 1 horizontally
      rawManager.handleTabBarMouseInput(`\x1b[<32;${t1Mid};${t0.startRow}M`, manager.getActiveSession()!)

      // 3. Releasing while overlapping splits tabs 0 and 1 horizontally
      rawManager.handleTabBarMouseInput(`\x1b[<0;${t1Mid};${t0.startRow}m`, manager.getActiveSession()!)
      expect(manager.getSessions()[0].getViewportBounds()).not.toBeNull()
      expect(manager.getSessions()[1].getViewportBounds()).not.toBeNull()

      // Unsplit and test dragging past tab 1 to reorder tab 0 -> position 1, then past tab 2 -> position 2, then back left
      manager.unsplitTabs()
      manager.switchToTab(0)
      refreshSpinner()
      const afterUnsplitTargets = getTargets()
      const [u0, u1, u2] = afterUnsplitTargets
      rawManager.handleTabBarMouseInput(`\x1b[<0;${u0.startCol + 1};${u0.startRow}M`, manager.getActiveSession()!)
      // Drag past tab 1's right edge threshold -> separates and moves tab 0 ('alpha') to index 1
      rawManager.handleTabBarMouseInput(`\x1b[<32;${u1.endCol};${u0.startRow}M`, manager.getActiveSession()!)
      expect(manager.getTabBarItems().slice(0, 3).map(i => i.label)).toEqual(['beta', 'alpha', 'gamma'])
      refreshSpinner()
      // Drag past far right edge (col > last.endCol) -> moves 'alpha' to index 2
      rawManager.handleTabBarMouseInput(`\x1b[<32;${u2.endCol + 5};${u0.startRow}M`, manager.getActiveSession()!)
      expect(manager.getTabBarItems().slice(0, 3).map(i => i.label)).toEqual(['beta', 'gamma', 'alpha'])
      refreshSpinner()
      // Drag left back into tab 1's overlap zone -> shows merge preview, then past left edge (col < first.startCol) -> moves back to index 0
      const movedTargets = getTargets()
      const m1Mid = Math.floor((movedTargets[1].startCol + movedTargets[1].endCol) / 2)
      rawManager.handleTabBarMouseInput(`\x1b[<32;${m1Mid};${u0.startRow}M`, manager.getActiveSession()!)
      expect(manager.getTabBarItems().some(i => i.mergeIndex === 3 && i.index === 2)).toBe(true)
      rawManager.handleTabBarMouseInput(`\x1b[<32;${movedTargets[1].startCol};${u0.startRow}M`, manager.getActiveSession()!)
      expect(manager.getTabBarItems().slice(0, 3).map(i => i.label)).toEqual(['beta', 'alpha', 'gamma'])
      refreshSpinner()
      rawManager.handleTabBarMouseInput(`\x1b[<32;1;${u0.startRow}M`, manager.getActiveSession()!)
      expect(manager.getTabBarItems().slice(0, 3).map(i => i.label)).toEqual(['alpha', 'beta', 'gamma'])
      // Release finishes drag without splitting
      rawManager.handleTabBarMouseInput(`\x1b[<0;1;${u0.startRow}m`, manager.getActiveSession()!)
      expect(manager.getSessions()[0].getViewportBounds()).toBeNull()

      rawManager.exitHandler()
    } finally {
      writeSpy.mockRestore()
      Object.defineProperty(process.stdout, 'isTTY', { value: origIsTTY, configurable: true })
      Object.defineProperty(process.stdout, 'columns', { value: origCols, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true })
    }
  })

  it('switches statusBarPosition live across all tabs, split viewports, and config', async () => {
    const tmpCfgFile = path.join(os.tmpdir(), `hal-live-pos-${Date.now()}.yaml`)
    fs.writeFileSync(tmpCfgFile, 'status_bar_position: bottom\n')
    try {
      const liveManager = new TabManager({ configPath: tmpCfgFile, statusBarPosition: 'bottom' })
      const rawLive = liveManager as unknown as { exitHandler: () => void }
      await liveManager.start()
      await liveManager.createTab(process.cwd())
      liveManager.splitTabs(0, 1, 'horizontal')
      expect(liveManager.getActiveSession()!.getStatusBarPosition()).toBe('bottom')
      expect(liveManager.getSessions()[0].getViewportBounds()!.rowOffset).toBe(0)

      liveManager.setStatusBarPosition('top')
      expect(liveManager.getActiveSession()!.getStatusBarPosition()).toBe('top')
      expect(liveManager.getSessions()[0].getViewportBounds()!.rowOffset).toBe(3)
      expect(fs.readFileSync(tmpCfgFile, 'utf8')).toContain('top')

      liveManager.setStatusBarPosition('bottom')
      expect(liveManager.getActiveSession()!.getStatusBarPosition()).toBe('bottom')
      expect(liveManager.getSessions()[0].getViewportBounds()!.rowOffset).toBe(0)

      liveManager.unsplitTabs()
      liveManager.setStatusBarPosition('top')
      expect(liveManager.getActiveSession()!.getStatusBarPosition()).toBe('top')
      rawLive.exitHandler()
    } finally {
      fs.rmSync(tmpCfgFile, { force: true })
    }
  })
})
