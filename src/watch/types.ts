export type WatchSeverity = 'info' | 'low' | 'medium' | 'high' | 'critical'

export type WatchCollectorId = 'ports' | 'auth' | 'persistence' | 'processes'

export interface PortEntry {
  proto: string
  address: string
  port: number
  process: string
}

export interface ProcessEntry {
  pid: number
  ppid?: number
  user?: string
  comm: string
  exePath?: string
  deletedExe?: boolean
  cmdline: string
}

export interface PersistenceEntry {
  kind: 'authorized_keys' | 'crontab' | 'systemd_user' | 'launch_agent' | 'shell_rc' | 'ssh_rc' | 'autostart' | 'hal_persistence'
  target: string
  hash: string
  summary: string
}

export interface WatchBaseline {
  updatedAt: string
  ports: PortEntry[]
  persistence: PersistenceEntry[]
  knownAuthIps: string[]
  lastAuthTimestamp?: string
}

export interface WatchEvent {
  id: string
  timestamp: string
  watcher: WatchCollectorId
  severity: WatchSeverity
  title: string
  details: string
  fingerprint: string
  evidence?: Record<string, unknown>
}

export interface WatchServiceStatus {
  running: boolean
  pid?: number
  startedAt?: string
  lastCycleAt?: string
  intervalSeconds: number
  notifyInShell: boolean
  watchers: WatchCollectorId[]
  logFile: string
  eventsFile: string
}

export interface WatchSweepResult {
  ranAt: string
  initializedBaseline: boolean
  watchersRun: WatchCollectorId[]
  events: WatchEvent[]
  notifiedCount: number
}
