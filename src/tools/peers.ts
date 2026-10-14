import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import { listActiveSessions } from '../mcp/registry'
import { queryPeerActivity, queryPeerHistory, queryPeerInfo } from '../mcp/client'
import { SessionManifest } from '../mcp/types'

export interface PeerToolsContext {
  sessionId?: string
}

function findMatchingSession(idOrPid: string, sessions: SessionManifest[]): SessionManifest | undefined {
  const normalized = idOrPid.trim().toLowerCase()
  return sessions.find(s => s.id.toLowerCase() === normalized || String(s.pid) === normalized)
}

export function getPeerTools(context: PeerToolsContext = {}) {
  const listPeerSessionsTool = tool(
    async () => {
      const activeSessions = listActiveSessions(context.sessionId)
      if (activeSessions.length === 0) {
        return 'No other Hal shell sessions are currently running on this machine.'
      }

      const summaries = activeSessions.map((session) => ({
        id: session.id,
        name: session.name,
        pid: session.pid,
        cwd: session.cwd,
        startedAt: session.startedAt,
        url: session.url
      }))

      return JSON.stringify(summaries, null, 2)
    },
    {
      name: 'list_peer_sessions',
      description: 'Lists all other active Hal shell sessions running on this machine, including their ID, PID, working directory, and metadata.',
      schema: z.object({})
    }
  )

  const inspectPeerSessionTool = tool(
    async ({ sessionId }) => {
      const activeSessions = listActiveSessions()
      const session = findMatchingSession(sessionId, activeSessions)

      if (!session) {
        return `Hal session "${sessionId}" was not found. Use list_peer_sessions to view active sessions.`
      }

      const activity = await queryPeerActivity(session)
      return JSON.stringify(activity, null, 2)
    },
    {
      name: 'inspect_peer_session',
      description: 'Inspects a specific Hal shell session by ID or PID to discover what it is currently doing, its active command, status, and recent terminal output.',
      schema: z.object({
        sessionId: z.string().describe('The session ID (e.g. "hal-a7f3b89c") or PID of the Hal shell session to inspect')
      })
    }
  )

  const getPeerHistoryTool = tool(
    async ({ sessionId, limit }) => {
      const activeSessions = listActiveSessions()
      const session = findMatchingSession(sessionId, activeSessions)

      if (!session) {
        return `Hal session "${sessionId}" was not found. Use list_peer_sessions to view active sessions.`
      }

      const history = await queryPeerHistory(session, limit || 10)
      return JSON.stringify(history, null, 2)
    },
    {
      name: 'get_peer_history',
      description: 'Retrieves recent command history for a specific Hal shell session by ID or PID.',
      schema: z.object({
        sessionId: z.string().describe('The session ID or PID of the Hal shell session'),
        limit: z.number().optional().describe('Maximum number of history entries to return (default: 10)')
      })
    }
  )

  const getPeerInfoTool = tool(
    async ({ sessionId }) => {
      const activeSessions = listActiveSessions()
      const session = findMatchingSession(sessionId, activeSessions)

      if (!session) {
        return `Hal session "${sessionId}" was not found. Use list_peer_sessions to view active sessions.`
      }

      const info = await queryPeerInfo(session)
      return JSON.stringify(info, null, 2)
    },
    {
      name: 'get_peer_info',
      description: 'Retrieves metadata and status information for a specific Hal shell session by ID or PID.',
      schema: z.object({
        sessionId: z.string().describe('The session ID or PID of the Hal shell session')
      })
    }
  )

  return [
    listPeerSessionsTool,
    inspectPeerSessionTool,
    getPeerHistoryTool,
    getPeerInfoTool
  ]
}
