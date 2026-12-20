import { ResolvedSessionStoreConfig } from '../config'
import { SessionMeta } from './index'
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
