import { ResolvedSessionStoreConfig, getSessionsConfig } from '../config'
import { PurgeSessionsResult, SessionMeta } from './index'
import { GitSessionStore } from './git-store'

export interface RemoteStoreSessionSummary {
  id: string
  cwd: string
  tabs: number
  createdAt: string
  updatedAt: string
  runningCommands?: string[]
}

export interface PullSessionOptions {
  force?: boolean
}

export interface SessionStore {
  readonly type: string
  readonly location: string
  list(): Promise<RemoteStoreSessionSummary[]>
  info(id: string): Promise<SessionMeta | null>
  push(id: string): Promise<RemoteStoreSessionSummary>
  pull(id: string, options?: PullSessionOptions): Promise<SessionMeta>
  rename(oldId: string, newId: string): Promise<RemoteStoreSessionSummary>
  delete(id: string): Promise<boolean>
}

export interface CreateSessionStoreOptions {
  gitBin?: string
}

export function createSessionStore(
  config: ResolvedSessionStoreConfig,
  options?: CreateSessionStoreOptions
): SessionStore {
  switch (config.type) {
    case 'git':
      return new GitSessionStore(config, options)
    default:
      throw new Error(`Unsupported session store type "${config.type}". Supported types: git.`)
  }
}

export interface PurgeRemoteSessionsOptions {
  days?: number
  all?: boolean
  dryRun?: boolean
  now?: number
  configPath?: string
}

/**
 * Purges remote store sessions older than `days` (or all remote sessions when `all` is true).
 */
export async function purgeRemoteSessions(
  store: SessionStore,
  options: PurgeRemoteSessionsOptions = {}
): Promise<PurgeSessionsResult> {
  const dryRun = Boolean(options.dryRun)
  const all = Boolean(options.all)

  let cutoffDays: number | null = null
  let cutoffMs = Infinity

  if (!all) {
    if (options.days !== undefined && (!Number.isFinite(options.days) || options.days <= 0)) {
      throw new Error('Days must be a positive number.')
    }
    const resolvedDays = options.days ?? getSessionsConfig(undefined, options.configPath).retentionDays
    if (!Number.isFinite(resolvedDays) || resolvedDays <= 0) {
      return {
        purged: [],
        skippedActive: [],
        dryRun,
        cutoffDays: 0
      }
    }
    cutoffDays = resolvedDays
    const now = options.now ?? Date.now()
    cutoffMs = now - resolvedDays * 24 * 60 * 60 * 1000
  }

  const remoteSessions = await store.list()
  const targets = remoteSessions.filter(s => {
    if (all) return true
    const ts = Date.parse(s.updatedAt || s.createdAt)
    return !Number.isNaN(ts) && ts < cutoffMs
  })

  if (!dryRun) {
    for (const target of targets) {
      await store.delete(target.id)
    }
  }

  return {
    purged: targets.map(t => t.id),
    skippedActive: [],
    dryRun,
    cutoffDays
  }
}
