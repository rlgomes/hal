import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { setHalDir } from '../src/config'
import { registerSession } from '../src/mcp/registry'
import { getPeerTools } from '../src/tools/peers'
import { SessionManifest } from '../src/mcp/types'
import * as clientModule from '../src/mcp/client'

let tmpDir: string

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-tools-peers-test-'))
  setHalDir(tmpDir)
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('Peer Tools', () => {
  it('list_peer_sessions returns friendly message when no peers exist', async () => {
    const tools = getPeerTools({ sessionId: 'hal-current1' })
    const listTool = tools.find(t => t.name === 'list_peer_sessions')!
    expect(listTool).toBeDefined()

    const result = await listTool.invoke({})
    expect(result).toBe('No other Hal shell sessions are currently running on this machine.')
  })

  it('list_peer_sessions lists other active sessions and excludes current session', async () => {
    const currentSessionId = 'hal-current1'
    const peerManifest: SessionManifest = {
      id: 'hal-peer9999',
      name: 'hal-peer9999',
      pid: process.pid,
      port: 54321,
      token: 'peer-token',
      cwd: '/workspace/peer',
      startedAt: '2026-10-14T10:00:00.000Z'
    }

    const currentManifest: SessionManifest = {
      id: currentSessionId,
      name: currentSessionId,
      pid: process.pid,
      port: 54322,
      token: 'current-token',
      cwd: '/workspace/current',
      startedAt: '2026-10-14T10:05:00.000Z'
    }

    registerSession(peerManifest)
    registerSession(currentManifest)

    const tools = getPeerTools({ sessionId: currentSessionId })
    const listTool = tools.find(t => t.name === 'list_peer_sessions')!
    const result = await listTool.invoke({})

    const parsed = JSON.parse(result)
    expect(parsed).toHaveLength(1)
    expect(parsed[0].id).toBe('hal-peer9999')
    expect(parsed[0].cwd).toBe('/workspace/peer')
  })

  it('inspect_peer_session returns error when session is not found', async () => {
    const tools = getPeerTools()
    const inspectTool = tools.find(t => t.name === 'inspect_peer_session')!

    const result = await inspectTool.invoke({ sessionId: 'hal-nonexistent' })
    expect(result).toContain('Hal session "hal-nonexistent" was not found')
  })

  it('inspect_peer_session calls queryPeerActivity and returns formatted JSON', async () => {
    const peerManifest: SessionManifest = {
      id: 'hal-peer8888',
      name: 'hal-peer8888',
      pid: process.pid,
      port: 54321,
      token: 'peer-token',
      cwd: '/workspace/project',
      startedAt: '2026-10-14T10:00:00.000Z'
    }
    registerSession(peerManifest)

    const querySpy = vi.spyOn(clientModule, 'queryPeerActivity').mockResolvedValueOnce({
      id: peerManifest.id,
      name: peerManifest.name,
      pid: peerManifest.pid,
      cwd: peerManifest.cwd,
      status: 'running_command',
      activeCommand: 'npm run test',
      startedAt: peerManifest.startedAt,
      uptimeSeconds: 120,
      recentOutput: 'all tests passed'
    })

    const tools = getPeerTools()
    const inspectTool = tools.find(t => t.name === 'inspect_peer_session')!

    const result = await inspectTool.invoke({ sessionId: 'hal-peer8888' })
    expect(querySpy).toHaveBeenCalledWith(peerManifest)

    const parsed = JSON.parse(result)
    expect(parsed.id).toBe('hal-peer8888')
    expect(parsed.activeCommand).toBe('npm run test')
    expect(parsed.recentOutput).toBe('all tests passed')
  })

  it('get_peer_history calls queryPeerHistory and returns results', async () => {
    const peerManifest: SessionManifest = {
      id: 'hal-peer7777',
      name: 'hal-peer7777',
      pid: process.pid,
      port: 54321,
      token: 'peer-token',
      cwd: '/workspace/project',
      startedAt: '2026-10-14T10:00:00.000Z'
    }
    registerSession(peerManifest)

    const historySpy = vi.spyOn(clientModule, 'queryPeerHistory').mockResolvedValueOnce([
      { timestamp: '2026-10-14T10:01:00.000Z', input: 'git status' }
    ])

    const tools = getPeerTools()
    const historyTool = tools.find(t => t.name === 'get_peer_history')!

    const result = await historyTool.invoke({ sessionId: 'hal-peer7777', limit: 5 })
    expect(historySpy).toHaveBeenCalledWith(peerManifest, 5)

    const parsed = JSON.parse(result)
    expect(parsed).toHaveLength(1)
    expect(parsed[0].input).toBe('git status')
  })

  it('get_peer_info calls queryPeerInfo and returns results', async () => {
    const peerManifest: SessionManifest = {
      id: 'hal-peer6666',
      name: 'hal-peer6666',
      pid: process.pid,
      port: 54321,
      token: 'peer-token',
      cwd: '/workspace/project',
      startedAt: '2026-10-14T10:00:00.000Z'
    }
    registerSession(peerManifest)

    const infoSpy = vi.spyOn(clientModule, 'queryPeerInfo').mockResolvedValueOnce({
      id: 'hal-peer6666',
      status: 'idle',
      shell: 'zsh'
    })

    const tools = getPeerTools()
    const infoTool = tools.find(t => t.name === 'get_peer_info')!

    const result = await infoTool.invoke({ sessionId: 'hal-peer6666' })
    expect(infoSpy).toHaveBeenCalledWith(peerManifest)

    const parsed = JSON.parse(result)
    expect(parsed.shell).toBe('zsh')
  })
})
