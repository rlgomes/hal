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
    emitData: (d: string) => emitter.emit('data', d),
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
  clearSessionActive,
  extractCommandProgram,
  formatSessionRestoreHint,
  formatShellArgs,
  getLastSessionId,
  getSavedSessionsDir,
  getSessionAppsDir,
  getSessionConversationsDir,
  getSessionDir,
  getSessionTabAppsDir,
  getSessionTabConversationsDir,
  getSessionTabDir,
  isSessionActive,
  isValidSessionId,
  listSessions,
  loadSession,
  markSessionActive,
  normalizeRunningCommand,
  resolveRestoredCommand,
  resolveStartupSession,
  saveSession,
  writeFileAtomic
} from '../../src/sessions'
import { getSessionsConfig } from '../../src/config'
import { serializeTerminalBuffer } from '../../src/tools/screen'
import { ShellSession } from '../../src/shell'
import { TabManager } from '../../src/shell/tabs'
import { registerSession, unregisterSession } from '../../src/mcp/registry'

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
    expect(getSessionAppsDir('work')).toBe(path.join(tmpDir, 'sessions', 'work', 'apps'))
    expect(getSessionTabDir('work', 'tab-1')).toBe(path.join(tmpDir, 'sessions', 'work', 'tabs', 'tab-1'))
    expect(getSessionTabConversationsDir('work', 'tab-1')).toBe(path.join(tmpDir, 'sessions', 'work', 'tabs', 'tab-1', 'conversations'))
    expect(getSessionTabAppsDir('work', 'tab-1')).toBe(path.join(tmpDir, 'sessions', 'work', 'tabs', 'tab-1', 'apps'))
    expect(() => getSessionDir('../etc')).toThrow('Invalid session id')
    expect(() => getSessionTabDir('work', '../bad')).toThrow('Invalid tab id')

    const atomicTarget = path.join(tmpDir, 'atomic', 'state.json')
    writeFileAtomic(atomicTarget, '{"ok":true}')
    expect(fs.readFileSync(atomicTarget, 'utf-8')).toBe('{"ok":true}')
    expect(fs.readdirSync(path.dirname(atomicTarget))).toEqual(['state.json'])
  })

  it('saves, loads, and prunes multi-tab sessions and tracks active tab index', () => {
    const dirA = path.join(tmpDir, 'a')
    const dirB = path.join(tmpDir, 'b')
    const dirC = path.join(tmpDir, 'c')
    fs.mkdirSync(dirA)
    fs.mkdirSync(dirB)
    fs.mkdirSync(dirC)

    const savedMeta = saveSession({
      id: 'workspace',
      activeTabIndex: 1,
      tabs: [
        { id: 'tab-a', cwd: dirA, promptHistory: ['a1'], screen: 'screen-a' },
        { id: 'tab-b', cwd: dirB, promptHistory: ['b1', 'b2'], screen: 'screen-b' },
        { id: 'tab-c', cwd: dirC, promptHistory: [], screen: 'screen-c' }
      ]
    })

    expect(savedMeta.cwd).toBe(dirB)
    expect(savedMeta.activeTabIndex).toBe(1)
    expect(savedMeta.tabs.map(t => t.id)).toEqual(['tab-a', 'tab-b', 'tab-c'])

    // splitState normalizes swapped indices and ignores invalid/out-of-range values
    const withSplit = saveSession({
      id: 'workspace-split',
      activeTabIndex: 0,
      splitState: { direction: 'horizontal', firstIndex: 2, secondIndex: 0 },
      tabs: [
        { id: 'tab-a', cwd: dirA, promptHistory: [] },
        { id: 'tab-b', cwd: dirB, promptHistory: [] },
        { id: 'tab-c', cwd: dirC, promptHistory: [] }
      ]
    })
    expect(withSplit.splitState).toEqual({ direction: 'horizontal', firstIndex: 0, secondIndex: 2 })
    expect(loadSession('workspace-split')?.splitState).toEqual({ direction: 'horizontal', firstIndex: 0, secondIndex: 2 })

    const invalidSplit = saveSession({
      id: 'workspace-split-invalid',
      activeTabIndex: 0,
      splitState: { direction: 'diagonal' as 'horizontal', firstIndex: 0, secondIndex: 1 },
      tabs: [
        { id: 'tab-a', cwd: dirA, promptHistory: [] },
        { id: 'tab-b', cwd: dirB, promptHistory: [] }
      ]
    })
    expect(invalidSplit.splitState).toBeUndefined()
    const oobSplit = saveSession({
      id: 'workspace-split-oob',
      activeTabIndex: 0,
      splitState: { direction: 'vertical', firstIndex: 0, secondIndex: 9 },
      tabs: [
        { id: 'tab-a', cwd: dirA, promptHistory: [] },
        { id: 'tab-b', cwd: dirB, promptHistory: [] }
      ]
    })
    expect(oobSplit.splitState).toBeUndefined()

    const loaded = loadSession('workspace')!
    expect(loaded.activeTabIndex).toBe(1)
    expect(loaded.screen).toBe('screen-b')
    expect(loaded.tabs).toEqual([
      { id: 'tab-a', cwd: dirA, promptHistory: ['a1'], screen: 'screen-a' },
      { id: 'tab-b', cwd: dirB, promptHistory: ['b1', 'b2'], screen: 'screen-b' },
      { id: 'tab-c', cwd: dirC, promptHistory: [], screen: 'screen-c' }
    ])

    // Removing tab-a and saving without screens preserves remaining tab screens and prunes tab-a dir
    saveSession({
      id: 'workspace',
      activeTabIndex: 99,
      tabs: [
        { id: 'tab-b', cwd: dirB, promptHistory: ['b1', 'b2'] },
        { id: 'tab-c', cwd: dirC, promptHistory: ['c1'] }
      ]
    })

    expect(fs.existsSync(getSessionTabDir('workspace', 'tab-a'))).toBe(false)
    const reloaded = loadSession('workspace')!
    expect(reloaded.activeTabIndex).toBe(1)
    expect(reloaded.cwd).toBe(dirC)
    expect(reloaded.tabs).toEqual([
      { id: 'tab-b', cwd: dirB, promptHistory: ['b1', 'b2'], screen: 'screen-b' },
      { id: 'tab-c', cwd: dirC, promptHistory: ['c1'], screen: 'screen-c' }
    ])

    expect(() => saveSession({
      id: 'workspace',
      tabs: [{ id: '../bad', cwd: dirA, promptHistory: [] }]
    })).toThrow('Invalid tab id')

    // Legacy single-tab session.json without tabs array still loads cleanly
    const legacyDir = getSessionDir('legacy')
    fs.mkdirSync(legacyDir, { recursive: true })
    fs.writeFileSync(path.join(legacyDir, 'session.json'), JSON.stringify({
      id: 'legacy',
      cwd: dirA,
      promptHistory: ['old'],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    }))
    fs.writeFileSync(path.join(legacyDir, 'screen.ansi'), 'legacy screen')
    const legacyLoaded = loadSession('legacy')!
    expect(legacyLoaded.activeTabIndex).toBe(0)
    expect(legacyLoaded.tabs).toEqual([{ id: 'legacy', cwd: dirA, promptHistory: ['old'], screen: 'legacy screen' }])
  })

  it('tracks process-level active session lock and cleans stale locks', () => {
    expect(isSessionActive('hal-lock1')).toBe(false)
    markSessionActive('hal-lock1', process.pid)
    expect(isSessionActive('hal-lock1')).toBe(true)
    expect(resolveStartupSession({ session: 'hal-lock1' })).toEqual({
      ok: false,
      error: expect.stringContaining('already running')
    })

    clearSessionActive('hal-lock1')
    expect(isSessionActive('hal-lock1')).toBe(false)

    // Stale PID lock is cleaned automatically
    markSessionActive('hal-lock2', 99999999)
    expect(isSessionActive('hal-lock2')).toBe(false)
    expect(fs.existsSync(path.join(getSessionDir('hal-lock2'), 'active.pid'))).toBe(false)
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
    fs.writeFileSync(metaPath, JSON.stringify({ ...gamma, promptHistory: 'nope', tabs: [{ id: 'gamma', cwd: '/tmp', promptHistory: 'nope' }] }))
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
        // Bottom: viewport is repainted and cursor is placed after restored content + startup line
        saveSession({ id: 'hal-tty-bottom', cwd: tmpDir, promptHistory: [], screen: 'bottom-restored' })
        await startPersistentSession('hal-tty-bottom', 'bottom')
        const bottomOut = stdoutWriteSpy.mock.calls.map(c => String(c[0])).join('')
        expect(bottomOut).toContain('bottom-restored')
        expect(bottomOut).toContain('\x1b[3;1H')

        // Top with short content: viewport is repainted without pushing scrollback and cursor is at the end
        stdoutWriteSpy.mockClear()
        saveSession({ id: 'hal-tty-top', cwd: tmpDir, promptHistory: [], screen: 'top-restored' })
        await startPersistentSession('hal-tty-top', 'top')
        const topOut = stdoutWriteSpy.mock.calls.map(c => String(c[0])).join('')
        expect(topOut).toContain('top-restored')
        expect(topOut).toContain('\x1b[4;1H')

        // Top with long content in native scroll mode: overflowing lines are pushed into native scrollback
        stdoutWriteSpy.mockClear()
        const longScreen = Array.from({ length: 40 }, (_, i) => `scroll-line-${i}`).join('\r\n')
        saveSession({ id: 'hal-tty-long', cwd: tmpDir, promptHistory: [], screen: longScreen })
        const longNative = new ShellSession({
          cwd: tmpDir,
          managed: true,
          statusBarPosition: 'top',
          scrollMode: 'native',
          persistentSession: { id: 'hal-tty-long', saved: loadSession('hal-tty-long') }
        })
        sessions.push(longNative)
        await longNative.start()
        const longOut = stdoutWriteSpy.mock.calls.map(c => String(c[0])).join('')
        expect(longOut).toContain('scroll-line-0')
        expect(longOut).toContain('scroll-line-39')
        expect((longNative as AnyRaw).terminal.buffer.active.baseY).toBeGreaterThan(0)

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

    it('tracks all tabs under one persistent session, updates on add/move/close, and restores all tabs on reload from any tab', async () => {
      const startSpy = vi.spyOn(ShellSession.prototype, 'start').mockResolvedValue(undefined)
      const terminateSpy = vi.spyOn(ShellSession.prototype, 'terminate').mockImplementation(() => {})
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
      const dir1 = path.join(tmpDir, 'tab1')
      const dir2 = path.join(tmpDir, 'tab2')
      const dir3 = path.join(tmpDir, 'tab3')
      fs.mkdirSync(dir1)
      fs.mkdirSync(dir2)
      fs.mkdirSync(dir3)

      try {
        const manager = new TabManager({ cwd: dir1, persistentSession: { id: 'hal-tabs01', saved: null } })
        await manager.start()
        expect(isSessionActive('hal-tabs01')).toBe(true)

        await manager.createTab(dir2)
        await manager.createTab(dir3)
        sessions.push(...manager.getSessions())

        const [first, second, third] = manager.getSessions()
        vi.spyOn(first, 'getCwd').mockReturnValue(dir1)
        vi.spyOn(second, 'getCwd').mockReturnValue(dir2)
        vi.spyOn(third, 'getCwd').mockReturnValue(dir3)
        expect(first.getPersistentSessionId()).toBe('hal-tabs01')
        expect(second.getPersistentSessionId()).toBe('hal-tabs01')
        expect(third.getPersistentSessionId()).toBe('hal-tabs01')
        expect(new Set([first.getSessionId(), second.getSessionId(), third.getSessionId()]).size).toBe(3)
        expect(first.getConversationLogger().getDirectory()).toBe(getSessionTabConversationsDir('hal-tabs01', first.getSessionId()))
        expect(second.getConversationLogger().getDirectory()).toBe(getSessionTabConversationsDir('hal-tabs01', second.getSessionId()))
        expect(third.getConversationLogger().getDirectory()).toBe(getSessionTabConversationsDir('hal-tabs01', third.getSessionId()))

        // Write distinct screen content and prompt history to each tab
        ;(first as AnyRaw).promptHistory.push('prompt-1')
        ;(second as AnyRaw).promptHistory.push('prompt-2')
        ;(third as AnyRaw).promptHistory.push('prompt-3')
        await writeTerminal((first as AnyRaw).terminal, 'first-tab-output\r\n')
        await writeTerminal((second as AnyRaw).terminal, 'second-tab-output\r\n')
        await writeTerminal((third as AnyRaw).terminal, 'third-tab-output\r\n')

        // Switch to tab 2, then close tab 1 — session remains active and tracks [second, third]
        manager.switchToTab(1)
        expect(loadSession('hal-tabs01')?.activeTabIndex).toBe(1)

        manager.closeTabAt(0)
        expect(isSessionActive('hal-tabs01')).toBe(true)
        expect(manager.getSessions()).toEqual([second, third])
        expect(loadSession('hal-tabs01')?.tabs.map(t => t.id)).toEqual([second.getSessionId(), third.getSessionId()])
        expect(loadSession('hal-tabs01')?.activeTabIndex).toBe(0)

        // Move tab 1 to position 2 (reorders to [third, second], active is still second at index 1)
        manager.moveTab(0, 1)
        expect(loadSession('hal-tabs01')?.tabs.map(t => t.id)).toEqual([third.getSessionId(), second.getSessionId()])
        expect(loadSession('hal-tabs01')?.activeTabIndex).toBe(1)

        // Trigger /reload from the active tab (tab 2 = second)
        mockSpawn.mockClear()
        ;(second as AnyRaw).handleSlashCommand('/reload')
        expect(isSessionActive('hal-tabs01')).toBe(false)
        expect((mockSpawn.mock.calls[0][1] as string[]).slice(-2)).toEqual(['--session', 'hal-tabs01'])

        const savedAfterReload = loadSession('hal-tabs01')!
        expect(savedAfterReload.activeTabIndex).toBe(1)
        expect(savedAfterReload.tabs).toHaveLength(2)
        expect(savedAfterReload.tabs[0]).toMatchObject({
          id: third.getSessionId(),
          cwd: dir3,
          promptHistory: ['prompt-3']
        })
        expect(savedAfterReload.tabs[0].screen).toContain('third-tab-output')
        expect(savedAfterReload.tabs[1]).toMatchObject({
          id: second.getSessionId(),
          cwd: dir2,
          promptHistory: ['prompt-2']
        })
        expect(savedAfterReload.tabs[1].screen).toContain('second-tab-output')

        // Restoring the session into a new TabManager brings back all tabs and active tab index
        fs.rmSync(dir3, { recursive: true, force: true }) // missing dir falls back to cwd
        const restoredManager = new TabManager({
          cwd: tmpDir,
          persistentSession: { id: 'hal-tabs01', saved: savedAfterReload }
        })
        await restoredManager.start()
        sessions.push(...restoredManager.getSessions())

        expect(restoredManager.getSessions()).toHaveLength(2)
        expect(restoredManager.getActiveIndex()).toBe(1)
        expect(restoredManager.getSessions()[0].getSessionId()).toBe(third.getSessionId())
        expect((restoredManager.getSessions()[0] as AnyRaw).initialCwd).toBe(tmpDir)
        expect(restoredManager.getSessions()[0].getPromptHistory()).toEqual(['prompt-3'])
        expect((restoredManager.getSessions()[0] as AnyRaw).restoredScreen).toContain('third-tab-output')
        expect(restoredManager.getSessions()[1].getSessionId()).toBe(second.getSessionId())
        expect((restoredManager.getSessions()[1] as AnyRaw).initialCwd).toBe(dir2)
        expect(restoredManager.getSessions()[1].getPromptHistory()).toEqual(['prompt-2'])
        expect((restoredManager.getSessions()[1] as AnyRaw).restoredScreen).toContain('second-tab-output')

        // /exit prints restore hint and saves all tabs
        consoleLogSpy.mockClear()
        ;(restoredManager as AnyRaw).exitAll()
        expect(consoleLogSpy.mock.calls.map(c => String(c[0])).join('\n')).toContain('hal --session hal-tabs01')
        expect(isSessionActive('hal-tabs01')).toBe(false)

        // Last tab exiting on its own also saves that tab and prints the hint
        consoleLogSpy.mockClear()
        const manager2 = new TabManager({ cwd: dir1, persistentSession: { id: 'hal-tabs02', saved: null } })
        await manager2.start()
        const onlyTab = manager2.getSessions()[0]
        sessions.push(onlyTab)
        await writeTerminal((onlyTab as AnyRaw).terminal, 'last-tab-line\r\n')
        ;(manager2 as AnyRaw).handleSessionExit(onlyTab)
        expect(consoleLogSpy.mock.calls.map(c => String(c[0])).join('\n')).toContain('hal --session hal-tabs02')
        expect(loadSession('hal-tabs02')?.tabs[0].screen).toContain('last-tab-line')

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

    it('captures OSC 133;C commands, replays restored apps on prompt-ready or timeout, and persists per-tab runningCommand', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      try {
        // 1. Standalone ShellSession restores an allowlisted command on first OSC 133;D
        const saved = saveSession({
          id: 'hal-app01',
          cwd: tmpDir,
          promptHistory: [],
          runningCommand: 'vim "my notes.md"'
        })
        expect(saved.runningCommand).toBe('vim "my notes.md"')
        expect(loadSession('hal-app01')?.runningCommand).toBe('vim "my notes.md"')

        const session = new ShellSession({
          cwd: tmpDir,
          persistentSession: { id: 'hal-app01', saved: loadSession('hal-app01') },
          sessions: {
            restore_commands: {
              vim: 'vim -R {{args}}'
            }
          }
        })
        sessions.push(session)
        await session.start()
        const ptyProc = (session as AnyRaw).ptyProcess

        // Before prompt-ready, getRunningCommand preserves the pending restored command
        expect(session.getRunningCommand()).toBe('vim -R "my notes.md"')
        expect(ptyProc.write).not.toHaveBeenCalled()

        // First OSC 133;D schedules replay after a short settle delay
        ptyProc.emitData('\x1b]133;D;0\x07')
        expect(ptyProc.write).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(250)
        expect(ptyProc.write).toHaveBeenCalledWith('\x15vim -R "my notes.md"\r')

        // Subsequent OSC 133;C captures new command and 133;D clears it
        ptyProc.emitData('\x1b]133;D;0\x07\x1b]133;C;ssh prod-box\x07')
        expect((session as AnyRaw).activeShellCommand).toBe('ssh prod-box')
        ptyProc.emitData('\x1b]133;D;0\x07')
        expect((session as AnyRaw).activeShellCommand).toBeUndefined()

        session.terminate()
        sessions.pop()

        // 2. Fallback timeout triggers replay when OSC 133;D does not arrive
        const prevMockLlm = process.env.MOCK_LLM
        process.env.MOCK_LLM = 'true'
        try {
          const fallbackSession = new ShellSession({
            cwd: tmpDir,
            restoredCommand: 'agy',
            sessions: {
              restore_commands: {
                agy: 'agy --resume'
              }
            }
          })
          sessions.push(fallbackSession)
          await fallbackSession.start()
          const fallbackPty = (fallbackSession as AnyRaw).ptyProcess
          await vi.advanceTimersByTimeAsync(450)
          expect(fallbackPty.write).toHaveBeenCalledWith('\x15agy --resume\r')
          fallbackSession.terminate()
          sessions.pop()
        } finally {
          if (prevMockLlm === undefined) delete process.env.MOCK_LLM
          else process.env.MOCK_LLM = prevMockLlm
        }

        // 3. Non-allowlisted commands and restore_apps: false are not replayed
        const blockedSession = new ShellSession({
          cwd: tmpDir,
          restoredCommand: 'rm -rf /tmp/never'
        })
        sessions.push(blockedSession)
        await blockedSession.start()
        ;(blockedSession as AnyRaw).ptyProcess.emitData('\x1b]133;D;0\x07')
        expect((blockedSession as AnyRaw).ptyProcess.write).not.toHaveBeenCalled()
        blockedSession.terminate()
        sessions.pop()

        // 3b. Prompt DSR/CPR (\x1b[6n -> \x1b[row;colR) defers restored command replay until settled
        const prevMockLlmCpr = process.env.MOCK_LLM
        process.env.MOCK_LLM = 'true'
        try {
          const cprSession = new ShellSession({
            cwd: tmpDir,
            restoredCommand: 'agy'
          })
          sessions.push(cprSession)
          await cprSession.start()
          const cprPty = (cprSession as AnyRaw).ptyProcess
          cprPty.emitData('\x1b]133;D;0\x07\x1b[6n')
          await vi.advanceTimersByTimeAsync(25)
          await cprSession.handleInput('\x1b[20;30R')
          // eslint-disable-next-line no-control-regex
          expect(cprPty.write).toHaveBeenCalledWith(expect.stringMatching(/^\x1b\[\d+;30R$/))
          expect(cprPty.write).not.toHaveBeenCalledWith('\x15agy --continue\r')
          await vi.advanceTimersByTimeAsync(80)
          expect(cprPty.write).toHaveBeenCalledWith('\x15agy --continue\r')
          cprSession.terminate()
          sessions.pop()

          // 3c. Unsolicited/stray CPR (no prior \x1b[6n) is dropped during restore so it cannot corrupt the prompt
          const strayCprSession = new ShellSession({
            cwd: tmpDir,
            restoredCommand: 'agy'
          })
          sessions.push(strayCprSession)
          await strayCprSession.start()
          const strayCprPty = (strayCprSession as AnyRaw).ptyProcess
          strayCprPty.emitData('\x1b]133;D;0\x07')
          await vi.advanceTimersByTimeAsync(25)
          await strayCprSession.handleInput('\x1b[20;30R')
          expect(strayCprPty.write).not.toHaveBeenCalled()
          await vi.advanceTimersByTimeAsync(80)
          expect(strayCprPty.write).toHaveBeenCalledWith('\x15agy --continue\r')
          strayCprSession.terminate()
          sessions.pop()
        } finally {
          if (prevMockLlmCpr === undefined) delete process.env.MOCK_LLM
          else process.env.MOCK_LLM = prevMockLlmCpr
        }

        // 4. Multi-tab TabManager saves and restores runningCommand per tab
        const manager = new TabManager({
          cwd: tmpDir,
          persistentSession: { id: 'hal-app02', saved: null }
        })
        await manager.start()
        const tab1 = manager.getSessions()[0]
        const tab2 = (await manager.createTab(tmpDir))!
        sessions.push(tab1, tab2)

        vi.spyOn(tab1, 'getRunningCommand').mockReturnValue('agy')
        vi.spyOn(tab2, 'getRunningCommand').mockReturnValue('ssh dev@host')
        ;(manager as AnyRaw).cleanup()
        sessions.length = 0

        const loadedMulti = loadSession('hal-app02')!
        expect(loadedMulti.tabs.map(t => t.runningCommand)).toEqual(['agy', 'ssh dev@host'])

        const restoredManager = new TabManager({
          cwd: tmpDir,
          persistentSession: { id: 'hal-app02', saved: loadedMulti }
        })
        await restoredManager.start()
        const restoredTabs = restoredManager.getSessions()
        sessions.push(...restoredTabs)

        const getRestoredOrFlushedCommand = (tab: AnyRaw): string | null => {
          if (tab.pendingRestoredCommand) return tab.pendingRestoredCommand
          const writeCalls = (tab.ptyProcess?.write?.mock?.calls ?? []) as Array<[string]>
          const flushed = writeCalls.find(([chunk]) => typeof chunk === 'string' && chunk.startsWith('\x15') && chunk.endsWith('\r'))
          return flushed ? flushed[0].slice(1, -1) : null
        }

        expect(getRestoredOrFlushedCommand(restoredTabs[0] as AnyRaw)).toBe('agy --continue')
        expect(getRestoredOrFlushedCommand(restoredTabs[1] as AnyRaw)).toBe('ssh dev@host')

        ;(restoredTabs[0] as AnyRaw).ptyProcess.emitData('\x1b]133;D;0\x07')
        ;(restoredTabs[1] as AnyRaw).ptyProcess.emitData('\x1b]133;D;0\x07')
        await vi.advanceTimersByTimeAsync(250)
        expect((restoredTabs[0] as AnyRaw).ptyProcess.write).toHaveBeenCalledWith('\x15agy --continue\r')
        expect((restoredTabs[1] as AnyRaw).ptyProcess.write).toHaveBeenCalledWith('\x15ssh dev@host\r')
        ;(restoredManager as AnyRaw).cleanup()
        sessions.length = 0
      } finally {
        vi.useRealTimers()
      }
    })

    it('checkpoints state for abrupt exits, tracks per-tab agy conversation IDs, and restores vim sessions', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      try {
        const conv1 = '11111111-2222-3333-4444-555555555555'
        const conv2 = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
        let agyEntries = [{ id: conv1, status: 'active' }]
        const agyListRunner = vi.fn(async () => agyEntries)

        const manager = new TabManager({
          cwd: tmpDir,
          persistentSession: { id: 'hal-durable01', saved: null },
          sessions: {
            checkpoint_interval_seconds: 1
          },
          agyListRunner
        })
        await manager.start()
        const tab1 = manager.getSessions()[0]
        const tab2 = (await manager.createTab(tmpDir))!
        const tab3 = (await manager.createTab(tmpDir))!
        sessions.push(tab1, tab2, tab3)

        // Tab 1 launches agy (claims conv1)
        vi.spyOn(tab1, 'getRunningCommand').mockReturnValue('agy --model pro')
        ;(tab1 as AnyRaw).ptyProcess.emitData('\x1b]133;C;agy --model pro\x07')
        await vi.advanceTimersByTimeAsync(80)
        await tab1.refreshAgyConversationId()
        expect(tab1.getAgyConversationId()).toBe(conv1)

        // Tab 2 launches agy (conv2 becomes active; tab1 already claimed conv1 so tab2 claims conv2)
        agyEntries = [
          { id: conv1, status: 'active' },
          { id: conv2, status: 'active' }
        ]
        vi.spyOn(tab2, 'getRunningCommand').mockReturnValue('agy')
        ;(tab2 as AnyRaw).ptyProcess.emitData('\x1b]133;C;agy\x07')
        await vi.advanceTimersByTimeAsync(80)
        await tab2.refreshAgyConversationId()
        expect(tab2.getAgyConversationId()).toBe(conv2)

        // Tab 3 runs vim with an autosaved vim.session inside its HAL_TAB_STATE_DIR
        const tab3StateDir = tab3.getTabStateDir()!
        expect(tab3StateDir).toBe(getSessionTabAppsDir('hal-durable01', tab3.getSessionId()))
        const vimSessionPath = path.join(tab3StateDir, 'vim.session')
        fs.writeFileSync(vimSessionPath, 'edit notes.md\n')
        vi.spyOn(tab3, 'getRunningCommand').mockReturnValue('vim notes.md')
        await writeTerminal((tab3 as AnyRaw).terminal, 'vim-checkpoint-screen\r\n')
        ;(tab3 as AnyRaw).ptyProcess.emitData('\x1b]133;C;vim notes.md\x07')

        // Wait for event-driven dirty persist & periodic checkpoint (WITHOUT calling cleanup — simulates abrupt SIGKILL!)
        await vi.advanceTimersByTimeAsync(1150)
        const checkpointed = loadSession('hal-durable01')!
        expect(checkpointed.tabs[0].runningCommand).toBe('agy --model pro')
        expect(checkpointed.tabs[0].appState).toEqual({ agyConversationId: conv1 })
        expect(checkpointed.tabs[1].runningCommand).toBe('agy')
        expect(checkpointed.tabs[1].appState).toEqual({ agyConversationId: conv2 })
        expect(checkpointed.tabs[2].runningCommand).toBe('vim notes.md')
        expect(checkpointed.tabs[2].appState).toEqual({ vimSessionFile: vimSessionPath })
        expect(checkpointed.tabs[2].screen).toContain('vim-checkpoint-screen')

        // Tear down the simulated crashed manager and restore from the checkpointed session
        ;(manager as AnyRaw).cleanup()
        sessions.length = 0

        const restored = new TabManager({
          cwd: tmpDir,
          persistentSession: { id: 'hal-durable01', saved: loadSession('hal-durable01') }
        })
        await restored.start()
        const restoredTabs = restored.getSessions()
        sessions.push(...restoredTabs)

        const getRestoredOrFlushedCommand = (tab: AnyRaw): string | null => {
          if (tab.pendingRestoredCommand) return tab.pendingRestoredCommand
          const writeCalls = (tab.ptyProcess?.write?.mock?.calls ?? []) as Array<[string]>
          const flushed = writeCalls.find(([chunk]) => typeof chunk === 'string' && chunk.startsWith('\x15') && chunk.endsWith('\r'))
          return flushed ? flushed[0].slice(1, -1) : null
        }

        expect(getRestoredOrFlushedCommand(restoredTabs[0] as AnyRaw)).toBe(`agy --model pro --conversation ${conv1}`)
        expect(getRestoredOrFlushedCommand(restoredTabs[1] as AnyRaw)).toBe(`agy --conversation ${conv2}`)
        expect(getRestoredOrFlushedCommand(restoredTabs[2] as AnyRaw)).toBe(`HAL_VIM_RESTORING=1 HAL_VIM_RESTORE_SWAP=1 vim -c 'silent! source ${vimSessionPath}'`)

        ;(restored as AnyRaw).cleanup()
        sessions.length = 0
      } finally {
        vi.useRealTimers()
      }
    })

    it('clears tracked agy state on command exit and supports standalone checkpointing & bash/zsh shell helpers', async () => {
      const conv1 = '11111111-2222-3333-4444-555555555555'
      const prevMock = process.env.MOCK_LLM
      const prevShell = process.env.SHELL

      // 1. Standalone session periodic checkpointing + explicit conversation ID tracking
      vi.useFakeTimers({ shouldAdvanceTime: true })
      try {
        const standalone = new ShellSession({
          cwd: tmpDir,
          managed: false,
          persistentSession: { id: 'hal-standalone-ckpt', saved: null },
          sessions: { checkpoint_interval_seconds: 1 }
        })
        sessions.push(standalone)
        await standalone.start()
        const ptyProc = (standalone as AnyRaw).ptyProcess
        vi.spyOn(standalone, 'getRunningCommand').mockReturnValue(`agy --conversation ${conv1}`)
        ptyProc.emitData(`\x1b]133;C;agy --conversation ${conv1}\x07`)
        expect(standalone.getAgyConversationId()).toBe(conv1)
        await vi.advanceTimersByTimeAsync(1100)
        expect(loadSession('hal-standalone-ckpt')?.appState).toEqual({ agyConversationId: conv1 })

        // Command exit clears agyConversationId and stored file
        vi.spyOn(standalone, 'getRunningCommand').mockReturnValue(undefined)
        ptyProc.emitData('\x1b]133;D;0\x07')
        expect(standalone.getAgyConversationId()).toBeUndefined()
        await vi.advanceTimersByTimeAsync(300)
        expect(loadSession('hal-standalone-ckpt')?.runningCommand).toBeUndefined()
        standalone.terminate()
        sessions.pop()
      } finally {
        vi.useRealTimers()
      }

      // 2. Bash integration creates rcfile with OSC 133;C DEBUG trap and vim wrappers
      process.env.MOCK_LLM = 'false'
      process.env.SHELL = '/bin/bash'
      try {
        const bashSession = new ShellSession({
          cwd: tmpDir,
          persistentSession: { id: 'hal-bash-int', saved: null }
        })
        sessions.push(bashSession)
        const bashDir = (bashSession as AnyRaw).bashIntegrationDir as string
        expect(bashDir).toBeTruthy()
        const bashRc = fs.readFileSync(path.join(bashDir, '.bashrc'), 'utf-8')
        expect(bashRc).toContain('133;C')
        expect(bashRc).toContain('__hal_wrap_vim')
        bashSession.terminate()
        sessions.pop()
        expect(fs.existsSync(bashDir)).toBe(false)
      } finally {
        if (prevMock === undefined) delete process.env.MOCK_LLM
        else process.env.MOCK_LLM = prevMock
        if (prevShell === undefined) delete process.env.SHELL
        else process.env.SHELL = prevShell
      }
    })
  })

  it('normalizes, formats, parses, and resolves restored running commands', () => {
    expect(normalizeRunningCommand('  vim\nfoo.ts\x07  ')).toBe('vim foo.ts')
    expect(normalizeRunningCommand('   ')).toBeUndefined()
    expect(normalizeRunningCommand(null)).toBeUndefined()

    expect(formatShellArgs(['vim', 'my file.ts', "it's.txt", '--flag'])).toBe("vim 'my file.ts' 'it'\\''s.txt' --flag")
    expect(formatShellArgs(['', 'ssh', 'user@host'])).toBe('ssh user@host')

    expect(extractCommandProgram('vim "my file.ts"')).toEqual({ program: 'vim', args: '"my file.ts"' })
    expect(extractCommandProgram('TERM=xterm-256color /usr/bin/nvim foo.ts')).toEqual({ program: 'nvim', args: 'foo.ts' })
    expect(extractCommandProgram('env -u FOO BAR=1 ssh prod\\ host')).toEqual({ program: 'ssh', args: 'prod\\ host' })
    expect(extractCommandProgram('node /usr/local/bin/agy --model pro')).toEqual({ program: 'agy', args: '--model pro' })
    expect(extractCommandProgram('FOO=1')).toBeNull()
    expect(extractCommandProgram('env -u FOO')).toBeNull()
    expect(extractCommandProgram('')).toBeNull()

    const defaultCfg = getSessionsConfig()
    expect(resolveRestoredCommand('agy', defaultCfg)).toBe('agy --continue')
    expect(resolveRestoredCommand('claude', defaultCfg)).toBe('claude --continue')
    expect(resolveRestoredCommand('codex', defaultCfg)).toBe('codex resume --last')
    expect(resolveRestoredCommand('gemini', defaultCfg)).toBe('gemini --resume')
    expect(resolveRestoredCommand('vim notes.md', defaultCfg)).toBe('vim notes.md')
    expect(resolveRestoredCommand('ssh user@host', defaultCfg)).toBe('ssh user@host')
    expect(resolveRestoredCommand('rm -rf /tmp/test', defaultCfg)).toBeNull()
    expect(resolveRestoredCommand(undefined, defaultCfg)).toBeNull()

    expect(resolveRestoredCommand('agy', getSessionsConfig({ restore_apps: false }))).toBeNull()
    expect(resolveRestoredCommand('custom-app --flag', getSessionsConfig({ restore_programs: ['*'] }))).toBe('custom-app --flag')

    const overrideCfg = getSessionsConfig({
      restore_commands: {
        agy: 'agy --resume',
        vim: 'vim -R {{args}}',
        ssh: '{{command}} -o ServerAliveInterval=30'
      }
    })
    expect(resolveRestoredCommand('agy', overrideCfg)).toBe('agy --resume')
    expect(resolveRestoredCommand('vim foo.ts', overrideCfg)).toBe('vim -R foo.ts')
    expect(resolveRestoredCommand('vim', overrideCfg)).toBe('vim -R')
    expect(resolveRestoredCommand('ssh prod', overrideCfg)).toBe('ssh prod -o ServerAliveInterval=30')
  })

  it('resolves session retentionDays from config with a 7-day default', () => {
    expect(getSessionsConfig().retentionDays).toBe(7)
    expect(getSessionsConfig({ retention_days: 3 }).retentionDays).toBe(3)
    expect(getSessionsConfig({ retentionDays: 14 }).retentionDays).toBe(14)
    expect(getSessionsConfig({ retention_days: 0 }).retentionDays).toBe(0)
    expect(getSessionsConfig({ retention_days: -1 }).retentionDays).toBe(7)
  })

  it('prunes expired inactive sessions and clears stale last pointer', async () => {
    const {
      getLastSessionId,
      getSavedSessionsDir,
      getSessionDir,
      listSessions,
      markSessionActive,
      pruneExpiredSessions,
      saveSession
    } = await import('../../src/sessions')

    saveSession({ id: 'old-session', cwd: '/tmp' })
    saveSession({ id: 'active-old', cwd: '/tmp' })
    saveSession({ id: 'excluded-old', cwd: '/tmp' })
    saveSession({ id: 'recent-session', cwd: '/tmp' })

    const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString()
    for (const id of ['old-session', 'active-old', 'excluded-old']) {
      const metaPath = path.join(getSessionDir(id), 'session.json')
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'))
      meta.updatedAt = tenDaysAgo
      fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2))
    }

    // Point `last` to old-session
    fs.writeFileSync(path.join(getSavedSessionsDir(), 'last'), 'old-session\n')
    markSessionActive('active-old', process.pid)

    expect(pruneExpiredSessions({ retentionDays: 0 })).toEqual([])

    const pruned = pruneExpiredSessions({
      retentionDays: 7,
      excludeIds: ['excluded-old']
    })

    expect(pruned).toEqual(['old-session'])
    expect(fs.existsSync(getSessionDir('old-session'))).toBe(false)
    expect(getLastSessionId()).toBeNull()
    expect(listSessions().map(s => s.id).sort()).toEqual([
      'active-old',
      'excluded-old',
      'recent-session'
    ])
  })
})
