import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { setHalDir } from '../src/config'
import {
  generateSessionId,
  generateSessionToken,
  getSessionsDir,
  isProcessAlive,
  registerSession,
  unregisterSession,
  updateSessionCwd,
  getSessionManifest,
  listActiveSessions
} from '../src/mcp/registry'
import { SessionManifest } from '../src/mcp/types'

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
})
