import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  vi
} from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { setHalDir } from '../../src/config'
import {
  generateSessionId,
  generateSessionToken,
  getSessionsDir,
  isProcessAlive,
  registerSession,
  unregisterSession,
  updateSessionCwd,
  getSessionManifest,
  parseProcessState,
  isZombieProcess,
  cleanStaleSessions,
  listActiveSessions
} from '../../src/mcp/registry'
import { SessionManifest } from '../../src/mcp/types'

let tmpDir: string

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-mcp-registry-test-'))
  setHalDir(tmpDir)
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('MCP Registry', () => {
  it('generates session id matching hal-[8-char-hex]', () => {
    const id = generateSessionId()
    expect(id).toMatch(/^hal-[a-f0-9]{8}$/)
  })

  it('generates secure 64-character hex token', () => {
    const token = generateSessionToken()
    expect(token).toMatch(/^[a-f0-9]{64}$/)
  })

  it('correctly reports if a process is alive', () => {
    expect(isProcessAlive(process.pid)).toBe(true)
    // PID 99999999 is almost certainly non-existent
    expect(isProcessAlive(99999999)).toBe(false)
  })

  it('registers and unregisters session manifests', () => {
    const manifest: SessionManifest = {
      id: generateSessionId(),
      name: 'hal-test1234',
      pid: process.pid,
      port: 12345,
      token: generateSessionToken(),
      cwd: '/test/cwd',
      startedAt: new Date().toISOString()
    }

    registerSession(manifest)

    const retrieved = getSessionManifest(manifest.id)
    expect(retrieved).not.toBeNull()
    expect(retrieved?.id).toBe(manifest.id)
    expect(retrieved?.port).toBe(manifest.port)
    expect(retrieved?.token).toBe(manifest.token)

    unregisterSession(manifest.id)
    expect(getSessionManifest(manifest.id)).toBeNull()
  })

  it('filters out self from listActiveSessions when excludeId is passed', () => {
    const session1: SessionManifest = {
      id: 'hal-11111111',
      name: 'hal-11111111',
      pid: process.pid,
      port: 1111,
      token: 'token1',
      cwd: '/cwd1',
      startedAt: new Date().toISOString()
    }

    const session2: SessionManifest = {
      id: 'hal-22222222',
      name: 'hal-22222222',
      pid: process.pid,
      port: 2222,
      token: 'token2',
      cwd: '/cwd2',
      startedAt: new Date().toISOString()
    }

    registerSession(session1)
    registerSession(session2)

    const allSessions = listActiveSessions()
    expect(allSessions).toHaveLength(2)

    const withoutSession1 = listActiveSessions('hal-11111111')
    expect(withoutSession1).toHaveLength(1)
    expect(withoutSession1[0].id).toBe('hal-22222222')
  })

  it('self-heals and deletes dead session files when discovered', () => {
    const deadSession: SessionManifest = {
      id: 'hal-dead9999',
      name: 'hal-dead9999',
      pid: 99999999,
      port: 9999,
      token: 'deadtoken',
      cwd: '/dead',
      startedAt: new Date().toISOString()
    }

    registerSession(deadSession)

    const sessionsDir = getSessionsDir()
    const filePath = path.join(sessionsDir, `${deadSession.id}.json`)
    expect(fs.existsSync(filePath)).toBe(true)

    const activeSessions = listActiveSessions()
    expect(activeSessions).toHaveLength(0)
    expect(fs.existsSync(filePath)).toBe(false)
  })

  it('returns empty list if sessions directory does not exist', () => {
    setHalDir(path.join(tmpDir, 'non-existent'))
    expect(listActiveSessions()).toEqual([])
  })

  it('updates session cwd in manifest', () => {
    const manifest: SessionManifest = {
      id: generateSessionId(),
      name: 'hal-testcwd',
      pid: process.pid,
      port: 12345,
      token: generateSessionToken(),
      cwd: '/initial/path',
      startedAt: new Date().toISOString()
    }

    registerSession(manifest)
    expect(getSessionManifest(manifest.id)?.cwd).toBe('/initial/path')

    updateSessionCwd(manifest.id, '/updated/path')
    expect(getSessionManifest(manifest.id)?.cwd).toBe('/updated/path')

    // Non-existent session cwd update should safely no-op
    expect(() => updateSessionCwd('hal-nonexistent-1234', '/some/path')).not.toThrow()
  })

  it('handles EPERM and unexpected errors in isProcessAlive', () => {
    const epermError = Object.assign(new Error('Operation not permitted'), { code: 'EPERM' })

    vi.spyOn(process, 'kill').mockImplementationOnce(() => {
      throw epermError
    })
    expect(isProcessAlive(1234)).toBe(true)

    const unexpectedError = Object.assign(new Error('Generic error'), { code: 'EINVAL' })
    vi.spyOn(process, 'kill').mockImplementationOnce(() => {
      throw unexpectedError
    })
    expect(() => isProcessAlive(1234)).toThrow('Generic error')
  })

  it('rejects invalid or non-positive PIDs in isProcessAlive', () => {
    expect(isProcessAlive(0)).toBe(false)
    expect(isProcessAlive(-123)).toBe(false)
    expect(isProcessAlive(NaN)).toBe(false)
    expect(isProcessAlive(1.5)).toBe(false)
  })

  it('parses process state correctly from Linux stat content', () => {
    expect(parseProcessState('1234 (bash) S 1 1234 1234 ...')).toBe('S')
    expect(parseProcessState('5555 (bash) Z 1 5555 5555 ...')).toBe('Z')
    expect(parseProcessState('7777 (dead) X 1 7777 7777 ...')).toBe('X')
    // Command with nested parentheses in comm
    expect(parseProcessState('9999 (node (worker)) R 1 9999 9999 ...')).toBe('R')
    // Malformed stat
    expect(parseProcessState('no close paren at all')).toBe('')
  })

  it('identifies zombie or defunct processes via isZombieProcess and isProcessAlive', () => {
    const originalPlatform = process.platform
    try {
      Object.defineProperty(process, 'platform', { value: 'linux' })

      // Mock readStat returning zombie state
      const zombieStatReader = () => '5555 (bash) Z 1 5555 5555 ...'
      expect(isZombieProcess(5555, zombieStatReader)).toBe(true)

      // Mock readStat returning running state
      const runningStatReader = () => '5555 (bash) S 1 5555 5555 ...'
      expect(isZombieProcess(5555, runningStatReader)).toBe(false)

      // Mock readStat throwing error (e.g. process vanished)
      const errorStatReader = () => { throw new Error('ENOENT') }
      expect(isZombieProcess(5555, errorStatReader)).toBe(true)

      // Verify isProcessAlive respects checkZombie returning true
      expect(isProcessAlive(process.pid, () => true)).toBe(false)
      expect(isProcessAlive(process.pid, () => false)).toBe(true)

      Object.defineProperty(process, 'platform', { value: 'darwin' })
      expect(isZombieProcess(99999999)).toBe(true)

      Object.defineProperty(process, 'platform', { value: 'win32' })
      expect(isZombieProcess(process.pid)).toBe(false)
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform })
    }
  })

  it('cleans stale and corrupted sessions via cleanStaleSessions', () => {
    const sessionsDir = getSessionsDir()
    fs.mkdirSync(sessionsDir, { recursive: true })

    const liveSession: SessionManifest = {
      id: 'hal-live1111',
      name: 'hal-live1111',
      pid: process.pid,
      port: 1111,
      token: 'tok1',
      cwd: '/live',
      startedAt: new Date().toISOString()
    }
    const deadSession: SessionManifest = {
      id: 'hal-dead2222',
      name: 'hal-dead2222',
      pid: 99999999,
      port: 2222,
      token: 'tok2',
      cwd: '/dead',
      startedAt: new Date().toISOString()
    }

    registerSession(liveSession)
    registerSession(deadSession)

    // Write a corrupted/invalid JSON session file
    const corruptedPath = path.join(sessionsDir, 'hal-corrupted.json')
    fs.writeFileSync(corruptedPath, '{"broken json: true', 'utf-8')

    // Write a non-manifest json file
    const emptyPath = path.join(sessionsDir, 'hal-invalid.json')
    fs.writeFileSync(emptyPath, '{"notAManifest": true}', 'utf-8')

    expect(fs.existsSync(corruptedPath)).toBe(true)
    expect(fs.existsSync(emptyPath)).toBe(true)

    const cleaned = cleanStaleSessions()
    expect(cleaned).toContain('hal-dead2222')
    expect(cleaned).toContain('hal-corrupted')
    expect(cleaned).toContain('hal-invalid')
    expect(cleaned).not.toContain('hal-live1111')

    expect(fs.existsSync(corruptedPath)).toBe(false)
    expect(fs.existsSync(emptyPath)).toBe(false)
    expect(fs.existsSync(path.join(sessionsDir, `${deadSession.id}.json`))).toBe(false)
    expect(fs.existsSync(path.join(sessionsDir, `${liveSession.id}.json`))).toBe(true)
  })

  it('cleanStaleSessions respects excludeId', () => {
    const deadSession: SessionManifest = {
      id: 'hal-dead3333',
      name: 'hal-dead3333',
      pid: 99999999,
      port: 3333,
      token: 'tok3',
      cwd: '/dead',
      startedAt: new Date().toISOString()
    }
    registerSession(deadSession)

    const deadPath = path.join(getSessionsDir(), `${deadSession.id}.json`)
    expect(fs.existsSync(deadPath)).toBe(true)

    const cleaned = cleanStaleSessions('hal-dead3333')
    expect(cleaned).toEqual([])
    expect(fs.existsSync(deadPath)).toBe(true)
  })

  it('cleanStaleSessions returns empty list if sessions dir does not exist', () => {
    setHalDir(path.join(tmpDir, 'does-not-exist'))
    expect(cleanStaleSessions()).toEqual([])
  })

  it('getSessionManifest prunes corrupted, missing-pid, and dead-pid files and returns null', () => {
    const sessionsDir = getSessionsDir()
    fs.mkdirSync(sessionsDir, { recursive: true })
    const brokenPath = path.join(sessionsDir, 'hal-broken.json')
    const noPidPath = path.join(sessionsDir, 'hal-nopid.json')
    const deadPidPath = path.join(sessionsDir, 'hal-deadpid.json')

    fs.writeFileSync(brokenPath, '{ invalid json', 'utf-8')
    fs.writeFileSync(noPidPath, JSON.stringify({ id: 'hal-nopid' }), 'utf-8')
    fs.writeFileSync(deadPidPath, JSON.stringify({ id: 'hal-deadpid', pid: 99999999 }), 'utf-8')

    expect(getSessionManifest('hal-broken')).toBeNull()
    expect(fs.existsSync(brokenPath)).toBe(false)

    expect(getSessionManifest('hal-nopid')).toBeNull()
    expect(fs.existsSync(noPidPath)).toBe(false)

    expect(getSessionManifest('hal-deadpid')).toBeNull()
    expect(fs.existsSync(deadPidPath)).toBe(false)
  })

  it('rejects path traversal in session ids across registry helpers', () => {
    const outsideJson = path.join(tmpDir, 'outside.json')
    fs.writeFileSync(outsideJson, JSON.stringify({ id: 'outside' }), 'utf-8')

    expect(getSessionManifest('../outside')).toBeNull()
    expect(fs.existsSync(outsideJson)).toBe(true)
    expect(() => unregisterSession('../outside')).not.toThrow()
    expect(fs.existsSync(outsideJson)).toBe(true)
    expect(() => updateSessionCwd('../outside', '/tmp')).not.toThrow()
    expect(() => registerSession({
      id: '../outside',
      name: 'bad',
      pid: process.pid,
      port: 1234,
      token: 'tok',
      cwd: '/tmp',
      startedAt: new Date().toISOString()
    })).toThrow(/Invalid session id/)
  })
})
