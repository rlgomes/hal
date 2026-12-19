import { tool } from '@langchain/core/tools'
import { z } from 'zod'

import {
  getSessionStoreConfig,
  loadConfig,
  setConfigValue
} from '../config'
import { getLastSessionId, listSessions } from '../sessions'
import { configureSessionStore } from '../sessions/cli'
import { SessionStore, createSessionStore } from '../sessions/store'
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
      description: 'List locally saved Hal sessions that can be restored or pushed to a remote session store.',
      schema: z.object({})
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

  return [
    listSavedSessionsTool,
    configureSessionStoreTool,
    listRemoteSessionsTool,
    pushSessionTool,
    pullSessionTool,
    deleteRemoteSessionTool
  ]
}
