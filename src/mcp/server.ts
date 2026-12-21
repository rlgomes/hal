import * as crypto from 'crypto'
import * as http from 'http'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js'
import { z } from 'zod'
import {
  SessionState,
  SessionHistoryItem,
  SessionCommandResult
} from './types'

export interface McpServerOptions {
  id: string
  name: string
  pid: number
  token: string
  startedAt: string
  getCwd: () => string
  getStatus: () => SessionState
  getIsFocused?: () => boolean
  getActiveCommand?: () => string | undefined
  getRecentOutput?: () => string | undefined
  getLastFailedCommand?: () => unknown
  getPendingFix?: () => string | undefined
  getHistory?: (limit: number) => SessionHistoryItem[]
  executeCommand?: (command: string) => Promise<SessionCommandResult> | SessionCommandResult
}

export interface RunningMcpServer {
  port: number
  url: string
  close: () => Promise<void>
}

export function startHalMcpServer(options: McpServerOptions): Promise<RunningMcpServer> {
  const activeTransports = new Map<string, { transport: SSEServerTransport, server: McpServer }>()

  const createConfiguredMcpServer = () => {
    const server = new McpServer({
      name: options.name,
      version: '1.0.0'
    })

    server.tool(
      'get_session_info',
      'Get metadata and status information about this Hal shell session',
      {},
      async () => {
        const uptimeSeconds = Math.floor((Date.now() - new Date(options.startedAt).getTime()) / 1000)
        const info = {
          id: options.id,
          name: options.name,
          pid: options.pid,
          cwd: options.getCwd(),
          startedAt: options.startedAt,
          uptimeSeconds,
          shell: process.env.SHELL || 'bash',
          status: options.getStatus(),
          isFocused: options.getIsFocused ? options.getIsFocused() : undefined,
          activeCommand: options.getActiveCommand ? options.getActiveCommand() : undefined
        }
        return {
          content: [{ type: 'text', text: JSON.stringify(info, null, 2) }]
        }
      }
    )

    server.tool(
      'get_session_activity',
      'Get real-time activity, current command, and recent terminal output of this Hal session',
      {},
      async () => {
        const uptimeSeconds = Math.floor((Date.now() - new Date(options.startedAt).getTime()) / 1000)
        const activity = {
          id: options.id,
          name: options.name,
          pid: options.pid,
          cwd: options.getCwd(),
          status: options.getStatus(),
          isFocused: options.getIsFocused ? options.getIsFocused() : undefined,
          activeCommand: options.getActiveCommand ? options.getActiveCommand() : undefined,
          startedAt: options.startedAt,
          uptimeSeconds,
          recentOutput: options.getRecentOutput ? options.getRecentOutput() : undefined
        }
        return {
          content: [{ type: 'text', text: JSON.stringify(activity, null, 2) }]
        }
      }
    )

    server.tool(
      'get_session_directory',
      'Get the current working directory of this Hal shell session',
      {},
      async () => {
        const directory = {
          id: options.id,
          cwd: options.getCwd()
        }
        return {
          content: [{ type: 'text', text: JSON.stringify(directory, null, 2) }]
        }
      }
    )

    server.tool(
      'get_active_command',
      'Get the currently running command and status of this Hal shell session',
      {},
      async () => {
        const active = {
          id: options.id,
          status: options.getStatus(),
          activeCommand: options.getActiveCommand ? options.getActiveCommand() : undefined
        }
        return {
          content: [{ type: 'text', text: JSON.stringify(active, null, 2) }]
        }
      }
    )

    server.tool(
      'get_failed_command',
      'Get details about the last failed command in this shell session (if any)',
      {},
      async () => {
        const failed = options.getLastFailedCommand ? options.getLastFailedCommand() : null
        return {
          content: [{ type: 'text', text: JSON.stringify(failed, null, 2) }]
        }
      }
    )

    server.tool(
      'get_pending_fix',
      'Get any pending ambient fix suggested by Hal for the last failed command',
      {},
      async () => {
        const fix = options.getPendingFix ? options.getPendingFix() : null
        return {
          content: [{ type: 'text', text: JSON.stringify({ pendingFix: fix }, null, 2) }]
        }
      }
    )

    server.tool(
      'get_session_history',
      'Get recent commands executed in this Hal shell session',
      {
        limit: z.number().optional().describe('Maximum number of history items to return')
      },
      async ({ limit }) => {
        const count = limit && limit > 0 ? limit : 10
        const history = options.getHistory ? options.getHistory(count) : []
        return {
          content: [{ type: 'text', text: JSON.stringify(history, null, 2) }]
        }
      }
    )

    server.tool(
      'execute_command',
      'Execute a command in this Hal shell session',
      {
        command: z.string().describe('The command to execute in this shell session')
      },
      async ({ command }) => {
        if (!options.executeCommand) {
          return {
            content: [{
              type: 'text',
              text: JSON.stringify({
                success: false,
                error: 'Command execution is not supported on this session'
              }, null, 2)
            }]
          }
        }
        const result = await options.executeCommand(command)
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }]
        }
      }
    )

    return server
  }

  const expectedAuth = Buffer.from(`Bearer ${options.token}`, 'utf8')
  const isAuthorized = (authHeader: string | undefined): boolean => {
    if (!authHeader) return false
    const provided = Buffer.from(authHeader, 'utf8')
    if (provided.length !== expectedAuth.length) return false
    return crypto.timingSafeEqual(provided, expectedAuth)
  }

  const httpServer = http.createServer(async (req, res) => {
    const host = req.headers['host'] || ''
    if (!/^(127\.0\.0\.1|localhost):\d+$/.test(host)) {
      res.writeHead(403, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'Forbidden host header' }))
      return
    }

    const origin = req.headers['origin']
    if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)) {
      res.writeHead(403, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'Forbidden origin header' }))
      return
    }

    if (!isAuthorized(req.headers['authorization'])) {
      res.writeHead(401, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'Unauthorized' }))
      return
    }

    const url = new URL(req.url || '/', `http://${host}`)

    if (url.pathname === '/sse') {
      const transport = new SSEServerTransport('/message', res)
      const server = createConfiguredMcpServer()
      activeTransports.set(transport.sessionId, { transport, server })

      res.on('close', () => {
        activeTransports.delete(transport.sessionId)
      })

      await server.connect(transport)
      return
    }

    if (url.pathname === '/message') {
      const sessionId = url.searchParams.get('sessionId')
      const entry = sessionId ? activeTransports.get(sessionId) : undefined
      if (!entry) {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Session not found or expired' }))
        return
      }

      await entry.transport.handlePostMessage(req, res)
      return
    }

    res.writeHead(404, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'Not found' }))
  })

  return new Promise<RunningMcpServer>((resolve, reject) => {
    httpServer.on('error', (err) => {
      reject(err)
    })

    httpServer.listen(0, '127.0.0.1', () => {
      const address = httpServer.address()
      if (!address || typeof address === 'string') {
        reject(new Error('Failed to obtain server address'))
        return
      }

      const port = address.port
      const url = `http://127.0.0.1:${port}`

      resolve({
        port,
        url,
        close: async () => {
          for (const { transport } of activeTransports.values()) {
            await transport.close()
          }
          activeTransports.clear()
          await new Promise<void>((closeResolve, closeReject) => {
            httpServer.close((err) => {
              if (err) closeReject(err)
              else closeResolve()
            })
          })
        }
      })
    })
  })
}
