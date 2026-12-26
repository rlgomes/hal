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
import { registerSession } from '../../src/mcp/registry'
import * as registryModule from '../../src/mcp/registry'
import { getPeerTools } from '../../src/tools/peers'
import { SessionManifest } from '../../src/mcp/types'
import * as clientModule from '../../src/mcp/client'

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
    expect(listTool.metadata).toEqual({ directUIOutput: true, breaksLoop: true })
    const result = await listTool.invoke({})

    expect(result).toContain('Active Hal shell session:')
    expect(result).toContain('hal-peer9999')
    expect(result).toContain('/workspace/peer')
    expect(result).not.toContain(currentSessionId)
  })

  it('list_peer_sessions enriches sessions with live activity and handles failures gracefully', async () => {
    const peer1: SessionManifest = {
      id: 'hal-peer1',
      name: 'hal-peer1',
      pid: process.pid,
      port: 54321,
      token: 'peer-token',
      cwd: '/workspace/initial',
      startedAt: '2026-10-14T10:00:00.000Z'
    }
    const peer2: SessionManifest = {
      id: 'hal-peer2',
      name: 'hal-peer2',
      pid: process.pid,
      port: 54322,
      token: 'peer-token2',
      cwd: '/workspace/peer2',
      startedAt: '2026-10-14T10:00:00.000Z'
    }
    registerSession(peer1)
    registerSession(peer2)

    vi.spyOn(clientModule, 'queryPeerActivity').mockImplementation(async (s) => {
      if (s.id === 'hal-peer1') {
        return {
          id: s.id,
          name: s.name,
          pid: s.pid,
          cwd: '/workspace/current-dir',
          status: 'running_command',
          isFocused: true,
          activeCommand: 'npm run dev',
          startedAt: s.startedAt,
          uptimeSeconds: 50
        }
      }
      throw new Error('Connection refused')
    })

    const tools = getPeerTools()
    const listTool = tools.find(t => t.name === 'list_peer_sessions')!
    const result = await listTool.invoke({})

    expect(result).toContain('Active Hal shell sessions (2):')
    expect(result).toContain('hal-peer1')
    expect(result).toContain('/workspace/current-dir')
    expect(result).toContain('running "npm run dev" (focused)')
    expect(result).toContain('hal-peer2')
    expect(result).toContain('/workspace/peer2')
  })

  it('list_peer_sessions prunes and omits dead session when queryPeerActivity fails and process is dead', async () => {
    const deadPeer: SessionManifest = {
      id: 'hal-dying-peer',
      name: 'hal-dying-peer',
      pid: 88888888,
      port: 54321,
      token: 'peer-token',
      cwd: '/workspace/dying',
      startedAt: '2026-10-14T10:00:00.000Z'
    }
    registerSession(deadPeer)

    vi.spyOn(registryModule, 'listActiveSessions').mockReturnValueOnce([deadPeer])
    vi.spyOn(clientModule, 'queryPeerActivity').mockRejectedValueOnce(new Error('Connection refused'))

    const tools = getPeerTools()
    const listTool = tools.find(t => t.name === 'list_peer_sessions')!
    const result = await listTool.invoke({})

    expect(result).toBe('No other Hal shell sessions are currently running on this machine.')
    const sessionsDir = path.join(tmpDir, 'sessions')
    expect(fs.existsSync(path.join(sessionsDir, `${deadPeer.id}.json`))).toBe(false)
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

  it('inspect_peer_session handles errors when querying a specific session', async () => {
    const peerManifest: SessionManifest = {
      id: 'hal-peer-err',
      name: 'hal-peer-err',
      pid: process.pid,
      port: 54321,
      token: 'peer-token',
      cwd: '/workspace/project',
      startedAt: '2026-10-14T10:00:00.000Z'
    }
    registerSession(peerManifest)

    vi.spyOn(clientModule, 'queryPeerActivity').mockRejectedValueOnce(new Error('Connection error'))

    const tools = getPeerTools()
    const inspectTool = tools.find(t => t.name === 'inspect_peer_session')!

    const result = await inspectTool.invoke({ sessionId: 'hal-peer-err' })
    const parsed = JSON.parse(result)
    expect(parsed.id).toBe('hal-peer-err')
    expect(parsed.status).toBe('unknown')
    expect(parsed.error).toBe('Connection error')
  })

  it('inspect_peer_session handles 0 sessions and multiple sessions when sessionId is omitted', async () => {
    const tools = getPeerTools()
    const inspectTool = tools.find(t => t.name === 'inspect_peer_session')!

    const emptyResult = await inspectTool.invoke({})
    expect(emptyResult).toBe('No other Hal shell sessions are currently running on this machine.')

    const peer1: SessionManifest = {
      id: 'hal-multi-1',
      name: 'hal-multi-1',
      pid: process.pid,
      port: 54321,
      token: 'tok1',
      cwd: '/cwd1',
      startedAt: '2026-10-14T10:00:00.000Z'
    }
    const peer2: SessionManifest = {
      id: 'hal-multi-2',
      name: 'hal-multi-2',
      pid: process.pid,
      port: 54322,
      token: 'tok2',
      cwd: '/cwd2',
      startedAt: '2026-10-14T10:00:00.000Z'
    }
    registerSession(peer1)
    registerSession(peer2)

    vi.spyOn(clientModule, 'queryPeerActivity').mockImplementation(async (s) => {
      if (s.id === 'hal-multi-1') {
        return {
          id: s.id,
          name: s.name,
          pid: s.pid,
          cwd: s.cwd,
          status: 'idle',
          startedAt: s.startedAt,
          uptimeSeconds: 10
        }
      }
      throw new Error('failed peer 2')
    })

    const multiResult = await inspectTool.invoke({})
    const parsed = JSON.parse(multiResult)
    expect(parsed).toHaveLength(2)
    expect(parsed[0].status).toBe('idle')
    expect(parsed[1].status).toBe('unknown')
    expect(parsed[1].error).toBe('failed peer 2')
  })

  it('inspect_peer_session inspects single peer when sessionId is omitted', async () => {
    const peerManifest: SessionManifest = {
      id: 'hal-peer4444',
      name: 'hal-peer4444',
      pid: process.pid,
      port: 54321,
      token: 'peer-token',
      cwd: '/workspace/project',
      startedAt: '2026-10-14T10:00:00.000Z'
    }
    registerSession(peerManifest)

    vi.spyOn(clientModule, 'queryPeerActivity').mockResolvedValueOnce({
      id: peerManifest.id,
      name: peerManifest.name,
      pid: peerManifest.pid,
      cwd: peerManifest.cwd,
      status: 'idle',
      startedAt: peerManifest.startedAt,
      uptimeSeconds: 60
    })

    const tools = getPeerTools({ sessionId: 'hal-current-session' })
    const inspectTool = tools.find(t => t.name === 'inspect_peer_session')!

    const result = await inspectTool.invoke({})
    const parsed = JSON.parse(result)
    expect(parsed.id).toBe('hal-peer4444')
    expect(parsed.status).toBe('idle')
  })

  it('get_peer_directory handles specific, omitted single, multiple, empty, and errors', async () => {
    const tools = getPeerTools({ sessionId: 'hal-myself' })
    const dirTool = tools.find(t => t.name === 'get_peer_directory')!

    // 1. Empty
    const emptyResult = await dirTool.invoke({})
    expect(emptyResult).toBe('No other Hal shell sessions are currently running on this machine.')

    // 2. Specific session not found
    const notFound = await dirTool.invoke({ sessionId: 'hal-not-there' })
    expect(notFound).toContain('not found')

    const peer1: SessionManifest = {
      id: 'hal-dir-1',
      name: 'hal-dir-1',
      pid: process.pid,
      port: 54321,
      token: 'peer-token',
      cwd: '/workspace/dir1',
      startedAt: '2026-10-14T10:00:00.000Z'
    }
    registerSession(peer1)

    // 3. Specific session with query error fallback
    vi.spyOn(clientModule, 'queryPeerDirectory').mockRejectedValueOnce(new Error('fail'))
    const specificFallback = await dirTool.invoke({ sessionId: 'hal-dir-1' })
    expect(JSON.parse(specificFallback).cwd).toBe('/workspace/dir1')

    // 4. Single session omitted with success and error fallback
    vi.spyOn(clientModule, 'queryPeerDirectory').mockResolvedValueOnce({
      id: 'hal-dir-1',
      cwd: '/workspace/dir1-updated'
    })
    const singleResult = await dirTool.invoke({})
    expect(JSON.parse(singleResult).cwd).toBe('/workspace/dir1-updated')

    vi.spyOn(clientModule, 'queryPeerDirectory').mockRejectedValueOnce(new Error('single fail'))
    const singleFallback = await dirTool.invoke({})
    expect(JSON.parse(singleFallback).cwd).toBe('/workspace/dir1')

    // 5. Multiple sessions omitted
    const peer2: SessionManifest = {
      id: 'hal-dir-2',
      name: 'hal-dir-2',
      pid: process.pid,
      port: 54322,
      token: 'peer-token-2',
      cwd: '/workspace/dir2',
      startedAt: '2026-10-14T10:00:00.000Z'
    }
    registerSession(peer2)

    vi.spyOn(clientModule, 'queryPeerDirectory').mockImplementation(async (s) => {
      if (s.id === 'hal-dir-1') return { id: s.id, cwd: '/dir1-live' }
      throw new Error('peer2 dir fail')
    })
    const multiResult = await dirTool.invoke({})
    const parsedMulti = JSON.parse(multiResult)
    expect(parsedMulti).toHaveLength(2)
    expect(parsedMulti[0].cwd).toBe('/dir1-live')
    expect(parsedMulti[1].cwd).toBe('/workspace/dir2')
  })

  it('get_peer_active_command handles specific, single, multiple, empty, and errors', async () => {
    const tools = getPeerTools({ sessionId: 'hal-myself' })
    const cmdTool = tools.find(t => t.name === 'get_peer_active_command')!

    // 1. Empty
    const emptyResult = await cmdTool.invoke({})
    expect(emptyResult).toBe('No other Hal shell sessions are currently running on this machine.')

    // 2. Specific session not found
    const notFound = await cmdTool.invoke({ sessionId: 'hal-nonexistent' })
    expect(notFound).toContain('not found')

    const peer1: SessionManifest = {
      id: 'hal-cmd-1',
      name: 'hal-cmd-1',
      pid: process.pid,
      port: 54321,
      token: 'tok1',
      cwd: '/proj',
      startedAt: '2026-10-14T10:00:00.000Z'
    }
    registerSession(peer1)

    // 3. Specific session with query error fallback
    vi.spyOn(clientModule, 'queryPeerActiveCommand').mockRejectedValueOnce(new Error('fail'))
    const fallbackSpecific = await cmdTool.invoke({ sessionId: 'hal-cmd-1' })
    expect(JSON.parse(fallbackSpecific).status).toBe('unknown')

    // 4. Single session omitted with success
    vi.spyOn(clientModule, 'queryPeerActiveCommand').mockResolvedValueOnce({
      id: 'hal-cmd-1',
      status: 'running_command',
      activeCommand: 'npm test'
    })
    const singleResult = await cmdTool.invoke({})
    expect(JSON.parse(singleResult).activeCommand).toBe('npm test')

    // 5. Multiple sessions omitted
    const peer2: SessionManifest = {
      id: 'hal-cmd-2',
      name: 'hal-cmd-2',
      pid: process.pid,
      port: 54322,
      token: 'tok2',
      cwd: '/proj2',
      startedAt: '2026-10-14T10:00:00.000Z'
    }
    registerSession(peer2)

    vi.spyOn(clientModule, 'queryPeerActiveCommand').mockImplementation(async (s) => {
      if (s.id === 'hal-cmd-1') return { id: s.id, status: 'idle' }
      throw new Error('peer2 fail')
    })
    const multiResult = await cmdTool.invoke({})
    const parsedMulti = JSON.parse(multiResult)
    expect(parsedMulti).toHaveLength(2)
    expect(parsedMulti[0].status).toBe('idle')
    expect(parsedMulti[1].status).toBe('unknown')
  })

  it('get_peer_info handles specific, single, multiple, empty, and errors', async () => {
    const tools = getPeerTools({ sessionId: 'hal-myself' })
    const infoTool = tools.find(t => t.name === 'get_peer_info')!

    // 1. Empty
    const emptyResult = await infoTool.invoke({})
    expect(emptyResult).toBe('No other Hal shell sessions are currently running on this machine.')

    // 2. Not found
    const notFound = await infoTool.invoke({ sessionId: 'hal-missing' })
    expect(notFound).toContain('not found')

    const peer1: SessionManifest = {
      id: 'hal-info-1',
      name: 'hal-info-1',
      pid: process.pid,
      port: 54321,
      token: 'tok1',
      cwd: '/proj',
      startedAt: '2026-10-14T10:00:00.000Z'
    }
    registerSession(peer1)

    // 3. Specific session with query error
    vi.spyOn(clientModule, 'queryPeerInfo').mockRejectedValueOnce(new Error('fail info'))
    const specificErr = await infoTool.invoke({ sessionId: 'hal-info-1' })
    expect(JSON.parse(specificErr).error).toBe('fail info')

    // 4. Single session omitted
    vi.spyOn(clientModule, 'queryPeerInfo').mockResolvedValueOnce({ id: 'hal-info-1', shell: 'bash' })
    const singleResult = await infoTool.invoke({})
    expect(JSON.parse(singleResult).shell).toBe('bash')

    // 5. Multiple sessions omitted
    const peer2: SessionManifest = {
      id: 'hal-info-2',
      name: 'hal-info-2',
      pid: process.pid,
      port: 54322,
      token: 'tok2',
      cwd: '/proj2',
      startedAt: '2026-10-14T10:00:00.000Z'
    }
    registerSession(peer2)

    vi.spyOn(clientModule, 'queryPeerInfo').mockImplementation(async (s) => {
      if (s.id === 'hal-info-1') return { id: s.id, shell: 'bash' }
      throw new Error('fail 2')
    })
    const multiResult = await infoTool.invoke({})
    const parsedMulti = JSON.parse(multiResult)
    expect(parsedMulti).toHaveLength(2)
    expect(parsedMulti[0].shell).toBe('bash')
    expect(parsedMulti[1].error).toBe('fail 2')
  })

  it('get_peer_history calls queryPeerHistory and returns results or not found', async () => {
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

    const notFound = await historyTool.invoke({ sessionId: 'hal-unknown' })
    expect(notFound).toContain('not found')

    const result = await historyTool.invoke({ sessionId: 'hal-peer7777', limit: 5 })
    expect(historySpy).toHaveBeenCalledWith(peerManifest, 5)

    const parsed = JSON.parse(result)
    expect(parsed).toHaveLength(1)
    expect(parsed[0].input).toBe('git status')
  })

  it('execute_peer_command handles empty, not found, self, multiple, single, and errors', async () => {
    const tools = getPeerTools({
      sessionId: 'hal-current-session',
      interaction: {
        ask: async () => 'y',
        confirm: async () => true,
        write: () => {},
        writeLine: () => {}
      }
    })
    const execTool = tools.find(t => t.name === 'execute_peer_command')!
    expect(execTool).toBeDefined()

    // 1. Empty (no peer sessions)
    const emptyResult = await execTool.invoke({ command: 'echo hi' })
    expect(emptyResult).toBe('No other Hal shell sessions are currently running on this machine.')

    // 2. Not found
    const notFoundResult = await execTool.invoke({ sessionId: 'hal-nonexistent', command: 'echo hi' })
    expect(notFoundResult).toContain('not found')

    // Current session registered
    const currentManifest: SessionManifest = {
      id: 'hal-current-session',
      name: 'hal-current-session',
      pid: process.pid,
      port: 54320,
      token: 'tok-curr',
      cwd: '/workspace/curr',
      startedAt: '2026-10-14T10:00:00.000Z'
    }
    registerSession(currentManifest)

    // 3. Target is self
    const selfResult = await execTool.invoke({ sessionId: 'hal-current-session', command: 'echo hi' })
    expect(selfResult).toContain('Cannot execute peer command on the current session')

    const peer1: SessionManifest = {
      id: 'hal-peer-alpha',
      name: 'hal-peer-alpha',
      pid: process.pid,
      port: 54321,
      token: 'tok1',
      cwd: '/workspace/alpha',
      startedAt: '2026-10-14T10:00:00.000Z'
    }
    registerSession(peer1)

    // 4. Single peer session with omitted sessionId
    const execSpy = vi.spyOn(clientModule, 'executePeerCommand').mockResolvedValueOnce({
      success: true,
      message: 'Command "pwd" sent to session hal-peer-alpha'
    })

    const singleOmittedResult = await execTool.invoke({ command: 'pwd' })
    expect(execSpy).toHaveBeenCalledWith(peer1, 'pwd')
    expect(JSON.parse(singleOmittedResult).success).toBe(true)

    // 5. Multiple peers with omitted sessionId
    const peer2: SessionManifest = {
      id: 'hal-peer-beta',
      name: 'hal-peer-beta',
      pid: process.pid,
      port: 54322,
      token: 'tok2',
      cwd: '/workspace/beta',
      startedAt: '2026-10-14T10:00:00.000Z'
    }
    registerSession(peer2)

    const multiOmittedResult = await execTool.invoke({ command: 'ls' })
    expect(multiOmittedResult).toBe('Multiple peer sessions are running. Please specify the sessionId to target.')

    // 6. Explicit sessionId target
    vi.spyOn(clientModule, 'executePeerCommand').mockResolvedValueOnce({
      success: true,
      message: 'Command "git status" sent to session hal-peer-beta'
    })

    const explicitResult = await execTool.invoke({ sessionId: 'hal-peer-beta', command: 'git status' })
    expect(JSON.parse(explicitResult).message).toContain('hal-peer-beta')

    // 7. Error handling when peer client throws and process is dead
    const deadPeer: SessionManifest = {
      id: 'hal-peer-dead',
      name: 'hal-peer-dead',
      pid: process.pid,
      port: 54323,
      token: 'tok-dead',
      cwd: '/workspace/dead',
      startedAt: '2026-10-14T10:00:00.000Z'
    }
    registerSession(deadPeer)

    vi.spyOn(clientModule, 'executePeerCommand').mockRejectedValueOnce(new Error('Connection refused'))
    vi.spyOn(registryModule, 'isProcessAlive').mockReturnValue(false)

    const deadResult = await execTool.invoke({ sessionId: 'hal-peer-dead', command: 'echo dead' })
    const parsedDead = JSON.parse(deadResult)
    expect(parsedDead.sessionId).toBe('hal-peer-dead')
    expect(parsedDead.error).toBe('Connection refused')

    // Verify dead peer was unregistered
    const lookupAfterDead = await execTool.invoke({ sessionId: 'hal-peer-dead', command: 'echo retry' })
    expect(lookupAfterDead).toContain('not found')
  })

  it('execute_peer_command enforces autonomous block, security policy, control-char rejection, and confirmation for non-allowlisted commands', async () => {
    const peer1: SessionManifest = {
      id: 'hal-peer-sec',
      name: 'hal-peer-sec',
      pid: process.pid,
      port: 54325,
      token: 'tok-sec',
      cwd: '/workspace/sec',
      startedAt: '2026-10-14T10:00:00.000Z'
    }
    registerSession(peer1)

    const autoExec = getPeerTools({ sessionId: 'hal-curr', autonomous: true }).find(t => t.name === 'execute_peer_command')!
    await expect(autoExec.invoke({ sessionId: 'hal-peer-sec', command: 'echo hi' })).rejects.toThrow(/autonomous mode/)

    const noInteractionExec = getPeerTools({ sessionId: 'hal-curr' }).find(t => t.name === 'execute_peer_command')!
    const newlineRes = JSON.parse(await noInteractionExec.invoke({ sessionId: 'hal-peer-sec', command: 'echo hi\nrm -rf /' }))
    expect(newlineRes.success).toBe(false)
    expect(newlineRes.message).toContain('control characters')

    const unsafeRes = JSON.parse(await noInteractionExec.invoke({ sessionId: 'hal-peer-sec', command: 'rm -rf /' }))
    expect(unsafeRes.success).toBe(false)
    expect(unsafeRes.message).toContain('rejected by Hal security policy')

    await expect(noInteractionExec.invoke({ sessionId: 'hal-peer-sec', command: 'touch /tmp/hal-peer-test' }))
      .rejects.toThrow(/confirmation is unavailable/)

    const deniedExec = getPeerTools({
      sessionId: 'hal-curr',
      interaction: {
        ask: async () => null,
        confirm: async () => false,
        write: () => {},
        writeLine: () => {}
      }
    }).find(t => t.name === 'execute_peer_command')!
    const deniedRes = JSON.parse(await deniedExec.invoke({ sessionId: 'hal-peer-sec', command: 'touch /tmp/hal-peer-test' }))
    expect(deniedRes.cancelled).toBe(true)
    expect(deniedRes.success).toBe(false)

    const execSpy = vi.spyOn(clientModule, 'executePeerCommand').mockResolvedValueOnce({
      success: true,
      message: 'Command "touch /tmp/hal-peer-test" sent to session hal-peer-sec'
    })
    const approvedExec = getPeerTools({
      sessionId: 'hal-curr',
      interaction: {
        ask: async () => 'y',
        confirm: async () => true,
        write: () => {},
        writeLine: () => {}
      }
    }).find(t => t.name === 'execute_peer_command')!
    const approvedRes = JSON.parse(await approvedExec.invoke({ sessionId: 'hal-peer-sec', command: 'touch /tmp/hal-peer-test' }))
    expect(approvedRes.success).toBe(true)
    expect(execSpy).toHaveBeenCalledWith(peer1, 'touch /tmp/hal-peer-test')
  })
})
