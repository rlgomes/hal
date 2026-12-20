import { tool } from '@langchain/core/tools'
import { z } from 'zod'

import {
  getSessionStoreConfig,
  loadConfig,
  setConfigValue
} from '../config'
import {
  deleteLocalSession,
  getLastSessionId,
  isAttachSocketActive,
  listSessions,
  loadSession,
  purgeLocalSessions,
  renameLocalSession
} from '../sessions'
import { configureSessionStore } from '../sessions/cli'
import { SessionStore, createSessionStore, purgeRemoteSessions } from '../sessions/store'
import type { ToolContext } from './index'

function resolveStore(configPath?: string): SessionStore {
  const storeConfig = getSessionStoreConfig(loadConfig(configPath))
  if (!storeConfig) {
    throw new Error(
      'No remote session store configured. Use configure_session_store or run \'hal sessions store set <url>\'.'
    )
  }
  return createSessionStore(storeConfig)
}

export function getSessionTools(context: ToolContext) {
  const listSavedSessionsTool = tool(
    async () => {
      const sessions = listSessions()
      const lastId = getLastSessionId()
      return JSON.stringify({
        currentSessionId: context.sessionId ?? null,
        lastSessionId: lastId,
        sessions: sessions.map(s => ({
          id: s.id,
          cwd: s.cwd,
          tabs: s.tabs.length,
          updatedAt: s.updatedAt,
          runningCommands: s.tabs
            .map(tab => tab.runningCommand)
            .filter((cmd): cmd is string => Boolean(cmd))
        }))
      })
    },
    {
      name: 'list_saved_sessions',
      description: 'List locally saved Hal sessions on this machine that can be restored, pushed, or deleted.',
      schema: z.object({})
    }
  )

  const renameLocalSessionTool = tool(
    async ({ oldId, newId }: { oldId: string; newId: string }) => {
      const meta = renameLocalSession(oldId, newId)
      return JSON.stringify({
        renamed: true,
        oldId: oldId.trim(),
        newId: meta.id,
        tabs: meta.tabs.length,
        cwd: meta.cwd
      })
    },
    {
      name: 'rename_local_session',
      description: 'Rename a locally saved Hal session on this machine (refuses to rename an active running session).',
      schema: z.object({
        oldId: z.string().describe('Current local session id'),
        newId: z.string().describe('New local session id')
      })
    }
  )

  const configureSessionStoreTool = tool(
    async (args: {
      url?: string
      type?: string
      branch?: string
      path?: string
      identityFile?: string
      publicKey?: string
      sshOptions?: string[]
      unset?: boolean
    }) => {
      if (args.unset) {
        setConfigValue('sessions.store', 'unset', context.configPath)
        return JSON.stringify({ configured: false, removed: true })
      }
      if (!args.url || !args.url.trim()) {
        const current = getSessionStoreConfig(loadConfig(context.configPath))
        return JSON.stringify({
          configured: Boolean(current),
          store: current
        })
      }
      const configured = configureSessionStore(
        args.url,
        {
          type: args.type,
          branch: args.branch,
          path: args.path,
          identityFile: args.identityFile,
          publicKey: args.publicKey,
          sshOption: args.sshOptions
        },
        context.configPath
      )
      return JSON.stringify({ configured: true, store: configured })
    },
    {
      name: 'configure_session_store',
      description: 'View, configure, or unset the remote Hal session store (e.g. a private git+ssh repo). Pass url to configure, unset=true to remove, or omit both to inspect current configuration.',
      schema: z.object({
        url: z.string().optional().describe('Remote store URL (e.g. git@github.com:user/hal-sessions.git or git+ssh://...)'),
        type: z.string().optional().describe('Store backend type (default: "git")'),
        branch: z.string().optional().describe('Git branch to store sessions on (default: "main")'),
        path: z.string().optional().describe('Optional local clone cache path'),
        identityFile: z.string().optional().describe('Optional SSH identity (private key) file path for git+ssh and decryption'),
        publicKey: z.string().optional().describe('Optional SSH public key file path for encryption (defaults to <identityFile>.pub)'),
        sshOptions: z.array(z.string()).optional().describe('Optional extra SSH flags'),
        unset: z.boolean().optional().describe('Set to true to remove the configured session store')
      })
    }
  )

  const listRemoteSessionsTool = tool(
    async () => {
      const store = resolveStore(context.configPath)
      const sessions = await store.list()
      return JSON.stringify({
        type: store.type,
        location: store.location,
        sessions
      })
    },
    {
      name: 'list_remote_sessions',
      description: 'List Hal sessions stored in the configured remote session store.',
      schema: z.object({})
    }
  )

  const pushSessionTool = tool(
    async ({ id }: { id?: string }) => {
      const store = resolveStore(context.configPath)
      const targetId = (id?.trim() || context.sessionId?.trim() || '')
      if (!targetId) {
        throw new Error('No session id provided and no active session id is available.')
      }
      const summary = await store.push(targetId)
      return JSON.stringify({
        pushed: true,
        location: store.location,
        session: summary
      })
    },
    {
      name: 'push_session',
      description: 'Push a saved local Hal session to the configured remote session store. Omit id to push the current active session.',
      schema: z.object({
        id: z.string().optional().describe('Optional local session id to push (defaults to the current active session)')
      })
    }
  )

  const pullSessionTool = tool(
    async ({ id, force }: { id: string; force?: boolean }) => {
      const store = resolveStore(context.configPath)
      const meta = await store.pull(id.trim(), { force: Boolean(force) })
      return JSON.stringify({
        pulled: true,
        location: store.location,
        id: meta.id,
        tabs: meta.tabs.length,
        cwd: meta.cwd,
        updatedAt: meta.updatedAt
      })
    },
    {
      name: 'pull_session',
      description: 'Pull a Hal session from the configured remote session store into the local sessions directory.',
      schema: z.object({
        id: z.string().describe('The remote session id to pull'),
        force: z.boolean().optional().describe('Overwrite an existing local session with the same id')
      })
    }
  )

  const deleteRemoteSessionTool = tool(
    async ({ id }: { id: string }) => {
      const store = resolveStore(context.configPath)
      const deleted = await store.delete(id.trim())
      return JSON.stringify({
        deleted,
        id: id.trim(),
        location: store.location
      })
    },
    {
      name: 'delete_remote_session',
      description: 'Delete a Hal session from the configured remote session store.',
      schema: z.object({
        id: z.string().describe('The remote session id to delete')
      })
    }
  )

  const deleteLocalSessionTool = tool(
    async ({ id }: { id: string }) => {
      const targetId = id.trim()
      const deleted = deleteLocalSession(targetId)
      return JSON.stringify({
        deleted,
        id: targetId
      })
    },
    {
      name: 'delete_local_session',
      description: 'Delete a locally saved Hal session by id from this machine (refuses to delete an active running session).',
      schema: z.object({
        id: z.string().describe('The local session id to delete')
      })
    }
  )

  const renameRemoteSessionTool = tool(
    async ({ oldId, newId }: { oldId: string; newId: string }) => {
      const store = resolveStore(context.configPath)
      const summary = await store.rename(oldId.trim(), newId.trim())
      return JSON.stringify({
        renamed: true,
        oldId: oldId.trim(),
        newId: summary.id,
        location: store.location,
        session: summary
      })
    },
    {
      name: 'rename_remote_session',
      description: 'Rename a Hal session stored in the configured remote session store.',
      schema: z.object({
        oldId: z.string().describe('Current remote session id'),
        newId: z.string().describe('New remote session id')
      })
    }
  )

  const getSessionInfoTool = tool(
    async ({ id, remote }: { id?: string; remote?: boolean }) => {
      const targetId = (id?.trim() || context.sessionId?.trim() || '')
      if (!targetId) {
        throw new Error('No session id provided and no active session id is available.')
      }
      if (remote) {
        const store = resolveStore(context.configPath)
        const meta = await store.info(targetId)
        if (!meta) {
          throw new Error(`Remote session "${targetId}" not found in ${store.location}.`)
        }
        return JSON.stringify({
          source: 'remote',
          location: store.location,
          session: meta
        })
      }
      const saved = loadSession(targetId)
      if (!saved) {
        throw new Error(`Local session "${targetId}" not found.`)
      }
      return JSON.stringify({
        source: 'local',
        active: isAttachSocketActive(targetId),
        session: saved
      })
    },
    {
      name: 'get_session_info',
      description: 'Show detailed metadata (cwd, tabs, running commands, timestamps) for a local or remote Hal session. Omit id to inspect the current active session.',
      schema: z.object({
        id: z.string().optional().describe('Optional session id (defaults to the current active session)'),
        remote: z.boolean().optional().describe('Set to true to inspect the session in the remote store')
      })
    }
  )

  const purgeSessionsTool = tool(
    async ({ days, all, dryRun, remote }: { days?: number; all?: boolean; dryRun?: boolean; remote?: boolean }) => {
      if (remote) {
        const store = resolveStore(context.configPath)
        const result = await purgeRemoteSessions(store, {
          days,
          all,
          dryRun,
          configPath: context.configPath
        })
        return JSON.stringify({
          source: 'remote',
          location: store.location,
          ...result,
          count: result.purged.length
        })
      }

      const excludeIds = context.sessionId ? [context.sessionId] : undefined
      const result = purgeLocalSessions({
        days,
        all,
        dryRun,
        excludeIds
      })
      return JSON.stringify({
        source: 'local',
        ...result,
        count: result.purged.length
      })
    },
    {
      name: 'purge_sessions',
      description: 'Purge or clean up older inactive Hal sessions locally (default) or in the remote store. Supports days threshold, purging all inactive sessions, and dryRun preview.',
      schema: z.object({
        days: z.number().optional().describe('Delete sessions older than this many days (defaults to configured retention_days)'),
        all: z.boolean().optional().describe('Delete all inactive saved sessions regardless of age'),
        dryRun: z.boolean().optional().describe('Preview which sessions would be purged without deleting them'),
        remote: z.boolean().optional().describe('Set to true to purge sessions from the remote store instead of locally')
      })
    }
  )

  return [
    listSavedSessionsTool,
    getSessionInfoTool,
    renameLocalSessionTool,
    deleteLocalSessionTool,
    purgeSessionsTool,
    configureSessionStoreTool,
    listRemoteSessionsTool,
    pushSessionTool,
    pullSessionTool,
    renameRemoteSessionTool,
    deleteRemoteSessionTool
  ]
}
