import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import {
  listActiveSessions,
  isProcessAlive,
  unregisterSession
} from '../mcp/registry'
import {
  queryPeerActivity,
  queryPeerHistory,
  queryPeerInfo,
  queryPeerDirectory,
  queryPeerActiveCommand,
  executePeerCommand
} from '../mcp/client'
import { SessionManifest } from '../mcp/types'

import {
  isCommandAllowed,
  loadConfig
} from '../config'
import { checkCommandSecurity } from '../security'
import type { InteractionHandler } from '../interaction'

export interface PeerToolsContext {
  sessionId?: string
  configPath?: string
  interaction?: InteractionHandler
  autonomous?: boolean
}

function isValidIpcOrPeerCommand(command: string): boolean {
  // eslint-disable-next-line no-control-regex
  return typeof command === 'string' && command.trim().length > 0 && !/[\x00-\x1f\x7f]/.test(command)
}

function findMatchingSession(idOrPid: string, sessions: SessionManifest[]): SessionManifest | undefined {
  const normalized = idOrPid.trim().toLowerCase()
  return sessions.find(s => s.id.toLowerCase() === normalized || String(s.pid) === normalized)
}

function formatPeerSession(s: {
  id: string
  pid: number
  cwd: string
  status?: string
  isFocused?: boolean
  activeCommand?: string
}): string {
  let statusText = s.status || 'idle'
  if (s.status === 'running_command' && s.activeCommand) {
    statusText = `running "${s.activeCommand}"`
  }
  const focusText = s.isFocused !== undefined ? (s.isFocused ? ' (focused)' : ' (unfocused)') : ''
  return `  • ${s.id} (PID ${s.pid}): ${statusText}${focusText} in ${s.cwd}`
}

async function querySingleOrAll<T>(
  context: PeerToolsContext,
  sessionId: string | undefined,
  queryOne: (session: SessionManifest) => Promise<T>,
  fallbackOne: (session: SessionManifest, error: unknown) => T
): Promise<string> {
  const activeSessions = listActiveSessions(context.sessionId)

  if (sessionId) {
    const session = findMatchingSession(sessionId, listActiveSessions())
    if (!session) {
      return `Hal session "${sessionId}" was not found. Use list_peer_sessions to view active sessions.`
    }
    try {
      const res = await queryOne(session)
      return JSON.stringify(res, null, 2)
    } catch (err: unknown) {
      return JSON.stringify(fallbackOne(session, err), null, 2)
    }
  }

  if (activeSessions.length === 0) {
    return 'No other Hal shell sessions are currently running on this machine.'
  }

  if (activeSessions.length === 1) {
    try {
      const res = await queryOne(activeSessions[0])
      return JSON.stringify(res, null, 2)
    } catch (err: unknown) {
      return JSON.stringify(fallbackOne(activeSessions[0], err), null, 2)
    }
  }

  const results = await Promise.all(
    activeSessions.map(async (s) => {
      try {
        return await queryOne(s)
      } catch (err: unknown) {
        return fallbackOne(s, err)
      }
    })
  )
  return JSON.stringify(results, null, 2)
}

export function getPeerTools(context: PeerToolsContext = {}) {
  const listPeerSessionsTool = tool(
    async () => {
      const activeSessions = listActiveSessions(context.sessionId)
      if (activeSessions.length === 0) {
        return 'No other Hal shell sessions are currently running on this machine.'
      }

      const summaries = await Promise.all(
        activeSessions.map(async (session) => {
          try {
            const activity = await queryPeerActivity(session)
            return {
              id: session.id,
              name: session.name,
              pid: session.pid,
              cwd: activity.cwd || session.cwd,
              status: activity.status,
              isFocused: activity.isFocused,
              activeCommand: activity.activeCommand,
              startedAt: session.startedAt,
              url: session.url
            }
          } catch {
            if (!isProcessAlive(session.pid)) {
              unregisterSession(session.id)
              return null
            }
            return {
              id: session.id,
              name: session.name,
              pid: session.pid,
              cwd: session.cwd,
              startedAt: session.startedAt,
              url: session.url
            }
          }
        })
      )

      const validSummaries = summaries.filter((s): s is NonNullable<typeof s> => s !== null)
      if (validSummaries.length === 0) {
        return 'No other Hal shell sessions are currently running on this machine.'
      }

      const header = validSummaries.length === 1
        ? 'Active Hal shell session:'
        : `Active Hal shell sessions (${validSummaries.length}):`
      const formattedLines = validSummaries.map(formatPeerSession)

      return `${header}\n${formattedLines.join('\n')}`
    },
    {
      name: 'list_peer_sessions',
      description: 'Lists all other active Hal shell sessions running on this machine, including their ID, PID, current working directory, status (idle, running_command, etc.), and any currently running command.',
      schema: z.object({}),
      metadata: { directUIOutput: true, breaksLoop: true }
    }
  )

  const inspectPeerSessionTool = tool(
    async ({ sessionId }) => {
      return querySingleOrAll(
        context,
        sessionId,
        (s) => queryPeerActivity(s),
        (s, err) => ({
          id: s.id,
          name: s.name,
          pid: s.pid,
          cwd: s.cwd,
          status: 'unknown' as const,
          error: err instanceof Error ? err.message : String(err)
        })
      )
    },
    {
      name: 'inspect_peer_session',
      description: 'Inspects a specific Hal shell session by ID or PID (or inspects other active session(s) if sessionId is omitted) to discover what it is currently doing, its active command, status, current directory, and recent terminal output.',
      schema: z.object({
        sessionId: z.string().optional().describe('The session ID or PID of the Hal shell session to inspect. If omitted, other active session(s) will be inspected.')
      })
    }
  )

  const getPeerDirectoryTool = tool(
    async ({ sessionId }) => {
      return querySingleOrAll(
        context,
        sessionId,
        (s) => queryPeerDirectory(s),
        (s) => ({ id: s.id, cwd: s.cwd })
      )
    },
    {
      name: 'get_peer_directory',
      description: 'Gets the current working directory of another Hal shell session (or all other active shells if sessionId is omitted).',
      schema: z.object({
        sessionId: z.string().optional().describe('The session ID or PID of the Hal shell session to inspect')
      })
    }
  )

  const getPeerActiveCommandTool = tool(
    async ({ sessionId }) => {
      return querySingleOrAll(
        context,
        sessionId,
        (s) => queryPeerActiveCommand(s),
        (s) => ({ id: s.id, status: 'unknown' as const })
      )
    },
    {
      name: 'get_peer_active_command',
      description: 'Gets the currently running command and status of another Hal shell session (or all other active shells if sessionId is omitted).',
      schema: z.object({
        sessionId: z.string().optional().describe('The session ID or PID of the Hal shell session to inspect')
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
      return querySingleOrAll(
        context,
        sessionId,
        (s) => queryPeerInfo(s),
        (s, err) => ({
          id: s.id,
          error: err instanceof Error ? err.message : String(err)
        })
      )
    },
    {
      name: 'get_peer_info',
      description: 'Retrieves metadata and status information for a specific Hal shell session by ID or PID (or other active session(s) if omitted).',
      schema: z.object({
        sessionId: z.string().optional().describe('The session ID or PID of the Hal shell session')
      })
    }
  )

  const executePeerCommandTool = tool(
    async ({ sessionId, command }) => {
      if (context.autonomous) {
        throw new Error('Refused to execute peer command in autonomous mode.')
      }
      if (!isValidIpcOrPeerCommand(command)) {
        return JSON.stringify({
          success: false,
          message: 'Command rejected: peer commands must be non-empty single-line commands without control characters.'
        }, null, 2)
      }
      const cfg = loadConfig(context.configPath)
      const securityCheck = checkCommandSecurity(command, cfg)
      if (!securityCheck.isSafe) {
        return JSON.stringify({
          success: false,
          message: `Command "${command}" was rejected by Hal security policy: ${securityCheck.warningSummary}`
        }, null, 2)
      }

      const activeSessions = listActiveSessions(context.sessionId)

      let targetSession: SessionManifest | undefined

      if (sessionId) {
        targetSession = findMatchingSession(sessionId, listActiveSessions())
        if (!targetSession) {
          return `Hal session "${sessionId}" was not found. Use list_peer_sessions to view active sessions.`
        }
        if (context.sessionId && targetSession.id === context.sessionId) {
          return 'Cannot execute peer command on the current session. Use execute_command instead.'
        }
      } else {
        if (activeSessions.length === 0) {
          return 'No other Hal shell sessions are currently running on this machine.'
        }
        if (activeSessions.length === 1) {
          targetSession = activeSessions[0]
        } else {
          return 'Multiple peer sessions are running. Please specify the sessionId to target.'
        }
      }

      if (!isCommandAllowed(command, cfg.permissions)) {
        if (!context.interaction) {
          throw new Error(`Refused to execute peer command "${command}" on session ${targetSession.id}: interactive confirmation is unavailable.`)
        }
        const confirmed = await context.interaction.confirm(
          `Allow Hal to execute "${command}" in peer session ${targetSession.id} (PID ${targetSession.pid})?`,
          false
        )
        if (!confirmed) {
          return JSON.stringify({
            sessionId: targetSession.id,
            cancelled: true,
            success: false,
            message: `Cancelled peer command "${command}".`
          }, null, 2)
        }
      }

      try {
        const result = await executePeerCommand(targetSession, command)
        return JSON.stringify(result, null, 2)
      } catch (err: unknown) {
        if (!isProcessAlive(targetSession.pid)) {
          unregisterSession(targetSession.id)
        }
        return JSON.stringify({
          sessionId: targetSession.id,
          error: err instanceof Error ? err.message : String(err)
        }, null, 2)
      }
    },
    {
      name: 'execute_peer_command',
      description: 'Executes a command in another Hal shell session by ID or PID (or targets the only other active session if sessionId is omitted).',
      schema: z.object({
        command: z.string().describe('The command to execute in the peer shell session'),
        sessionId: z.string().optional().describe('The session ID or PID of the Hal shell session to execute the command in. If omitted and only one peer session exists, it will target that session.')
      })
    }
  )

  return [
    listPeerSessionsTool,
    inspectPeerSessionTool,
    getPeerDirectoryTool,
    getPeerActiveCommandTool,
    getPeerHistoryTool,
    getPeerInfoTool,
    executePeerCommandTool
  ]
}
