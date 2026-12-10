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
import headless from '@xterm/headless'

const mockPtySpawn = vi.fn(() => {
  const emitter = new EventEmitter()
  return {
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
    })
  }
})

const mockSpawn = vi.fn(() => new EventEmitter())

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>()
  return {
    ...actual,
    spawn: (...args: unknown[]) => mockSpawn(...args)
  }
})

vi.mock('node-pty', () => ({
  spawn: (...args: unknown[]) => mockPtySpawn(...args),
  default: {
    spawn: (...args: unknown[]) => mockPtySpawn(...args)
  }
}))

import {
  buildReloadArgs,
  formatSessionRestoreHint,
  getLastSessionId,
  getSavedSessionsDir,
  getSessionConversationsDir,
  getSessionDir,
  isSessionActive,
  isValidSessionId,
  listSessions,
  loadSession,
  resolveStartupSession,
  saveSession
} from '../src/sessions'
import { serializeTerminalBuffer } from '../src/tools/screen'
import { ShellSession } from '../src/shell'
import { TabManager } from '../src/tabs'
import { registerSession, unregisterSession } from '../src/mcp/registry'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyRaw = any

const { Terminal } = headless

function writeTerminal(terminal: InstanceType<typeof Terminal>, data: string): Promise<void> {
  return new Promise(resolve => terminal.write(data, resolve))
}

describe('saved Hal sessions', () => {
  const origSessionsDir = process.env.HAL_SESSIONS_DIR
  const origConversationsDir = process.env.HAL_CONVERSATIONS_DIR
  let tmpDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-sessions-'))
    process.env.HAL_SESSIONS_DIR = path.join(tmpDir, 'sessions')
    delete process.env.HAL_CONVERSATIONS_DIR
  })

  afterEach(() => {
    if (origSessionsDir === undefined) delete process.env.HAL_SESSIONS_DIR
    else process.env.HAL_SESSIONS_DIR = origSessionsDir
    if (origConversationsDir === undefined) delete process.env.HAL_CONVERSATIONS_DIR
    else process.env.HAL_CONVERSATIONS_DIR = origConversationsDir
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('validates session ids and resolves session directories', () => {
    expect(getSavedSessionsDir()).toBe(path.join(tmpDir, 'sessions'))
    expect(isValidSessionId('hal-1234abcd')).toBe(true)
    expect(isValidSessionId('work.project_1')).toBe(true)
    expect(isValidSessionId('../escape')).toBe(false)
    expect(isValidSessionId('bad id')).toBe(false)
    expect(isValidSessionId('')).toBe(false)
    expect(getSessionDir('work')).toBe(path.join(tmpDir, 'sessions', 'work'))
    expect(getSessionConversationsDir('work')).toBe(path.join(tmpDir, 'sessions', 'work', 'conversations'))
    expect(() => getSessionDir('../etc')).toThrow('Invalid session id')
  })

  it('saves, loads, lists sessions and tracks the last saved session', async () => {
    expect(getLastSessionId()).toBeNull()
    expect(listSessions()).toEqual([])
    expect(loadSession('missing')).toBeNull()

    const first = saveSession({ id: 'alpha', cwd: '/tmp', promptHistory: ['one'], screen: 'alpha screen' })
    expect(first.createdAt).toBe(first.updatedAt)
    expect(getLastSessionId()).toBe('alpha')

    await new Promise(resolve => setTimeout(resolve, 5))
    saveSession({ id: 'beta', cwd: tmpDir, promptHistory: [] })
    expect(getLastSessionId()).toBe('beta')
    expect(loadSession('beta')?.screen).toBe('')

    // Saving without a screen keeps the previous screen and createdAt
    await new Promise(resolve => setTimeout(resolve, 5))
    const updated = saveSession({ id: 'alpha', cwd: '/var', promptHistory: ['one', 'two'] })
    expect(updated.createdAt).toBe(first.createdAt)
    expect(updated.updatedAt > first.updatedAt).toBe(true)
    const loaded = loadSession('alpha')
    expect(loaded).toMatchObject({ id: 'alpha', cwd: '/var', promptHistory: ['one', 'two'], screen: 'alpha screen' })
    expect(getLastSessionId()).toBe('alpha')

    // Prompt history is capped
    await new Promise(resolve => setTimeout(resolve, 5))
    const longHistory = Array.from({ length: 600 }, (_, i) => `q${i}`)
    saveSession({ id: 'gamma', cwd: '/tmp', promptHistory: longHistory })
    const gamma = loadSession('gamma')!
    expect(gamma.promptHistory).toHaveLength(500)
    expect(gamma.promptHistory[0]).toBe('q100')

    // Corrupt-free sanitation of non-array prompt history
    const metaPath = path.join(getSessionDir('gamma'), 'session.json')
    fs.writeFileSync(metaPath, JSON.stringify({ ...gamma, promptHistory: 'nope' }))
    expect(loadSession('gamma')?.promptHistory).toEqual([])

    // Listing ignores registry manifests, stray files and invalid directories
    fs.writeFileSync(path.join(getSavedSessionsDir(), 'hal-deadbeef.json'), '{}')
    fs.mkdirSync(path.join(getSavedSessionsDir(), 'empty-dir'))
    fs.mkdirSync(path.join(getSavedSessionsDir(), 'bad name'))
    const listed = listSessions().map(s => s.id)
    expect(listed).toHaveLength(3)
    expect(listed[0]).toBe('gamma')
    expect(listed).toEqual(expect.arrayContaining(['alpha', 'beta', 'gamma']))

    // A dangling or invalid last pointer yields no last session
    fs.writeFileSync(path.join(getSavedSessionsDir(), 'last'), 'vanished')
    expect(getLastSessionId()).toBeNull()
    fs.writeFileSync(path.join(getSavedSessionsDir(), 'last'), '../bad')
    expect(getLastSessionId()).toBeNull()
  })

  it('resolves startup sessions for fresh, restore, and named sessions', () => {
    const fresh = resolveStartupSession({})
    expect(fresh.ok).toBe(true)
    if (fresh.ok) {
      expect(fresh.session.id).toMatch(/^hal-[a-f0-9]{8}$/)
      expect(fresh.session.saved).toBeNull()
      expect(fresh.notice).toBeUndefined()
    }

    const noLast = resolveStartupSession({ restore: true })
    expect(noLast.ok && noLast.notice).toContain('No previous Hal session found')

    saveSession({ id: 'hal-aaaa1111', cwd: '/tmp', promptHistory: ['p1'], screen: 'saved' })
    const restored = resolveStartupSession({ restore: true })
    expect(restored.ok).toBe(true)
    if (restored.ok) {
      expect(restored.session.id).toBe('hal-aaaa1111')
      expect(restored.session.saved?.screen).toBe('saved')
      expect(restored.notice).toBeUndefined()
    }

    const named = resolveStartupSession({ session: 'hal-aaaa1111' })
    expect(named.ok && named.session.saved?.promptHistory).toEqual(['p1'])

    const newNamed = resolveStartupSession({ session: ' project-x ' })
    expect(newNamed.ok).toBe(true)
    if (newNamed.ok) {
      expect(newNamed.session).toEqual({ id: 'project-x', saved: null })
      expect(newNamed.notice).toContain('starting a new one with that name')
    }

    const invalid = resolveStartupSession({ session: 'bad id!' })
    expect(invalid).toEqual({ ok: false, error: expect.stringContaining('Invalid session id') })
  })

  it('refuses to restore a session that is running in another process', () => {
    const halDir = process.env.HAL_CONFIG
    const registryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-registry-'))
    process.env.HAL_CONFIG = registryDir

    try {
      registerSession({
        id: 'hal-live0001',
        name: 'hal-live0001',
        pid: process.pid,
        port: 1,
        token: 't',
        cwd: '/tmp',
        startedAt: new Date().toISOString()
      })
      expect(isSessionActive('hal-live0001')).toBe(true)
      expect(isSessionActive('hal-dead0001')).toBe(false)
      const result = resolveStartupSession({ session: 'hal-live0001' })
      expect(result).toEqual({ ok: false, error: expect.stringContaining('already running') })
      unregisterSession('hal-live0001')
    } finally {
      if (halDir === undefined) delete process.env.HAL_CONFIG
      else process.env.HAL_CONFIG = halDir
      fs.rmSync(registryDir, { recursive: true, force: true })
    }
  })

  it('builds reload arguments that pin the current session', () => {
    expect(buildReloadArgs(['/bin/hal'], 'hal-1')).toEqual(['/bin/hal', '--session', 'hal-1'])
    expect(buildReloadArgs(['/bin/hal', '-r', '-c', '/cfg'], 'hal-1')).toEqual(['/bin/hal', '-c', '/cfg', '--session', 'hal-1'])
    expect(buildReloadArgs(['/bin/hal', '--restore', '--session', 'old', '-d'], 'hal-2')).toEqual(['/bin/hal', '-d', '--session', 'hal-2'])
    expect(buildReloadArgs(['/bin/hal', '--session=old'], 'hal-3')).toEqual(['/bin/hal', '--session', 'hal-3'])
    expect(formatSessionRestoreHint('hal-9')).toBe('Hal session hal-9 saved. Run \'hal -r\' to restore the last session or \'hal --session hal-9\' to restore this one.')
  })

  it('serializes terminal scrollback with styles, joined wrapped lines, and no trailing blanks', async () => {
    const terminal = new Terminal({ cols: 10, rows: 4, scrollback: 100, allowProposedApi: true })
    await writeTerminal(terminal, 'line1\r\n\x1b[31mred\x1b[0m\r\n0123456789abcdef\r\n')
    for (let i = 0; i < 6; i++) {
      await writeTerminal(terminal, `more${i}\r\n`)
    }

    const serialized = serializeTerminalBuffer(terminal)
    const lines = serialized.split('\r\n')
    expect(lines[0]).toBe('line1\x1b[0m')
    expect(lines[1]).toContain('\x1b[0;31mred')
    expect(lines[2]).toContain('0123456789abcdef')
    expect(lines[lines.length - 1]).toBe('more5\x1b[0m')

    // Uses the normal buffer even while an alternate screen app is running
    await writeTerminal(terminal, '\x1b[?1049hTUI APP')
    expect(serializeTerminalBuffer(terminal)).toBe(serialized)

    const empty = new Terminal({ cols: 10, rows: 4, allowProposedApi: true })
    expect(serializeTerminalBuffer(empty)).toBe('')
    terminal.dispose()
    empty.dispose()
  })

  describe('shell and tab integration', () => {
    let stdoutWriteSpy: ReturnType<typeof vi.spyOn>
    let consoleLogSpy: ReturnType<typeof vi.spyOn>
    const sessions: ShellSession[] = []

    beforeEach(() => {
      stdoutWriteSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
      consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
      mockSpawn.mockClear()
    })

    afterEach(async () => {
      for (const s of sessions.splice(0)) {
        const raw = s as AnyRaw
        raw.spinner?.pause()
        raw.cleanup()
      }
      await new Promise(resolve => setTimeout(resolve, 50))
      stdoutWriteSpy.mockRestore()
      consoleLogSpy.mockRestore()
    })

    async function startPersistentSession(id: string, statusBarPosition: 'top' | 'bottom', extra: Record<string, unknown> = {}) {
      const session = new ShellSession({
        cwd: tmpDir,
        managed: true,
        statusBarPosition,
        persistentSession: { id, saved: loadSession(id) },
        ...extra
      })
      sessions.push(session)
      await session.start()
      return { session, raw: session as AnyRaw }
    }

    it('uses the persistent id, per-session chat log, and saves state on cleanup', async () => {
      const { session, raw } = await startPersistentSession('hal-persist1', 'bottom')

      expect(session.getSessionId()).toBe('hal-persist1')
      expect(session.getPersistentSessionId()).toBe('hal-persist1')
      expect(session.getConversationLogger().getDirectory()).toBe(getSessionConversationsDir('hal-persist1'))
      expect(getLastSessionId()).toBe('hal-persist1')

      raw.promptHistory.push('how do I list files')
      await writeTerminal(raw.terminal, 'echo remembered-output\r\nremembered-output\r\n')
      raw.cleanup()
      sessions.pop()

      const saved = loadSession('hal-persist1')!
      expect(saved.promptHistory).toEqual(['how do I list files'])
      expect(saved.screen).toContain('remembered-output')
      expect(saved.screen).toContain('Starting Hal Shell [hal-persist1]')
    })

    it('restores the saved screen and prompt history into the headless terminal', async () => {
      saveSession({ id: 'hal-restore1', cwd: tmpDir, promptHistory: ['earlier question'], screen: 'old-line-1\r\nold-line-2' })
      const { raw } = await startPersistentSession('hal-restore1', 'bottom')

      expect(raw.promptHistory).toEqual(['earlier question'])
      expect(raw.restoredScreen).toBe('')
      const text = (await raw.getScreenText()).content
      expect(text).toContain('old-line-1')
      expect(text).toContain('old-line-2')
      expect(text.indexOf('old-line-2')).toBeLessThan(text.indexOf('Starting Hal Shell [hal-restore1]'))
    })

    it('replays restored screens to a TTY for bottom and top status bars', async () => {
      const origStdoutTTY = process.stdout.isTTY
      const origRows = process.stdout.rows
      Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: 12, configurable: true })

      try {
        // Bottom: content is written straight to stdout
        saveSession({ id: 'hal-tty-bottom', cwd: tmpDir, promptHistory: [], screen: 'bottom-restored' })
        await startPersistentSession('hal-tty-bottom', 'bottom')
        const bottomOut = stdoutWriteSpy.mock.calls.map(c => String(c[0])).join('')
        expect(bottomOut).toContain('bottom-restored\x1b[0m\r\n')

        // Top with short content: viewport is repainted without pushing scrollback
        stdoutWriteSpy.mockClear()
        saveSession({ id: 'hal-tty-top', cwd: tmpDir, promptHistory: [], screen: 'top-restored' })
        await startPersistentSession('hal-tty-top', 'top')
        const topOut = stdoutWriteSpy.mock.calls.map(c => String(c[0])).join('')
        expect(topOut).toContain('top-restored')

        // Top with long content: overflowing lines are pushed into native scrollback
        stdoutWriteSpy.mockClear()
        const longScreen = Array.from({ length: 40 }, (_, i) => `scroll-line-${i}`).join('\r\n')
        saveSession({ id: 'hal-tty-long', cwd: tmpDir, promptHistory: [], screen: longScreen })
        const { raw } = await startPersistentSession('hal-tty-long', 'top')
        const longOut = stdoutWriteSpy.mock.calls.map(c => String(c[0])).join('')
        expect(longOut).toContain('scroll-line-0')
        expect(longOut).toContain('scroll-line-39')
        expect(raw.terminal.buffer.active.baseY).toBeGreaterThan(0)

        // Inactive sessions only restore into the headless terminal
        stdoutWriteSpy.mockClear()
        saveSession({ id: 'hal-tty-detached', cwd: tmpDir, promptHistory: [], screen: 'detached-restored' })
        const detached = new ShellSession({
          cwd: tmpDir,
          managed: true,
          statusBarPosition: 'top',
          persistentSession: { id: 'hal-tty-detached', saved: loadSession('hal-tty-detached') }
        })
        sessions.push(detached)
        detached.detach()
        await detached.start()
        expect(stdoutWriteSpy.mock.calls.map(c => String(c[0])).join('')).not.toContain('detached-restored')
        expect((await (detached as AnyRaw).getScreenText()).content).toContain('detached-restored')
      } finally {
        Object.defineProperty(process.stdout, 'isTTY', { value: origStdoutTTY, configurable: true })
        Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true })
      }
    })

    it('prints the restore hint on unmanaged /exit and pins the session on unmanaged /reload', async () => {
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
      try {
        const { raw } = await startPersistentSession('hal-unmanaged', 'bottom', { managed: false })
        expect(raw.handleSlashCommand('/exit')).toBe(true)
        await new Promise(resolve => setTimeout(resolve, 20))
        expect(consoleLogSpy.mock.calls.map(c => String(c[0])).join('\n')).toContain('hal --session hal-unmanaged')
        expect(exitSpy).toHaveBeenCalledWith(0)
        sessions.pop()

        const { raw: reloadRaw } = await startPersistentSession('hal-unmanaged2', 'bottom', { managed: false })
        reloadRaw.handleSlashCommand('/reload')
        sessions.pop()
        const reloadArgs = mockSpawn.mock.calls[mockSpawn.mock.calls.length - 1][1] as string[]
        expect(reloadArgs.slice(-2)).toEqual(['--session', 'hal-unmanaged2'])
        expect(loadSession('hal-unmanaged2')?.screen).toContain('Starting Hal Shell [hal-unmanaged2]')

        // Sessions without a persistent id reload with the original arguments
        const plain = new ShellSession({ cwd: tmpDir, managed: false, statusBarPosition: 'bottom' })
        await plain.start()
        mockSpawn.mockClear()
        ;(plain as AnyRaw).handleSlashCommand('/reload')
        expect(mockSpawn.mock.calls[0][1]).toEqual(process.argv.slice(1))
        expect(plain.getPersistentSessionId()).toBeNull()
      } finally {
        exitSpy.mockRestore()
      }
    })

    it('gives only the first tab the persistent session and handles exit and reload', async () => {
      const startSpy = vi.spyOn(ShellSession.prototype, 'start').mockResolvedValue(undefined)
      const terminateSpy = vi.spyOn(ShellSession.prototype, 'terminate').mockImplementation(() => {})
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)

      try {
        const manager = new TabManager({ persistentSession: { id: 'hal-tabs01', saved: null } })
        await manager.start()
        await manager.createTab(tmpDir)
        sessions.push(...manager.getSessions())
        const [main, second] = manager.getSessions()
        expect(main.getPersistentSessionId()).toBe('hal-tabs01')
        expect(main.getSessionId()).toBe('hal-tabs01')
        expect(second.getPersistentSessionId()).toBeNull()
        expect(second.getSessionId()).not.toBe('hal-tabs01')

        const rawManager = manager as AnyRaw
        rawManager.exitAll()
        expect(consoleLogSpy.mock.calls.map(c => String(c[0])).join('\n')).toContain('hal --session hal-tabs01')

        // Last tab exiting on its own also prints the hint
        consoleLogSpy.mockClear()
        const manager2 = new TabManager({ persistentSession: { id: 'hal-tabs02', saved: null } })
        await manager2.start()
        sessions.push(...manager2.getSessions())
        ;(manager2 as AnyRaw).handleSessionExit(manager2.getSessions()[0])
        expect(consoleLogSpy.mock.calls.map(c => String(c[0])).join('\n')).toContain('hal --session hal-tabs02')

        // Reload pins the session id
        const manager3 = new TabManager({ persistentSession: { id: 'hal-tabs03', saved: null } })
        await manager3.start()
        sessions.push(...manager3.getSessions())
        mockSpawn.mockClear()
        ;(manager3 as AnyRaw).reloadAll(tmpDir)
        expect((mockSpawn.mock.calls[0][1] as string[]).slice(-2)).toEqual(['--session', 'hal-tabs03'])

        // Without a persistent session, no hint is printed and reload keeps original args
        consoleLogSpy.mockClear()
        const manager4 = new TabManager()
        await manager4.start()
        sessions.push(...manager4.getSessions())
        mockSpawn.mockClear()
        ;(manager4 as AnyRaw).reloadAll(tmpDir)
        expect(mockSpawn.mock.calls[0][1]).toEqual(process.argv.slice(1))
        const manager5 = new TabManager()
        await manager5.start()
        sessions.push(...manager5.getSessions())
        ;(manager5 as AnyRaw).exitAll()
        expect(consoleLogSpy).not.toHaveBeenCalled()
        await new Promise(resolve => setTimeout(resolve, 20))
      } finally {
        startSpy.mockRestore()
        terminateSpy.mockRestore()
        exitSpy.mockRestore()
      }
    })
  })
})
