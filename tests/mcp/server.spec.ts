import {
  describe,
  it,
  expect,
  afterEach,
  vi
} from 'vitest'
import http from 'http'
import {
  startHalMcpServer,
  RunningMcpServer
} from '../../src/mcp/server'
import {
  queryPeerActivity,
  queryPeerHistory,
  queryPeerInfo,
  queryPeerDirectory,
  queryPeerActiveCommand,
  executePeerCommand,
  withPeerClient
} from '../../src/mcp/client'
import { SessionManifest } from '../../src/mcp/types'

let server: RunningMcpServer | null = null

afterEach(async () => {
  vi.restoreAllMocks()
  if (server) {
    await server.close()
    server = null
  }
})

describe('Hal MCP Server & Client', () => {
  it('starts on ephemeral port and serves tools over authenticated SSE', async () => {
    const startedAt = new Date().toISOString()
    const token = 'test-secret-token-12345678'
    const id = 'hal-a1b2c3d4'

    server = await startHalMcpServer({
      id,
      name: id,
      pid: process.pid,
      token,
      startedAt,
      getCwd: () => '/workspace/test',
      getStatus: () => 'running_command',
      getIsFocused: () => false,
      getActiveCommand: () => 'npm test',
      getRecentOutput: () => 'line 1\nline 2',
      getLastFailedCommand: () => ({
        command: 'cat /bad',
        output: 'no such file',
        exitCode: 1,
        cwd: '/workspace/test',
        timestamp: new Date()
      }),
      getPendingFix: () => 'touch /bad',
      getHistory: (limit) => [
        { timestamp: startedAt, input: 'echo hello', output: 'hello' }
      ].slice(0, limit)
    })

    const manifest: SessionManifest = {
      id,
      name: id,
      pid: process.pid,
      port: server.port,
      token,
      cwd: '/workspace/test',
      startedAt
    }

    // 1. Query Info
    const info = await queryPeerInfo(manifest)
    expect(info.id).toBe(id)
    expect(info.cwd).toBe('/workspace/test')
    expect(info.status).toBe('running_command')
    expect(info.isFocused).toBe(false)
    expect(info.activeCommand).toBe('npm test')

    // 2. Query Activity
    const activity = await queryPeerActivity(manifest)
    expect(activity.id).toBe(id)
    expect(activity.activeCommand).toBe('npm test')
    expect(activity.status).toBe('running_command')
    expect(activity.isFocused).toBe(false)
    expect(activity.recentOutput).toBe('line 1\nline 2')

    // 3. Query Directory
    const dir = await queryPeerDirectory(manifest)
    expect(dir.id).toBe(id)
    expect(dir.cwd).toBe('/workspace/test')

    // 4. Query Active Command
    const active = await queryPeerActiveCommand(manifest)
    expect(active.id).toBe(id)
    expect(active.status).toBe('running_command')
    expect(active.activeCommand).toBe('npm test')

    // 5. Query History
    const history = await queryPeerHistory(manifest, 5)
    expect(history).toHaveLength(1)
    expect(history[0].input).toBe('echo hello')

    // 6. Query Last Failed Command
    const failedCmd = await withPeerClient(manifest, async (client) => {
      const result = await client.callTool({ name: 'get_failed_command', arguments: {} })
      return JSON.parse((result.content as Array<{ type: string, text: string }>)[0]?.text || '{}')
    })
    expect(failedCmd.command).toBe('cat /bad')

    // 7. Query Pending Fix
    const pendingFix = await withPeerClient(manifest, async (client) => {
      const result = await client.callTool({ name: 'get_pending_fix', arguments: {} })
      return JSON.parse((result.content as Array<{ type: string, text: string }>)[0]?.text || '{}')
    })
    expect(pendingFix.pendingFix).toBe('touch /bad')
  })

  it('rejects unauthenticated requests with 401', async () => {
    server = await startHalMcpServer({
      id: 'hal-test0001',
      name: 'hal-test0001',
      pid: process.pid,
      token: 'valid-token',
      startedAt: new Date().toISOString(),
      getCwd: () => '/test',
      getStatus: () => 'idle'
    })

    const statusCode = await new Promise<number>((resolve) => {
      const req = http.get(`http://127.0.0.1:${server!.port}/sse`, {
        headers: {
          Authorization: 'Bearer wrong-token'
        }
      }, (res) => {
        resolve(res.statusCode || 0)
      })
      req.end()
    })

    expect(statusCode).toBe(401)
  })

  it('rejects foreign host header with 403', async () => {
    server = await startHalMcpServer({
      id: 'hal-test0002',
      name: 'hal-test0002',
      pid: process.pid,
      token: 'valid-token',
      startedAt: new Date().toISOString(),
      getCwd: () => '/test',
      getStatus: () => 'idle'
    })

    const statusCode = await new Promise<number>((resolve) => {
      const req = http.get(`http://127.0.0.1:${server!.port}/sse`, {
        headers: {
          Host: 'malicious-domain.com',
          Authorization: 'Bearer valid-token'
        }
      }, (res) => {
        resolve(res.statusCode || 0)
      })
      req.end()
    })

    expect(statusCode).toBe(403)
  })

  it('rejects /message with missing or expired session with 400', async () => {
    server = await startHalMcpServer({
      id: 'hal-test0003',
      name: 'hal-test0003',
      pid: process.pid,
      token: 'valid-token',
      startedAt: new Date().toISOString(),
      getCwd: () => '/test',
      getStatus: () => 'idle'
    })

    const statusCode = await new Promise<number>((resolve) => {
      const req = http.get(`http://127.0.0.1:${server!.port}/message?sessionId=unknown`, {
        headers: {
          Authorization: 'Bearer valid-token'
        }
      }, (res) => {
        resolve(res.statusCode || 0)
      })
      req.end()
    })

    expect(statusCode).toBe(400)
  })

  it('returns 404 for unknown path', async () => {
    server = await startHalMcpServer({
      id: 'hal-test0004',
      name: 'hal-test0004',
      pid: process.pid,
      token: 'valid-token',
      startedAt: new Date().toISOString(),
      getCwd: () => '/test',
      getStatus: () => 'idle'
    })

    const statusCode = await new Promise<number>((resolve) => {
      const req = http.get(`http://127.0.0.1:${server!.port}/unknown`, {
        headers: {
          Authorization: 'Bearer valid-token'
        }
      }, (res) => {
        resolve(res.statusCode || 0)
      })
      req.end()
    })

    expect(statusCode).toBe(404)
  })

  it('withPeerClient times out on unresponsive connection', async () => {
    const fakeServer = http.createServer(() => {
      // Intentionally do not reply
    })
    await new Promise<void>((resolve) => fakeServer.listen(0, '127.0.0.1', () => resolve()))
    const address = fakeServer.address() as { port: number }

    const manifest: SessionManifest = {
      id: 'hal-timeout',
      name: 'hal-timeout',
      pid: process.pid,
      port: address.port,
      token: 'test-tok',
      cwd: '/test',
      startedAt: new Date().toISOString()
    }

    const { withPeerClient } = await import('../../src/mcp/client')
    await expect(withPeerClient(manifest, async () => true, 50)).rejects.toThrow('Timeout connecting')

    await new Promise<void>((resolve) => fakeServer.close(() => resolve()))
  })

  it('queryPeerDirectory and queryPeerActiveCommand fall back to get_session_activity if specific tool throws', async () => {
    server = await startHalMcpServer({
      id: 'hal-fallback-test',
      name: 'hal-fallback-test',
      pid: process.pid,
      token: 'valid-token',
      startedAt: new Date().toISOString(),
      getCwd: () => '/fallback/cwd',
      getStatus: () => 'running_command',
      getActiveCommand: () => 'make build'
    })

    const manifest: SessionManifest = {
      id: 'hal-fallback-test',
      name: 'hal-fallback-test',
      pid: process.pid,
      port: server.port,
      token: 'valid-token',
      cwd: '/fallback/cwd',
      startedAt: new Date().toISOString()
    }

    // Call queryPeerDirectory with mock client tool call error
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const originalCallTool = Client.prototype.callTool
    const failFirst = true
    vi.spyOn(Client.prototype, 'callTool').mockImplementation(async function(params: { name: string, arguments?: Record<string, unknown> }) {
      if ((params.name === 'get_session_directory' || params.name === 'get_active_command') && failFirst) {
        throw new Error('Tool not implemented')
      }
      return originalCallTool.apply(this, [params])
    })

    const dir = await queryPeerDirectory(manifest)
    expect(dir.cwd).toBe('/fallback/cwd')

    const active = await queryPeerActiveCommand(manifest)
    expect(active.status).toBe('running_command')
    expect(active.activeCommand).toBe('make build')
  })

  it('execute_command executes command when handler is provided and reports error when not', async () => {
    let executedCommand = ''
    server = await startHalMcpServer({
      id: 'hal-exec-test',
      name: 'hal-exec-test',
      pid: process.pid,
      token: 'valid-token',
      startedAt: new Date().toISOString(),
      getCwd: () => '/exec/cwd',
      getStatus: () => 'idle',
      executeCommand: async (cmd: string) => {
        executedCommand = cmd
        return { success: true, message: `Command "${cmd}" executed` }
      }
    })

    const manifest: SessionManifest = {
      id: 'hal-exec-test',
      name: 'hal-exec-test',
      pid: process.pid,
      port: server.port,
      token: 'valid-token',
      cwd: '/exec/cwd',
      startedAt: new Date().toISOString()
    }

    const result = await executePeerCommand(manifest, 'echo "test"')
    expect(result.success).toBe(true)
    expect(result.message).toBe('Command "echo "test"" executed')
    expect(executedCommand).toBe('echo "test"')

    await server.close()
    server = null

    // Server without executeCommand handler
    server = await startHalMcpServer({
      id: 'hal-noexec-test',
      name: 'hal-noexec-test',
      pid: process.pid,
      token: 'valid-token',
      startedAt: new Date().toISOString(),
      getCwd: () => '/exec/cwd',
      getStatus: () => 'idle'
    })

    const noExecManifest: SessionManifest = {
      id: 'hal-noexec-test',
      name: 'hal-noexec-test',
      pid: process.pid,
      port: server.port,
      token: 'valid-token',
      cwd: '/exec/cwd',
      startedAt: new Date().toISOString()
    }

    const noExecResult = await executePeerCommand(noExecManifest, 'ls')
    expect(noExecResult.success).toBe(false)
    expect(noExecResult.error).toContain('not supported')

    const defaultFailed = await withPeerClient(noExecManifest, async (client) => {
      const result = await client.callTool({ name: 'get_failed_command', arguments: {} })
      return JSON.parse((result.content as Array<{ type: string, text: string }>)[0]?.text || 'null')
    })
    expect(defaultFailed).toBeNull()

    const defaultFix = await withPeerClient(noExecManifest, async (client) => {
      const result = await client.callTool({ name: 'get_pending_fix', arguments: {} })
      return JSON.parse((result.content as Array<{ type: string, text: string }>)[0]?.text || '{}')
    })
    expect(defaultFix.pendingFix).toBeNull()
  })

  it('rejects DNS rebinding Host headers, cross-origin Origin headers, and invalid Bearer tokens', async () => {
    server = await startHalMcpServer({
      id: 'hal-sec-test',
      name: 'hal-sec-test',
      pid: process.pid,
      token: 'super-secret-token',
      startedAt: new Date().toISOString(),
      getCwd: () => '/sec/cwd',
      getStatus: () => 'idle'
    })

    const http = await import('http')
    const sendRaw = (headers: Record<string, string>) => new Promise<number>((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port: server!.port,
        path: '/sse',
        method: 'GET',
        headers
      }, (res) => {
        res.resume()
        resolve(res.statusCode || 0)
      })
      req.on('error', reject)
      req.end()
    })

    expect(await sendRaw({
      Host: `localhost:${server.port}.evil.com`,
      Authorization: 'Bearer super-secret-token'
    })).toBe(403)

    expect(await sendRaw({
      Host: `127.0.0.1:${server.port}`,
      Origin: 'https://evil.com',
      Authorization: 'Bearer super-secret-token'
    })).toBe(403)

    expect(await sendRaw({
      Host: `127.0.0.1:${server.port}`,
      Authorization: 'Bearer wrong-token'
    })).toBe(401)
  })
})
