import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
import * as YAML from 'yaml'
import chalk from 'chalk'
import {
  PersonalityConfig,
  ResolvedPersonality,
  resolvePersonality,
  isCommentaryLevel,
  isPersonalityPreset,
  clampTrait
} from './brain/personality'
import { ensureDefaultRecipes } from './recipes/defaults'

export interface PermissionsConfig {
  auto_run?: string[]
  autoRun?: string[]
  allowed_commands?: string[]
  allowedCommands?: string[]
  commands?: string[] | {
    auto_run?: string[]
    autoRun?: string[]
    allow?: string[]
    allowed_commands?: string[]
    [key: string]: unknown
  }
  [key: string]: unknown
}

export type CveSeverityLevel = 'low' | 'medium' | 'high' | 'critical'

export interface CveSecurityConfig {
  enabled?: boolean
  auto_start_service?: boolean
  autoStartService?: boolean
  interval_minutes?: number
  intervalMinutes?: number
  min_severity?: CveSeverityLevel
  minSeverity?: CveSeverityLevel
  scan_workspace?: boolean
  scanWorkspace?: boolean
  scan_toolchain?: boolean
  scanToolchain?: boolean
  scan_brew?: boolean
  scanBrew?: boolean
  notify?: boolean
  ignored_cves?: string[]
  ignoredCves?: string[]
  osv_scanner_path?: string
  osvScannerPath?: string
  [key: string]: unknown
}

export interface ResolvedCveSecurityConfig {
  enabled: boolean
  autoStartService: boolean
  intervalMinutes: number
  minSeverity: CveSeverityLevel
  scanWorkspace: boolean
  scanToolchain: boolean
  scanBrew: boolean
  notify: boolean
  ignoredCves: string[]
  osvScannerPath?: string
}

export interface WatchSecurityConfig {
  enabled?: boolean
  auto_start_service?: boolean
  autoStartService?: boolean
  interval_seconds?: number
  intervalSeconds?: number
  notify?: boolean
  notify_min_severity?: 'info' | 'low' | 'medium' | 'high' | 'critical'
  notifyMinSeverity?: 'info' | 'low' | 'medium' | 'high' | 'critical'
  log_retention_days?: number
  logRetentionDays?: number
  allowed_ports?: number[]
  allowedPorts?: number[]
  ignore_localhost?: boolean
  ignoreLocalhost?: boolean
  ignore_localhost_programs?: string[]
  ignoreLocalhostPrograms?: string[]
  ignored_port_programs?: string[]
  ignoredPortPrograms?: string[]
  ignore_ephemeral_udp?: boolean
  ignoreEphemeralUdp?: boolean
  ignore_ephemeral_localhost?: boolean
  ignoreEphemeralLocalhost?: boolean
  ignored_fingerprints?: string[]
  ignoredFingerprints?: string[]
  ignored_process_programs?: string[]
  ignoredProcessPrograms?: string[]
  watchers?: {
    ports?: boolean
    auth?: boolean
    persistence?: boolean
    processes?: boolean
  }
  [key: string]: unknown
}

export interface ResolvedWatchSecurityConfig {
  enabled: boolean
  autoStartService: boolean
  intervalSeconds: number
  notify: boolean
  notifyMinSeverity: 'info' | 'low' | 'medium' | 'high' | 'critical'
  logRetentionDays: number
  allowedPorts: number[]
  ignoreLocalhost: boolean
  ignoreLocalhostPrograms: string[]
  ignoredPortPrograms: string[]
  ignoreEphemeralUdp: boolean
  ignoreEphemeralLocalhost: boolean
  ignoredFingerprints: string[]
  ignoredProcessPrograms: string[]
  watchers: {
    ports: boolean
    auth: boolean
    persistence: boolean
    processes: boolean
  }
}

export type SigningMode = 'enforce' | 'warn'

export interface SigningSecurityConfig {
  enabled?: boolean
  mode?: SigningMode
  key_path?: string
  keyPath?: string
  public_key?: string
  publicKey?: string
  require_passphrase?: boolean
  requirePassphrase?: boolean
}

export interface ResolvedSigningSecurityConfig {
  enabled: boolean
  mode: SigningMode
  keyPath?: string
  publicKey?: string
  requirePassphrase: boolean
}

export interface SecurityConfig {
  enabled?: boolean
  alert_on_harmful?: boolean
  alertOnHarmful?: boolean
  detect_homoglyphs?: boolean
  detectHomoglyphs?: boolean
  detect_invisible?: boolean
  detectInvisible?: boolean
  detect_pastejacking?: boolean
  detectPastejacking?: boolean
  blocked_commands?: string[]
  blockedCommands?: string[]
  dangerous_patterns?: string[]
  dangerousPatterns?: string[]
  cve?: CveSecurityConfig
  watch?: WatchSecurityConfig
  signing?: SigningSecurityConfig
  [key: string]: unknown
}

export interface ResolvedSecurityConfig {
  enabled: boolean
  alertOnHarmful: boolean
  detectHomoglyphs: boolean
  detectInvisible: boolean
  detectPastejacking: boolean
  blockedCommands: string[]
  dangerousPatterns: string[]
}

const VALID_CVE_SEVERITIES = new Set<CveSeverityLevel>(['low', 'medium', 'high', 'critical'])

export function getCveSecurityConfig(config?: Config | SecurityConfig): ResolvedCveSecurityConfig {
  const sec: SecurityConfig = (config && 'security' in config ? ((config as Config).security || {}) : (config as SecurityConfig || {}))
  const cve: CveSecurityConfig = sec.cve || {}
  const enabled = sec.enabled !== false && cve.enabled !== false
  const autoStartService = cve.autoStartService !== false && cve.auto_start_service !== false
  const rawInterval = cve.intervalMinutes ?? cve.interval_minutes
  const intervalMinutes = typeof rawInterval === 'number' && Number.isFinite(rawInterval) && rawInterval > 0
    ? Math.floor(rawInterval)
    : 60
  const rawSeverity = (cve.minSeverity ?? cve.min_severity ?? 'high').toLowerCase() as CveSeverityLevel
  const minSeverity: CveSeverityLevel = VALID_CVE_SEVERITIES.has(rawSeverity) ? rawSeverity : 'high'
  const scanWorkspace = cve.scanWorkspace !== false && cve.scan_workspace !== false
  const scanToolchain = cve.scanToolchain !== false && cve.scan_toolchain !== false
  const scanBrew = cve.scanBrew !== false && cve.scan_brew !== false
  const notify = cve.notify !== false
  const ignoredList: string[] = []
  if (Array.isArray(cve.ignoredCves)) {
    ignoredList.push(...cve.ignoredCves)
  }
  if (Array.isArray(cve.ignored_cves)) {
    ignoredList.push(...cve.ignored_cves)
  }
  const rawScannerPath = (cve.osvScannerPath ?? cve.osv_scanner_path)
  const osvScannerPath = typeof rawScannerPath === 'string' && rawScannerPath.trim()
    ? rawScannerPath.trim()
    : undefined

  return {
    enabled,
    autoStartService,
    intervalMinutes,
    minSeverity,
    scanWorkspace,
    scanToolchain,
    scanBrew,
    notify,
    ignoredCves: [...new Set(ignoredList.map(s => s.trim()).filter(Boolean))],
    ...(osvScannerPath ? { osvScannerPath } : {})
  }
}

const VALID_WATCH_SEVERITIES = new Set<ResolvedWatchSecurityConfig['notifyMinSeverity']>(['info', 'low', 'medium', 'high', 'critical'])

const DEFAULT_IGNORE_LOCALHOST_PROGRAMS = [
  'node',
  'node-MainThread',
  'agy',
  'claude',
  'codex',
  'gemini',
  'code',
  'ollama',
  'hal',
  'ssh',
  'sshd',
  'docker',
  'containerd',
  'postgres',
  'redis-server'
]

function resolveWatchStringList(primary?: unknown, secondary?: unknown): string[] {
  const out: string[] = []
  if (Array.isArray(primary)) out.push(...primary.map(s => String(s).trim()).filter(Boolean))
  if (Array.isArray(secondary)) out.push(...secondary.map(s => String(s).trim()).filter(Boolean))
  return [...new Set(out)]
}

function resolveWatchBool(primary: unknown, secondary: unknown, defaultValue: boolean): boolean {
  if (typeof primary === 'boolean') return primary
  if (typeof secondary === 'boolean') return secondary
  return defaultValue
}

export function getWatchSecurityConfig(config?: Config | SecurityConfig): ResolvedWatchSecurityConfig {
  const sec: SecurityConfig = (config && 'security' in config ? ((config as Config).security || {}) : (config as SecurityConfig || {}))
  const watch: WatchSecurityConfig = sec.watch || {}
  const enabled = sec.enabled !== false && watch.enabled !== false
  const autoStartService = resolveWatchBool(watch.autoStartService, watch.auto_start_service, true)
  const rawInterval = watch.intervalSeconds ?? watch.interval_seconds
  const intervalSeconds = typeof rawInterval === 'number' && Number.isFinite(rawInterval) && rawInterval > 0
    ? Math.floor(rawInterval)
    : 30
  const notify = watch.notify !== false
  const rawSeverity = (watch.notifyMinSeverity ?? watch.notify_min_severity ?? 'medium').toLowerCase() as ResolvedWatchSecurityConfig['notifyMinSeverity']
  const notifyMinSeverity = VALID_WATCH_SEVERITIES.has(rawSeverity) ? rawSeverity : 'medium'
  const rawRetention = watch.logRetentionDays ?? watch.log_retention_days
  const logRetentionDays = typeof rawRetention === 'number' && Number.isFinite(rawRetention) && rawRetention > 0
    ? Math.floor(rawRetention)
    : 14

  const allowedPorts = [...new Set(
    [...(Array.isArray(watch.allowedPorts) ? watch.allowedPorts : []), ...(Array.isArray(watch.allowed_ports) ? watch.allowed_ports : [])]
      .filter((p): p is number => typeof p === 'number' && Number.isInteger(p) && p > 0 && p <= 65535)
  )]

  const ignoreLocalhost = resolveWatchBool(watch.ignoreLocalhost, watch.ignore_localhost, false)
  const hasCustomLocalPrograms = Array.isArray(watch.ignoreLocalhostPrograms) || Array.isArray(watch.ignore_localhost_programs)
  const ignoreLocalhostPrograms = hasCustomLocalPrograms
    ? resolveWatchStringList(watch.ignoreLocalhostPrograms, watch.ignore_localhost_programs)
    : [...DEFAULT_IGNORE_LOCALHOST_PROGRAMS]

  const ignoredPortPrograms = resolveWatchStringList(watch.ignoredPortPrograms, watch.ignored_port_programs)
  const ignoreEphemeralUdp = resolveWatchBool(watch.ignoreEphemeralUdp, watch.ignore_ephemeral_udp, true)
  const ignoreEphemeralLocalhost = resolveWatchBool(watch.ignoreEphemeralLocalhost, watch.ignore_ephemeral_localhost, true)
  const ignoredFingerprints = resolveWatchStringList(watch.ignoredFingerprints, watch.ignored_fingerprints)
  const ignoredProcessPrograms = resolveWatchStringList(watch.ignoredProcessPrograms, watch.ignored_process_programs)

  const watchersCfg = watch.watchers || {}
  return {
    enabled,
    autoStartService,
    intervalSeconds,
    notify,
    notifyMinSeverity,
    logRetentionDays,
    allowedPorts,
    ignoreLocalhost,
    ignoreLocalhostPrograms,
    ignoredPortPrograms,
    ignoreEphemeralUdp,
    ignoreEphemeralLocalhost,
    ignoredFingerprints,
    ignoredProcessPrograms,
    watchers: {
      ports: watchersCfg.ports !== false,
      auth: watchersCfg.auth !== false,
      persistence: watchersCfg.persistence !== false,
      processes: watchersCfg.processes !== false
    }
  }
}

export function getSigningSecurityConfig(config?: Config | SecurityConfig): ResolvedSigningSecurityConfig {
  const sec: SecurityConfig = (config && 'security' in config ? ((config as Config).security || {}) : (config as SecurityConfig || {}))
  const signing: SigningSecurityConfig = sec.signing || {}
  const enabled = signing.enabled === true
  const rawMode = typeof signing.mode === 'string' ? signing.mode.trim().toLowerCase() : 'enforce'
  const mode: SigningMode = rawMode === 'warn' ? 'warn' : 'enforce'
  const rawKeyPath = signing.keyPath ?? signing.key_path
  const keyPath = typeof rawKeyPath === 'string' && rawKeyPath.trim() ? rawKeyPath.trim() : undefined
  const rawPublicKey = signing.publicKey ?? signing.public_key
  const publicKey = typeof rawPublicKey === 'string' && rawPublicKey.trim() ? rawPublicKey.trim() : undefined
  const requirePassphrase = signing.requirePassphrase !== false && signing.require_passphrase !== false

  return {
    enabled,
    mode,
    ...(keyPath ? { keyPath } : {}),
    ...(publicKey ? { publicKey } : {}),
    requirePassphrase
  }
}

export function getSecurityConfig(config?: Config | SecurityConfig): ResolvedSecurityConfig {
  const sec: SecurityConfig = (config && 'security' in config ? ((config as Config).security || {}) : (config as SecurityConfig || {}))
  const enabled = sec.enabled !== false
  const alertOnHarmful = sec.alertOnHarmful !== false && sec.alert_on_harmful !== false
  const detectHomoglyphs = sec.detectHomoglyphs !== false && sec.detect_homoglyphs !== false
  const detectInvisible = sec.detectInvisible !== false && sec.detect_invisible !== false
  const detectPastejacking = sec.detectPastejacking !== false && sec.detect_pastejacking !== false
  const blockedList: string[] = []
  const patternList: string[] = []

  if (Array.isArray(sec.blockedCommands)) {
    blockedList.push(...sec.blockedCommands)
  }
  if (Array.isArray(sec.blocked_commands)) {
    blockedList.push(...sec.blocked_commands)
  }

  if (Array.isArray(sec.dangerousPatterns)) {
    patternList.push(...sec.dangerousPatterns)
  }
  if (Array.isArray(sec.dangerous_patterns)) {
    patternList.push(...sec.dangerous_patterns)
  }

  return {
    enabled,
    alertOnHarmful,
    detectHomoglyphs,
    detectInvisible,
    detectPastejacking,
    blockedCommands: [...new Set(blockedList.map(s => s.trim()).filter(Boolean))],
    dangerousPatterns: [...new Set(patternList.map(s => s.trim()).filter(Boolean))]
  }
}

export interface DiagnosticsConfig {
  enabled?: boolean
  auto_diagnose?: boolean
  autoDiagnose?: boolean
  shortcut?: string | string[]
  [key: string]: unknown
}

export interface ResolvedDiagnosticsConfig {
  enabled: boolean
  autoDiagnose: boolean
  shortcut?: string | string[]
}

export function getDiagnosticsConfig(config?: Config | DiagnosticsConfig): ResolvedDiagnosticsConfig {
  const diag: DiagnosticsConfig = (config && 'diagnostics' in config ? ((config as Config).diagnostics || {}) : (config as DiagnosticsConfig || {}))
  const enabled = diag.enabled !== false
  const autoDiagnose = diag.autoDiagnose !== false && diag.auto_diagnose !== false
  const shortcut = diag.shortcut !== undefined ? diag.shortcut : 'none'

  return {
    enabled,
    autoDiagnose,
    shortcut
  }
}

export interface RoutinesConfig {
  log_retention_days?: number
  logRetentionDays?: number
  [key: string]: unknown
}

export interface ResolvedRoutinesConfig {
  logRetentionDays: number
}

export function getRoutinesConfig(config?: Config | RoutinesConfig): ResolvedRoutinesConfig {
  const routines: RoutinesConfig = (config && 'routines' in config ? ((config as Config).routines || {}) : (config as RoutinesConfig || {}))
  let retention = routines.logRetentionDays ?? routines.log_retention_days
  if (typeof retention !== 'number' || isNaN(retention) || retention < 0) {
    retention = 7
  }
  return {
    logRetentionDays: retention
  }
}

export interface MessagesConfig {
  retention_hours?: number
  retentionHours?: number
  [key: string]: unknown
}

export interface ResolvedMessagesConfig {
  retentionHours: number
}

export function getMessagesConfig(config?: Config | MessagesConfig): ResolvedMessagesConfig {
  const messages: MessagesConfig = (config && 'messages' in config ? ((config as Config).messages || {}) : (config as MessagesConfig || {}))
  let retention = messages.retentionHours ?? messages.retention_hours
  if (typeof retention !== 'number' || !Number.isFinite(retention) || retention < 0) {
    retention = 24
  }
  return {
    retentionHours: retention
  }
}

export interface SessionStoreConfig {
  type?: string
  url?: string
  branch?: string
  path?: string
  identity_file?: string
  identityFile?: string
  public_key?: string
  publicKey?: string
  ssh_options?: string[]
  sshOptions?: string[]
  [key: string]: unknown
}

export interface ResolvedSessionStoreConfig {
  type: string
  url: string
  branch: string
  cachePath?: string
  identityFile?: string
  publicKey?: string
  sshOptions: string[]
}

export interface SessionsConfig {
  restore_apps?: boolean
  restoreApps?: boolean
  restore_programs?: string[]
  restorePrograms?: string[]
  restore_commands?: Record<string, string>
  restoreCommands?: Record<string, string>
  checkpoint_interval_seconds?: number
  checkpointIntervalSeconds?: number
  vim_session_interval_seconds?: number
  vimSessionIntervalSeconds?: number
  vim_restore_swap?: boolean
  vimRestoreSwap?: boolean
  retention_days?: number
  retentionDays?: number
  store?: SessionStoreConfig
  [key: string]: unknown
}

export interface ResolvedSessionsConfig {
  restoreApps: boolean
  restorePrograms: string[]
  restoreCommands: Record<string, string>
  checkpointIntervalSeconds: number
  vimSessionIntervalSeconds: number
  vimRestoreSwap: boolean
  retentionDays: number
  store?: ResolvedSessionStoreConfig
}

const DEFAULT_SESSION_CHECKPOINT_INTERVAL_SECONDS = 15
const DEFAULT_VIM_SESSION_INTERVAL_SECONDS = 15
const DEFAULT_SESSION_RETENTION_DAYS = 7
const DEFAULT_SESSION_STORE_TYPE = 'git'
const DEFAULT_SESSION_STORE_BRANCH = 'main'

export const DEFAULT_RESTORE_PROGRAMS: readonly string[] = [
  'agy',
  'claude',
  'codex',
  'gemini',
  'vim',
  'nvim',
  'vi',
  'nano',
  'emacs',
  'hx',
  'helix',
  'ssh',
  'mosh',
  'htop',
  'top',
  'btop',
  'less',
  'more',
  'man',
  'tail',
  'watch',
  'lazygit',
  'tig',
  'k9s',
  'ranger',
  'yazi',
  'lf',
  'mc',
  'ncdu',
  'psql',
  'mysql',
  'sqlite3',
  'redis-cli',
  'mongosh',
  'python',
  'python3',
  'ipython',
  'node',
  'irb',
  'ghci',
  'tmux',
  'screen'
]

export function getSessionStoreConfig(config?: Config | SessionsConfig): ResolvedSessionStoreConfig | null {
  const isRootConfig = Boolean(config && (
    'sessions' in config ||
    'tabs' in config ||
    'shortcut' in config ||
    'model' in config
  ))
  const sessions: SessionsConfig = isRootConfig
    ? ((config as Config).sessions || {})
    : ((config as SessionsConfig) || {})
  const raw = sessions.store
  const rawUrl = raw && typeof raw.url === 'string' ? raw.url.trim() : ''
  const rawType = raw && typeof raw.type === 'string' ? raw.type.trim().toLowerCase() : DEFAULT_SESSION_STORE_TYPE
  const rawBranch = raw && typeof raw.branch === 'string' ? raw.branch.trim() : ''
  const rawPath = raw && typeof raw.path === 'string' ? raw.path.trim() : ''
  const rawIdentity = raw && typeof raw.identityFile === 'string'
    ? raw.identityFile
    : (raw && typeof raw.identity_file === 'string' ? raw.identity_file : '')
  const rawPublicKey = raw && typeof raw.publicKey === 'string'
    ? raw.publicKey
    : (raw && typeof raw.public_key === 'string' ? raw.public_key : '')
  const rawSshOptions = raw && Array.isArray(raw.sshOptions)
    ? raw.sshOptions
    : (raw && Array.isArray(raw.ssh_options) ? raw.ssh_options : [])
  const sshOptions = rawSshOptions
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map(item => item.trim())

  if (!raw || typeof raw !== 'object' || !rawUrl) {
    return null
  }

  return {
    type: rawType || DEFAULT_SESSION_STORE_TYPE,
    url: rawUrl,
    branch: rawBranch || DEFAULT_SESSION_STORE_BRANCH,
    ...(rawPath ? { cachePath: expandHomePath(rawPath) } : {}),
    ...(rawIdentity.trim() ? { identityFile: expandHomePath(rawIdentity) } : {}),
    ...(rawPublicKey.trim() ? { publicKey: expandHomePath(rawPublicKey) } : {}),
    sshOptions
  }
}

export function getSessionsConfig(config?: Config | SessionsConfig): ResolvedSessionsConfig {
  const isRootConfig = Boolean(config && (
    'sessions' in config ||
    'tabs' in config ||
    'shortcut' in config ||
    'model' in config
  ))
  const sessions: SessionsConfig = isRootConfig
    ? ((config as Config).sessions || {})
    : ((config as SessionsConfig) || {})
  const restoreApps = sessions.restoreApps !== false && sessions.restore_apps !== false
  const hasSnakePrograms = Object.prototype.hasOwnProperty.call(sessions, 'restore_programs')
  const hasCamelPrograms = Object.prototype.hasOwnProperty.call(sessions, 'restorePrograms')
  const rawPrograms: string[] = (hasSnakePrograms || hasCamelPrograms)
    ? [
      ...(Array.isArray(sessions.restore_programs) ? sessions.restore_programs : []),
      ...(Array.isArray(sessions.restorePrograms) ? sessions.restorePrograms : [])
    ]
    : [...DEFAULT_RESTORE_PROGRAMS]
  const restorePrograms = [...new Set(
    rawPrograms
      .filter((entry): entry is string => typeof entry === 'string')
      .map(entry => entry.trim().toLowerCase())
      .filter(Boolean)
  )]
  const restoreCommands: Record<string, string> = {}
  const commandSources = [sessions.restore_commands, sessions.restoreCommands]

  for (const source of commandSources) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) continue
    for (const [program, command] of Object.entries(source)) {
      if (typeof command !== 'string') continue
      const normalizedProgram = program.trim().toLowerCase()
      const trimmedCommand = command.trim()
      if (normalizedProgram && trimmedCommand) {
        restoreCommands[normalizedProgram] = trimmedCommand
      }
    }
  }

  const rawCheckpointInterval = sessions.checkpointIntervalSeconds ?? sessions.checkpoint_interval_seconds
  const checkpointIntervalSeconds = (typeof rawCheckpointInterval === 'number' && !isNaN(rawCheckpointInterval) && rawCheckpointInterval >= 0)
    ? rawCheckpointInterval
    : DEFAULT_SESSION_CHECKPOINT_INTERVAL_SECONDS
  const rawVimInterval = sessions.vimSessionIntervalSeconds ?? sessions.vim_session_interval_seconds
  const vimSessionIntervalSeconds = (typeof rawVimInterval === 'number' && !isNaN(rawVimInterval) && rawVimInterval >= 0)
    ? rawVimInterval
    : DEFAULT_VIM_SESSION_INTERVAL_SECONDS
  const vimRestoreSwap = sessions.vimRestoreSwap !== false && sessions.vim_restore_swap !== false
  const rawRetentionDays = sessions.retentionDays ?? sessions.retention_days
  const retentionDays = (typeof rawRetentionDays === 'number' && !isNaN(rawRetentionDays) && rawRetentionDays >= 0)
    ? rawRetentionDays
    : DEFAULT_SESSION_RETENTION_DAYS
  const store = getSessionStoreConfig(sessions)

  return {
    restoreApps,
    restorePrograms,
    restoreCommands,
    checkpointIntervalSeconds,
    vimSessionIntervalSeconds,
    vimRestoreSwap,
    retentionDays,
    ...(store ? { store } : {})
  }
}

export type StatusBarPosition = 'top' | 'bottom'
export type ScrollMode = 'managed' | 'native'
export type ChatDialogMode = 'push' | 'overlap'

interface StatusBarConfig {
  position?: StatusBarPosition
}

export type TabModifier = 'ctrl' | 'alt' | 'cmd' | 'meta'

interface TabShortcutsConfig {
  new?: string | string[]
  next?: string | string[]
  prev?: string | string[]
  previous?: string | string[]
  close?: string | string[]
}

export interface TabsConfig {
  modifier?: string | string[]
  modifiers?: string | string[]
  shortcuts?: TabShortcutsConfig
  [key: string]: unknown
}

interface ResolvedTabShortcut {
  modifiers: TabModifier[]
  key: string
}

export interface ResolvedTabsConfig {
  modifiers: TabModifier[]
  shortcuts: {
    new: ResolvedTabShortcut | null
    next: ResolvedTabShortcut | null
    prev: ResolvedTabShortcut | null
    close: ResolvedTabShortcut | null
  }
}

interface OllamaConfig {
  host?: string
  base_url?: string
  baseUrl?: string
}

export interface RemoteProfileConfig {
  host?: string
  user?: string
  port?: number | string
  identity_file?: string
  identityFile?: string
  hal_bin?: string
  halBin?: string
  config?: string
  ssh_options?: string[]
  sshOptions?: string[]
  [key: string]: unknown
}

export interface ResolvedRemoteProfile {
  name?: string
  host: string
  port?: number
  identityFile?: string
  halBin: string
  config?: string
  sshOptions: string[]
}

function expandHomePath(filePath: string): string {
  const trimmed = filePath.trim()
  if (trimmed === '~') {
    return os.homedir()
  }
  if (trimmed.startsWith('~/')) {
    return path.join(os.homedir(), trimmed.slice(2))
  }
  return trimmed
}

function normalizeRemotePort(raw?: number | string): number | undefined {
  if (raw === undefined || raw === null || raw === '') {
    return undefined
  }
  const parsed = typeof raw === 'number' ? raw : parseInt(String(raw).trim(), 10)
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    return undefined
  }
  return parsed
}

function normalizeRemoteProfile(name: string | undefined, raw: RemoteProfileConfig): ResolvedRemoteProfile | null {
  const rawHost = typeof raw.host === 'string' ? raw.host.trim() : ''
  if (!rawHost) {
    return null
  }
  const rawUser = typeof raw.user === 'string' ? raw.user.trim() : ''
  const host = rawUser && !rawHost.includes('@') ? `${rawUser}@${rawHost}` : rawHost
  const port = normalizeRemotePort(raw.port)
  const rawIdentity = typeof raw.identityFile === 'string'
    ? raw.identityFile
    : (typeof raw.identity_file === 'string' ? raw.identity_file : '')
  const identityFile = rawIdentity.trim() ? expandHomePath(rawIdentity) : undefined
  const rawHalBin = typeof raw.halBin === 'string'
    ? raw.halBin
    : (typeof raw.hal_bin === 'string' ? raw.hal_bin : '')
  const halBin = rawHalBin.trim() || 'hal'
  const remoteConfig = typeof raw.config === 'string' && raw.config.trim() ? raw.config.trim() : undefined
  const rawSshOptions = Array.isArray(raw.sshOptions)
    ? raw.sshOptions
    : (Array.isArray(raw.ssh_options) ? raw.ssh_options : [])
  const sshOptions = rawSshOptions
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim())

  return {
    ...(name ? { name } : {}),
    host,
    ...(port !== undefined ? { port } : {}),
    ...(identityFile ? { identityFile } : {}),
    halBin,
    ...(remoteConfig ? { config: remoteConfig } : {}),
    sshOptions
  }
}

export function getRemotesConfig(config?: Config | Record<string, RemoteProfileConfig>): Record<string, ResolvedRemoteProfile> {
  const source: Record<string, RemoteProfileConfig> = (
    config && 'remotes' in config
      ? ((config as Config).remotes || {})
      : ((config as Record<string, RemoteProfileConfig>) || {})
  )
  const resolved: Record<string, ResolvedRemoteProfile> = {}

  for (const [name, entry] of Object.entries(source)) {
    const trimmedName = name.trim()
    if (!trimmedName || !entry || typeof entry !== 'object') {
      continue
    }
    const normalized = normalizeRemoteProfile(trimmedName, entry)
    if (normalized) {
      resolved[trimmedName] = normalized
    }
  }

  return resolved
}

export function resolveRemoteTarget(target: string, config?: Config): ResolvedRemoteProfile {
  const trimmed = target.trim()
  if (!trimmed) {
    throw new Error('Remote target cannot be empty.')
  }

  const remotes = getRemotesConfig(config)
  if (remotes[trimmed]) {
    return remotes[trimmed]
  }

  if (trimmed.startsWith('ssh://')) {
    const parsed = new URL(trimmed)
    const userPrefix = parsed.username ? `${decodeURIComponent(parsed.username)}@` : ''
    const host = `${userPrefix}${parsed.hostname}`
    const port = normalizeRemotePort(parsed.port)
    if (!parsed.hostname) {
      throw new Error(`Invalid SSH remote target "${target}".`)
    }
    return {
      host,
      ...(port !== undefined ? { port } : {}),
      halBin: 'hal',
      sshOptions: []
    }
  }

  return {
    host: trimmed,
    halBin: 'hal',
    sshOptions: []
  }
}

export interface Config {
  model?: string
  ollama_host?: string
  ollamaHost?: string
  ollama?: OllamaConfig
  showThinking?: boolean
  shortcut?: string | string[]
  shortcut_modifiers?: string | string[]
  shortcutModifiers?: string | string[]
  status_bar_position?: StatusBarPosition
  statusBarPosition?: StatusBarPosition
  status_bar?: StatusBarConfig
  statusBar?: StatusBarConfig
  scroll_mode?: ScrollMode
  scrollMode?: ScrollMode
  chat_dialog_mode?: ChatDialogMode
  chatDialogMode?: ChatDialogMode
  tab_modifier?: string | string[]
  tabModifier?: string | string[]
  tabs?: TabsConfig
  hide_for_apps?: string[]
  hideForApps?: string[]
  permissions?: PermissionsConfig
  security?: SecurityConfig
  diagnostics?: DiagnosticsConfig
  routines?: RoutinesConfig
  messages?: MessagesConfig
  sessions?: SessionsConfig
  remotes?: Record<string, RemoteProfileConfig>
  personality?: PersonalityConfig
}

const DEFAULT_TAB_MODIFIER: TabModifier = 'ctrl'

function normalizeTabModifier(value: string): TabModifier | null {
  const normalized = value.trim().toLowerCase()
  if (normalized === 'ctrl' || normalized === 'control') return 'ctrl'
  if (normalized === 'alt' || normalized === 'option' || normalized === 'opt') return 'alt'
  if (normalized === 'cmd' || normalized === 'command' || normalized === 'super') return 'cmd'
  if (normalized === 'meta') return 'meta'
  return null
}

function parseTabModifiers(raw?: string | string[]): TabModifier[] {
  if (raw === undefined || raw === null) {
    return [DEFAULT_TAB_MODIFIER]
  }
  const values = Array.isArray(raw) ? raw : [raw]
  const parsed: TabModifier[] = []
  let explicitlyDisabled = false

  if (values.length === 0) {
    return []
  }

  for (const item of values) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim().toLowerCase()
    if (trimmed === 'none' || trimmed === 'disabled' || trimmed === 'off') {
      explicitlyDisabled = true
      continue
    }
    const mod = normalizeTabModifier(trimmed)
    if (mod && !parsed.includes(mod)) {
      parsed.push(mod)
    }
  }

  if (parsed.length > 0) {
    return parsed
  }
  return explicitlyDisabled ? [] : [DEFAULT_TAB_MODIFIER]
}

function parseTabActionShortcut(
  raw: string | string[] | undefined,
  defaultKey: string,
  defaultModifiers: TabModifier[]
): ResolvedTabShortcut | null {
  if (raw === undefined || raw === null) {
    return defaultModifiers.length > 0 ? { modifiers: [...defaultModifiers], key: defaultKey } : null
  }
  const items = Array.isArray(raw) ? raw : [raw]
  if (items.length === 0) {
    return null
  }
  const modifiers: TabModifier[] = []
  let resolvedKey: string | null = null
  let explicitlyDisabled = false

  for (const item of items) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim().toLowerCase()
    if (!trimmed || trimmed === 'none' || trimmed === 'disabled' || trimmed === 'off') {
      explicitlyDisabled = true
      continue
    }
    const plusIdx = trimmed.lastIndexOf('+')
    if (plusIdx > 0 && plusIdx < trimmed.length - 1) {
      const mod = normalizeTabModifier(trimmed.slice(0, plusIdx))
      const key = trimmed.slice(plusIdx + 1).trim()
      if (mod && key.length === 1) {
        if (!resolvedKey) {
          resolvedKey = key
        }
        if (key === resolvedKey && !modifiers.includes(mod)) {
          modifiers.push(mod)
        }
      }
    }
  }

  if (resolvedKey && modifiers.length > 0) {
    return { modifiers, key: resolvedKey }
  }
  if (explicitlyDisabled) {
    return null
  }
  return defaultModifiers.length > 0 ? { modifiers: [...defaultModifiers], key: defaultKey } : null
}

export function getShortcutModifiers(config?: Config): TabModifier[] {
  const raw = config?.shortcutModifiers ?? config?.shortcut_modifiers
  return parseTabModifiers(raw)
}

export function expandShortcutBindings(
  shortcut?: string | string[],
  modifiers?: TabModifier[]
): string[] {
  if (shortcut === undefined || shortcut === null) {
    return []
  }
  const items = Array.isArray(shortcut) ? shortcut : [shortcut]
  const bindings: string[] = []

  for (const item of items) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim().toLowerCase()
    if (!trimmed || trimmed === 'none' || trimmed === 'disabled' || trimmed === 'off') {
      continue
    }
    const plusIdx = trimmed.lastIndexOf('+')
    if (plusIdx === -1 || plusIdx >= trimmed.length - 1) {
      continue
    }
    const modRaw = trimmed.slice(0, plusIdx)
    const keyPart = trimmed.slice(plusIdx + 1).trim()
    const key = keyPart === '@' ? 'space' : keyPart
    const mod = normalizeTabModifier(modRaw)
    if (!mod || !key) {
      continue
    }
    const targetModifiers = (
      !Array.isArray(shortcut) &&
      modifiers &&
      modifiers.length > 0 &&
      mod === DEFAULT_TAB_MODIFIER
    )
      ? modifiers
      : [mod]

    for (const targetMod of targetModifiers) {
      const normalized = `${targetMod}+${key}`
      if (!bindings.includes(normalized)) {
        bindings.push(normalized)
      }
    }
  }

  return bindings
}

const KEY_ALT_MASK = 2
const KEY_CTRL_MASK = 4
const KEY_SUPER_MASK = 8
const KEY_META_MASK = 32
const KEY_IGNORED_MODIFIER_BITS = 1 | 64 | 128

function decodeProtocolModifier(modifier: number): TabModifier | null {
  if (modifier <= 1) return null
  const bits = (modifier - 1) & ~KEY_IGNORED_MODIFIER_BITS
  if (bits === KEY_CTRL_MASK) return 'ctrl'
  if (bits === KEY_ALT_MASK) return 'alt'
  if (bits === KEY_SUPER_MASK) return 'cmd'
  if (bits === KEY_META_MASK) return 'meta'
  return null
}

function decodeCodepointKey(code: number): string | null {
  if (code >= 65 && code <= 90) {
    return String.fromCharCode(code + 32)
  }
  if (code >= 32 && code <= 126) {
    return String.fromCharCode(code)
  }
  return null
}

export function decodeKeyInput(chunk: string): { modifier: TabModifier; key: string } | null {
  // eslint-disable-next-line no-control-regex
  const kittyMatch = chunk.match(/^\x1b\[(\d+)(?::\d*)*;(\d+)(?::(\d+))?u$/)
  // eslint-disable-next-line no-control-regex
  const modOtherMatch = chunk.match(/^\x1b\[27;(\d+);(\d+)~$/)

  if (chunk.length === 1) {
    const code = chunk.charCodeAt(0)
    if (code === 0) {
      return { modifier: 'ctrl', key: ' ' }
    }
    if (code >= 1 && code <= 26) {
      return { modifier: 'ctrl', key: String.fromCharCode(code + 96) }
    }
  }

  if (chunk.length === 2 && chunk[0] === '\x1b') {
    return { modifier: 'alt', key: chunk[1].toLowerCase() }
  }

  if (kittyMatch) {
    const code = parseInt(kittyMatch[1], 10)
    const modifier = parseInt(kittyMatch[2], 10)
    const event = kittyMatch[3]
    const decodedModifier = decodeProtocolModifier(modifier)
    const decodedKey = decodeCodepointKey(code)
    if (event === '3' || !decodedModifier || !decodedKey) {
      return null
    }
    return { modifier: decodedModifier, key: decodedKey }
  }

  if (modOtherMatch) {
    const modifier = parseInt(modOtherMatch[1], 10)
    const code = parseInt(modOtherMatch[2], 10)
    const decodedModifier = decodeProtocolModifier(modifier)
    const decodedKey = decodeCodepointKey(code)
    if (!decodedModifier || !decodedKey) {
      return null
    }
    return { modifier: decodedModifier, key: decodedKey }
  }

  return null
}

export function matchesShortcutInput(chunk: string, bindings: string[]): boolean {
  if (bindings.length === 0) {
    return false
  }
  const decoded = decodeKeyInput(chunk)
  if (!decoded) {
    return false
  }
  const normalizedKey = decoded.key === ' ' ? 'space' : decoded.key
  const candidate = `${decoded.modifier}+${normalizedKey}`
  return bindings.includes(candidate)
}

export function getTabsConfig(config?: Config | TabsConfig): ResolvedTabsConfig {
  const isRootConfig = Boolean(config && (
    'tabs' in config ||
    'tabModifier' in config ||
    'tab_modifier' in config ||
    'shortcut' in config ||
    'shortcutModifiers' in config ||
    'shortcut_modifiers' in config ||
    'model' in config
  ))
  const tabs: TabsConfig = isRootConfig
    ? ((config as Config).tabs || {})
    : ((config as TabsConfig) || {})
  const rawModifiers = tabs.modifier ??
    tabs.modifiers ??
    (isRootConfig
      ? ((config as Config).tabModifier ??
        (config as Config).tab_modifier ??
        (config as Config).shortcutModifiers ??
        (config as Config).shortcut_modifiers)
      : undefined)
  const modifiers = parseTabModifiers(rawModifiers)
  const shortcuts = tabs.shortcuts || {}

  return {
    modifiers,
    shortcuts: {
      new: parseTabActionShortcut(shortcuts.new, 't', modifiers),
      next: parseTabActionShortcut(shortcuts.next, 'n', modifiers),
      prev: parseTabActionShortcut(shortcuts.prev ?? shortcuts.previous, 'p', modifiers),
      close: parseTabActionShortcut(shortcuts.close, 'w', modifiers)
    }
  }
}

const TAB_MODIFIER_DISPLAY: Record<TabModifier, string> = {
  ctrl: 'Ctrl',
  alt: 'Alt',
  cmd: 'Cmd',
  meta: 'Meta'
}

function formatShortcutString(shortcut?: string): string {
  if (!shortcut || shortcut.trim().toLowerCase() === 'none') {
    return 'disabled'
  }
  return shortcut
    .trim()
    .split('+')
    .map(part => {
      const lower = part.trim().toLowerCase()
      const normalized = normalizeTabModifier(lower)
      if (normalized) return TAB_MODIFIER_DISPLAY[normalized]
      if (lower === 'space') return 'Space'
      return lower.length === 1 ? lower.toUpperCase() : part.trim()
    })
    .join('+')
}

function formatResolvedTabShortcut(shortcut: ResolvedTabShortcut | null): string {
  if (!shortcut || shortcut.modifiers.length === 0) {
    return 'disabled'
  }
  const keyLabel = shortcut.key.length === 1 ? shortcut.key.toUpperCase() : shortcut.key
  return shortcut.modifiers.map(mod => `${TAB_MODIFIER_DISPLAY[mod]}+${keyLabel}`).join(' / ')
}

export function formatShortcutsMenu(options: {
  shortcut?: string | string[]
  diagnosticsShortcut?: string | string[]
  shortcutModifiers?: TabModifier[]
  tabsConfig: ResolvedTabsConfig
  configPath?: string
}): string {
  const { shortcut, diagnosticsShortcut, shortcutModifiers, tabsConfig, configPath } = options
  const expandedChat = expandShortcutBindings(shortcut, shortcutModifiers)
  const chatShortcutLabel = expandedChat.length > 0
    ? expandedChat.map(formatShortcutString).join(' / ')
    : 'disabled'
  const expandedDiag = expandShortcutBindings(diagnosticsShortcut, shortcutModifiers)
  const diagShortcutLabel = expandedDiag.length > 0
    ? expandedDiag.map(formatShortcutString).join(' / ')
    : null
  const modifierSummary = tabsConfig.modifiers.length > 0
    ? tabsConfig.modifiers.join(', ')
    : 'none'
  const switchLabel = tabsConfig.modifiers.length > 0
    ? tabsConfig.modifiers.map(mod => `${TAB_MODIFIER_DISPLAY[mod]}+1..9`).join(' / ')
    : 'disabled'
  const lines: string[] = [
    'Keyboard shortcuts:',
    '',
    'Chat & Navigation:',
    `  ${chatShortcutLabel} - Open/close Hal chat`,
    '  Esc - Close chat or cancel',
    '  Tab / Ctrl+Enter - Accept suggested fix',
    '  Up/Down - Cycle previous prompts',
    '  PgUp/PgDn - Scroll chat history'
  ]

  if (diagShortcutLabel) {
    lines.push(`  ${diagShortcutLabel} - Diagnose last failed command`)
  }

  lines.push(
    '',
    `Tabs (modifier: ${modifierSummary}):`,
    `  ${formatResolvedTabShortcut(tabsConfig.shortcuts.new)} - New tab`,
    `  ${formatResolvedTabShortcut(tabsConfig.shortcuts.next)} - Next tab`,
    `  ${formatResolvedTabShortcut(tabsConfig.shortcuts.prev)} - Previous tab`,
    `  ${formatResolvedTabShortcut(tabsConfig.shortcuts.close)} - Close current tab`,
    `  ${switchLabel} - Switch to tab 1-9`,
    '',
    `Config: ${configPath || getConfigPath()} (shortcut, tabs.modifier, tabs.shortcuts)`
  )

  return lines.join('\n')
}

export function getOllamaHost(config?: Config): string | undefined {
  const raw = config?.ollamaHost ??
    config?.ollama_host ??
    config?.ollama?.baseUrl ??
    config?.ollama?.base_url ??
    config?.ollama?.host
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (trimmed) {
      return trimmed
    }
  }
  return undefined
}

const DEFAULT_STATUS_BAR_POSITION: StatusBarPosition = 'bottom'

export function getStatusBarPosition(config?: Config): StatusBarPosition {
  const raw = config?.statusBarPosition ??
    config?.status_bar_position ??
    config?.statusBar?.position ??
    config?.status_bar?.position
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase()
    if (normalized === 'top' || normalized === 'bottom') {
      return normalized
    }
  }
  return DEFAULT_STATUS_BAR_POSITION
}

const DEFAULT_SCROLL_MODE: ScrollMode = 'managed'
const DEFAULT_CHAT_DIALOG_MODE: ChatDialogMode = 'push'

export function getScrollMode(config?: Config): ScrollMode {
  const raw = config?.scrollMode ?? config?.scroll_mode
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase()
    if (normalized === 'managed' || normalized === 'native') {
      return normalized
    }
  }
  return DEFAULT_SCROLL_MODE
}

export function getChatDialogMode(config?: Config): ChatDialogMode {
  const raw = config?.chatDialogMode ?? config?.chat_dialog_mode
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase()
    if (normalized === 'push' || normalized === 'overlap') {
      return normalized
    }
  }
  return DEFAULT_CHAT_DIALOG_MODE
}

const DEFAULT_HIDDEN_APPS = ['agy']

export function getHiddenApps(config?: Config): string[] {
  if (!config) return [...DEFAULT_HIDDEN_APPS]
  const hasSnakeKey = Object.prototype.hasOwnProperty.call(config, 'hide_for_apps')
  const hasCamelKey = Object.prototype.hasOwnProperty.call(config, 'hideForApps')
  if (!hasSnakeKey && !hasCamelKey) return [...DEFAULT_HIDDEN_APPS]
  const hasSnake = Array.isArray(config.hide_for_apps)
  const hasCamel = Array.isArray(config.hideForApps)
  const combined: string[] = [
    ...(hasSnake ? config.hide_for_apps! : []),
    ...(hasCamel ? config.hideForApps! : [])
  ]
  return [...new Set(combined.map(app => app.trim().toLowerCase()).filter(Boolean))]
}

export function matchesHiddenApp(commandOrProcess: string, hiddenApps: string[]): boolean {
  if (!commandOrProcess || hiddenApps.length === 0) return false
  const tokens = commandOrProcess.trim().split(/\s+/).filter(Boolean)
  const wrappers = new Set(['env', 'sudo', 'command', 'exec', 'nohup', 'time'])
  let cmdToken = ''
  for (const token of tokens) {
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) continue
    if (wrappers.has(path.basename(token).toLowerCase())) continue
    if (token.startsWith('-')) continue
    cmdToken = token
    break
  }
  if (!cmdToken) return false
  const baseName = path.basename(cmdToken).toLowerCase()
  return hiddenApps.includes(baseName)
}

const HAL_DIR_ENV = 'HAL_CONFIG'

export function getDefaultConfigPath(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url))
  const candidates = [
    path.join(currentDir, 'config.yaml'),
    path.join(currentDir, '../src/config.yaml'),
    path.resolve(process.cwd(), 'src/config.yaml')
  ]
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate
    }
  }
  return candidates[0]
}

export function getDefaultSettingsTemplate(): string {
  const configPath = getDefaultConfigPath()
  if (fs.existsSync(configPath)) {
    return fs.readFileSync(configPath, 'utf-8')
  }
  return ''
}

export function copyDefaultConfigFile(destinationPath: string): void {
  const sourcePath = getDefaultConfigPath()
  if (fs.existsSync(sourcePath)) {
    fs.copyFileSync(sourcePath, destinationPath)
  } else {
    fs.writeFileSync(destinationPath, getDefaultSettingsTemplate())
  }
}

export const DEFAULT_SETTINGS_TEMPLATE = getDefaultSettingsTemplate()

export function getHalDir(): string {
  return process.env[HAL_DIR_ENV] || path.join(os.homedir(), '.hal')
}

export function parseShortcutToSequence(shortcut?: string): string | null {
  if (!shortcut || shortcut === 'none') return null

  const lower = shortcut.toLowerCase()
  if (lower === 'ctrl+space' || lower === 'ctrl+@') {
    return '\x00'
  }
  if (lower.startsWith('ctrl+')) {
    const char = lower.slice(5)
    if (char.length === 1 && char >= 'a' && char <= 'z') {
      // ctrl+a maps to \x01, ctrl+z maps to \x1a
      const code = char.charCodeAt(0) - 'a'.charCodeAt(0) + 1
      return String.fromCharCode(code)
    }
  } else if (lower.startsWith('alt+')) {
    const char = lower.slice(4)
    if (char.length === 1) {
      // alt+a maps to \x1ba
      return '\x1b' + char
    }
  }
  return null
}

export function setHalDir(dir: string): void {
  process.env[HAL_DIR_ENV] = dir
}

export function getConfigPath(): string {
  if (process.env.HAL_CONFIG_FILE && process.env.HAL_CONFIG_FILE !== 'undefined') {
    return process.env.HAL_CONFIG_FILE
  }
  const halDir = getHalDir()
  const configPath = path.join(halDir, 'config.yaml')
  if (fs.existsSync(configPath)) {
    return configPath
  }
  const settingsPath = path.join(halDir, 'settings.yaml')
  if (fs.existsSync(settingsPath)) {
    return settingsPath
  }
  return configPath
}

export function ensureSettingsFile(dir?: string): string {
  if (!dir && process.env.HAL_CONFIG_FILE && process.env.HAL_CONFIG_FILE !== 'undefined') {
    const filePath = process.env.HAL_CONFIG_FILE
    const parentDir = path.dirname(filePath)
    if (!fs.existsSync(parentDir)) {
      fs.mkdirSync(parentDir, { recursive: true })
    }
    if (!fs.existsSync(filePath)) {
      copyDefaultConfigFile(filePath)
    }
    return filePath
  }
  const targetDir = dir || getHalDir()
  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true })
  }
  const configPath = path.join(targetDir, 'config.yaml')
  const settingsPath = path.join(targetDir, 'settings.yaml')
  if (fs.existsSync(configPath)) {
    return configPath
  }
  if (fs.existsSync(settingsPath)) {
    fs.copyFileSync(settingsPath, configPath)
    return configPath
  }
  copyDefaultConfigFile(configPath)
  return configPath
}

export function initHal(dir?: string, options?: { silent?: boolean }): boolean {
  const halDir = dir || getHalDir()
  const configPath = path.join(halDir, 'config.yaml')
  let initialized = false

  if (!fs.existsSync(halDir)) {
    fs.mkdirSync(halDir, { recursive: true })
    initialized = true
  }

  if (!fs.existsSync(configPath)) {
    initialized = true
  }

  ensureSettingsFile(halDir)
  ensureDefaultRecipes(halDir)
  if (!options?.silent) {
    console.log(chalk.green(`Initialized default skills and configuration in ${halDir}`))
  }
  return initialized
}

export function loadConfig(customPath?: string): Config {
  const configFile = customPath || getConfigPath()
  if (!fs.existsSync(configFile)) {
    return {}
  }

  const fileContent = fs.readFileSync(configFile, 'utf-8')
  return YAML.parse(fileContent) || {}
}

export function getAutoRunCommands(permissions?: PermissionsConfig): string[] {
  if (!permissions) return []
  const list: string[] = []

  const addItems = (items: unknown) => {
    if (Array.isArray(items)) {
      for (const item of items) {
        if (typeof item === 'string') {
          list.push(item.trim())
        }
      }
    }
  }

  addItems(permissions.auto_run)
  addItems(permissions.autoRun)
  addItems(permissions.allowed_commands)
  addItems(permissions.allowedCommands)

  if (Array.isArray(permissions.commands)) {
    addItems(permissions.commands)
  } else if (permissions.commands && typeof permissions.commands === 'object') {
    addItems(permissions.commands.auto_run)
    addItems(permissions.commands.autoRun)
    addItems(permissions.commands.allow)
    addItems(permissions.commands.allowed_commands)
  }

  return [...new Set(list.filter(Boolean))]
}

const READ_ONLY_TOOLS = new Set([
  // File and directory inspection
  'ls',
  'dir',
  'vdir',
  'pwd',
  'stat',
  'file',
  'du',
  'df',
  'tree',

  // Text viewing & paging
  'cat',
  'head',
  'tail',
  'more',
  'less',
  'nl',
  'fold',
  'column',
  'bat',

  // Pattern searching & lookup
  'grep',
  'egrep',
  'fgrep',
  'rgrep',
  'rg',
  'ag',
  'which',
  'whereis',
  'type',
  'whatis',
  'apropos',
  'locate',
  'fd',

  // Text processing & counting
  'wc',
  'sort',
  'uniq',
  'cut',
  'comm',
  'diff',
  'cmp',
  'tr',
  'strings',
  'od',
  'hexdump',
  'xxd',
  'fmt',
  'pr',
  'jq',
  'yq',

  // User, system & environment information
  'whoami',
  'id',
  'who',
  'w',
  'logname',
  'uname',
  'hostname',
  'uptime',
  'date',
  'cal',
  'env',
  'printenv',

  // Process and resource inspection
  'ps',
  'top',
  'htop',
  'free',
  'vmstat',
  'iostat',
  'netstat',
  'ss',
  'lsof',
  'pgrep',
  'lscpu',
  'lsblk',
  'lspci',
  'lsusb',
  'inxi'
])

const READ_ONLY_GIT_SUBCOMMANDS = new Set([
  'status',
  'log',
  'diff',
  'show',
  'branch',
  'tag',
  'remote',
  'rev-parse',
  'describe',
  'blame',
  'shortlog',
  'check-ignore',
  'ls-files',
  'ls-remote',
  'ls-tree',
  'cat-file'
])

export function splitPipeline(command: string): string[] | null {
  const parts: string[] = []
  let current = ''
  let inSingleQuote = false
  let inDoubleQuote = false
  let escaped = false

  for (let i = 0; i < command.length; i++) {
    const char = command[i]

    if (escaped) {
      current += char
      escaped = false
      continue
    }

    if (char === '\\' && !inSingleQuote) {
      escaped = true
      current += char
      continue
    }

    if (char === '\'' && !inDoubleQuote) {
      inSingleQuote = !inSingleQuote
      current += char
      continue
    }

    if (char === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote
      current += char
      continue
    }

    // Shell expansions and substitutions are dangerous outside single quotes
    if (!inSingleQuote && (char === '$' || char === '`')) {
      return null
    }

    // Shell operators (chaining, backgrounding, redirection, newlines) outside any quotes
    if (!inSingleQuote && !inDoubleQuote) {
      if (char === ';' || char === '&' || char === '>' || char === '<' || char === '\n') {
        return null
      }

      if (char === '|') {
        if (command[i + 1] === '|') {
          return null
        }
        if (!current.trim()) {
          return null
        }
        parts.push(current.trim())
        current = ''
        continue
      }
    }

    current += char
  }

  if (inSingleQuote || inDoubleQuote || escaped) {
    return null
  }

  if (!current.trim()) {
    return null
  }

  parts.push(current.trim())
  return parts
}

export function isReadOnlyCommand(command: string): boolean {
  const trimmed = command.trim()
  if (!trimmed) return false

  const tokens = trimmed.split(/\s+/)
  const firstToken = tokens[0]
  const baseCommand = path.basename(firstToken)

  // Reading directly from interactive TTY/stdin blocks forever and should never auto-run
  if (/(?:^|\s)\/dev\/(?:tty|stdin)(?:\s|$)/.test(trimmed)) {
    return false
  }

  // Version or help queries for bare PATH commands (not local ./ or / paths) are read-only
  if (
    tokens.length === 2 &&
    firstToken === baseCommand &&
    (tokens[1] === '--help' || tokens[1] === '-h' || tokens[1] === '--version' || tokens[1] === '-v' || tokens[1] === '-V')
  ) {
    return true
  }

  // Ripgrep / Silver Searcher: block preprocessor command execution flags
  if (baseCommand === 'rg' || baseCommand === 'ag') {
    return !/(?:^|\s)(?:--pre(?:=|\s|$)|--pre-glob(?:=|\s|$))/.test(trimmed)
  }

  // Find tool: check for destructive or command execution flags
  if (baseCommand === 'find') {
    return !/(?:^|\s)(-delete|-exec|-execdir|-ok|-okdir)(?:\s|$)/.test(trimmed)
  }

  // Sed tool: check for in-place mutation, external script files, and GNU e/w commands
  if (baseCommand === 'sed') {
    if (/(?:^|\s)(-i|--in-place|-f|--file)(?:\s|$|=)/.test(trimmed)) {
      return false
    }
    // Block GNU sed 'e' (execute) flag on substitutions, standalone 'e' command, or 'w' (write file)
    if (/(?:^|['";\s])(?:e(?:\s|$|['";])|w\s+[^\s'"]+)/.test(trimmed)) {
      return false
    }
    if (/s([^a-zA-Z0-9\s])(?:\\.|(?!\1).)*\1(?:\\.|(?!\1).)*\1[a-zA-Z0-9]*e/.test(trimmed)) {
      return false
    }
    return true
  }

  // Awk tool: check for system execution, command pipes, file/network redirections, or external scripts
  if (baseCommand === 'awk' || baseCommand === 'gawk' || baseCommand === 'mawk' || baseCommand === 'nawk') {
    if (/(?:^|\s)(-f|--file)(?:\s|$|=)/.test(trimmed)) {
      return false
    }
    return !/(?:\bsystem\s*\(|\b(?:print|printf)\b[^;\n]*(?:>>|>)|\|\s*getline\b|\bgetline\b[^;\n]*\||\|&|\/inet\/)/.test(trimmed)
  }

  // Git tool: only allow read-only subcommands without command-executing config/flags
  if (baseCommand === 'git') {
    const gitArgs = tokens.slice(1)
    let subCommand = ''
    for (let i = 0; i < gitArgs.length; i++) {
      const arg = gitArgs[i]
      if (/^--(?:exec-path|upload-pack|receive-pack|config-env)(?:=|$)/.test(arg)) {
        return false
      }
      if (arg.startsWith('-')) {
        if (arg === '-c' && i + 1 < gitArgs.length) {
          const cfgVal = gitArgs[i + 1].toLowerCase()
          const dangerousGitConfig = /^(?:core\.(?:fsmonitor|sshcommand|editor)|diff\.external|merge\.tool|credential\.helper|alias\.|filter\.|remote\..*\.(?:uploadpack|receivepack)|uploadpack\.|receivepack\.)/
          if (dangerousGitConfig.test(cfgVal)) {
            return false
          }
          if (cfgVal.startsWith('core.pager=') && !/^core\.pager=(?:cat|less|more)$/.test(cfgVal)) {
            return false
          }
          i++
          continue
        }
        if (arg === '-C' && i + 1 < gitArgs.length) {
          i++
        }
        continue
      }
      subCommand = arg
      break
    }
    if (!subCommand) return false
    if (READ_ONLY_GIT_SUBCOMMANDS.has(subCommand)) {
      return true
    }
    if (subCommand === 'config') {
      return gitArgs.some(a => a === '--get' || a === '--list' || a === '-l')
    }
    return false
  }

  return READ_ONLY_TOOLS.has(baseCommand)
}

function isSingleCommandAllowed(command: string, autoRunList: string[]): boolean {
  const trimmed = command.trim()
  if (!trimmed) return false

  const tokens = trimmed.split(/\s+/)
  const firstToken = tokens[0]
  const baseCommand = path.basename(firstToken)

  const isUserAllowed = autoRunList.some(allowed => {
    const allowedTrimmed = allowed.trim()
    if (!allowedTrimmed) return false

    if (trimmed === allowedTrimmed) return true
    if (trimmed.startsWith(allowedTrimmed + ' ')) return true
    if (firstToken === allowedTrimmed) return true
    if (baseCommand === allowedTrimmed) return true

    return false
  })

  if (isUserAllowed) {
    return true
  }

  return isReadOnlyCommand(trimmed)
}

export function isCommandAllowed(command: string, permissions?: PermissionsConfig): boolean {
  if (!command || typeof command !== 'string') return false
  const trimmed = command.trim()
  if (!trimmed) return false

  const segments = splitPipeline(trimmed)
  if (!segments || segments.length === 0) {
    return false
  }

  const autoRunList = getAutoRunCommands(permissions)
  const firstTokens = segments[0].trim().split(/\s+/)
  const firstBase = path.basename(firstTokens[0] || '')

  // Bare `cat` (no file arguments) at the start of a command blocks on stdin
  if (firstBase === 'cat' && !segments[0].includes('<')) {
    const hasFileArg = firstTokens.slice(1).some(arg => !arg.startsWith('-') && arg !== '')
    if (!hasFileArg) {
      return false
    }
  }

  return segments.every(segment => isSingleCommandAllowed(segment, autoRunList))
}

function getOrInitDoc(customPath?: string): { doc: YAML.Document; targetPath: string } {
  const targetPath = customPath || ensureSettingsFile()
  const content = fs.existsSync(targetPath) ? fs.readFileSync(targetPath, 'utf-8') : getDefaultSettingsTemplate()
  const doc = YAML.parseDocument(content)
  return { doc, targetPath }
}

function getItemListFromDoc(doc: YAML.Document, pathKeys: string[]): string[] {
  const node = doc.getIn(pathKeys)
  if (node && typeof node === 'object' && 'items' in node && Array.isArray((node as { items: unknown[] }).items)) {
    return (node as YAML.YAMLSeq).items
      .map(item => (item && typeof item === 'object' && 'value' in item ? item.value : item))
      .filter((val): val is string => typeof val === 'string' && val.trim().length > 0)
  }
  return []
}

export function addAllowedCommand(command: string, customPath?: string): { success: boolean; message: string; commands: string[] } {
  const trimmed = command ? command.trim() : ''
  if (!trimmed) {
    return {
      success: false,
      message: 'Command cannot be empty.',
      commands: []
    }
  }

  const { doc, targetPath } = getOrInitDoc(customPath)
  const existing = getItemListFromDoc(doc, ['permissions', 'auto_run'])
  if (existing.includes(trimmed)) {
    return {
      success: true,
      message: `Command "${trimmed}" is already in the allowed commands list.`,
      commands: existing
    }
  }

  const list = doc.getIn(['permissions', 'auto_run'])
  if (list && typeof list === 'object' && 'add' in list && typeof (list as YAML.YAMLSeq).add === 'function') {
    (list as YAML.YAMLSeq).add(trimmed)
  } else {
    doc.setIn(['permissions', 'auto_run'], [trimmed])
  }

  fs.writeFileSync(targetPath, doc.toString())
  const updatedDoc = YAML.parseDocument(fs.readFileSync(targetPath, 'utf-8'))
  const updated = getItemListFromDoc(updatedDoc, ['permissions', 'auto_run'])
  return {
    success: true,
    message: `Added "${trimmed}" to the allowed commands list.`,
    commands: updated
  }
}

export function removeAllowedCommand(command: string, customPath?: string): { success: boolean; message: string; commands: string[] } {
  const trimmed = command ? command.trim() : ''
  if (!trimmed) {
    return {
      success: false,
      message: 'Command cannot be empty.',
      commands: []
    }
  }

  const targetPath = customPath || getConfigPath()
  if (!fs.existsSync(targetPath)) {
    return {
      success: false,
      message: 'Configuration file does not exist.',
      commands: []
    }
  }

  const content = fs.readFileSync(targetPath, 'utf-8')
  const doc = YAML.parseDocument(content)
  const existing = getItemListFromDoc(doc, ['permissions', 'auto_run'])
  if (!existing.includes(trimmed)) {
    return {
      success: false,
      message: `Command "${trimmed}" was not found in the allowed commands list.`,
      commands: existing
    }
  }

  const seq = doc.getIn(['permissions', 'auto_run']) as YAML.YAMLSeq
  const idx = seq.items.findIndex(item => {
    const val = item && typeof item === 'object' && 'value' in item ? item.value : item
    return val === trimmed
  })
  if (idx !== -1) {
    seq.delete(idx)
  }

  fs.writeFileSync(targetPath, doc.toString())
  const updatedDoc = YAML.parseDocument(fs.readFileSync(targetPath, 'utf-8'))
  const updated = getItemListFromDoc(updatedDoc, ['permissions', 'auto_run'])
  return {
    success: true,
    message: `Removed "${trimmed}" from the allowed commands list.`,
    commands: updated
  }
}

export function listAllowedCommands(customPath?: string): { configured: string[]; defaults: string[] } {
  const targetPath = customPath || getConfigPath()
  let configured: string[] = []

  if (fs.existsSync(targetPath)) {
    const content = fs.readFileSync(targetPath, 'utf-8')
    const doc = YAML.parseDocument(content)
    configured = getItemListFromDoc(doc, ['permissions', 'auto_run'])
  }

  return {
    configured,
    defaults: Array.from(READ_ONLY_TOOLS)
  }
}

export function addBlockedCommand(command: string, customPath?: string): { success: boolean; message: string; commands: string[] } {
  const trimmed = command ? command.trim() : ''
  if (!trimmed) {
    return {
      success: false,
      message: 'Command cannot be empty.',
      commands: []
    }
  }

  const { doc, targetPath } = getOrInitDoc(customPath)
  const existing = getItemListFromDoc(doc, ['security', 'blocked_commands'])
  if (existing.includes(trimmed)) {
    return {
      success: true,
      message: `Command "${trimmed}" is already in the blocked commands list.`,
      commands: existing
    }
  }

  const list = doc.getIn(['security', 'blocked_commands'])
  if (list && typeof list === 'object' && 'add' in list && typeof (list as YAML.YAMLSeq).add === 'function') {
    (list as YAML.YAMLSeq).add(trimmed)
  } else {
    doc.setIn(['security', 'blocked_commands'], [trimmed])
  }

  fs.writeFileSync(targetPath, doc.toString())
  const updatedDoc = YAML.parseDocument(fs.readFileSync(targetPath, 'utf-8'))
  const updated = getItemListFromDoc(updatedDoc, ['security', 'blocked_commands'])
  return {
    success: true,
    message: `Added "${trimmed}" to the blocked commands list.`,
    commands: updated
  }
}

export function removeBlockedCommand(command: string, customPath?: string): { success: boolean; message: string; commands: string[] } {
  const trimmed = command ? command.trim() : ''
  if (!trimmed) {
    return {
      success: false,
      message: 'Command cannot be empty.',
      commands: []
    }
  }

  const targetPath = customPath || getConfigPath()
  if (!fs.existsSync(targetPath)) {
    return {
      success: false,
      message: 'Configuration file does not exist.',
      commands: []
    }
  }

  const content = fs.readFileSync(targetPath, 'utf-8')
  const doc = YAML.parseDocument(content)
  const existing = getItemListFromDoc(doc, ['security', 'blocked_commands'])
  if (!existing.includes(trimmed)) {
    return {
      success: false,
      message: `Command "${trimmed}" was not found in the blocked commands list.`,
      commands: existing
    }
  }

  const seq = doc.getIn(['security', 'blocked_commands']) as YAML.YAMLSeq
  const idx = seq.items.findIndex(item => {
    const val = item && typeof item === 'object' && 'value' in item ? item.value : item
    return val === trimmed
  })
  if (idx !== -1) {
    seq.delete(idx)
  }

  fs.writeFileSync(targetPath, doc.toString())
  const updatedDoc = YAML.parseDocument(fs.readFileSync(targetPath, 'utf-8'))
  const updated = getItemListFromDoc(updatedDoc, ['security', 'blocked_commands'])
  return {
    success: true,
    message: `Removed "${trimmed}" from the blocked commands list.`,
    commands: updated
  }
}

export function listBlockedCommands(customPath?: string): string[] {
  const targetPath = customPath || getConfigPath()
  if (!fs.existsSync(targetPath)) {
    return []
  }
  const content = fs.readFileSync(targetPath, 'utf-8')
  const doc = YAML.parseDocument(content)
  return getItemListFromDoc(doc, ['security', 'blocked_commands'])
}

export function getPersonalityConfig(config?: Config | PersonalityConfig): ResolvedPersonality {
  if (config && 'personality' in config) {
    return resolvePersonality((config as Config).personality)
  }
  return resolvePersonality(config as PersonalityConfig | undefined)
}

export function updatePersonalityConfig(
  updates: Partial<PersonalityConfig>,
  customPath?: string
): { success: boolean; message: string; personality: ResolvedPersonality } {
  const { doc, targetPath } = getOrInitDoc(customPath)
  const currentConfig = loadConfig()
  const resolvedCurrent = getPersonalityConfig(currentConfig)

  if (updates.preset !== undefined) {
    if (isPersonalityPreset(updates.preset)) {
      doc.setIn(['personality', 'preset'], updates.preset)
    } else {
      throw new Error(`Invalid personality preset: "${updates.preset}". Valid presets: default, tars, hal9000, unix_purist, mentor, noir, coach`)
    }
  }

  if (updates.commentary !== undefined) {
    if (isCommentaryLevel(updates.commentary)) {
      doc.setIn(['personality', 'commentary'], updates.commentary)
    } else {
      throw new Error(`Invalid commentary level: "${updates.commentary}". Valid levels: off, subtle, active`)
    }
  }

  const numericTraits: Array<keyof Pick<PersonalityConfig, 'humor' | 'sarcasm' | 'honesty' | 'verbosity' | 'warmth'>> = [
    'humor',
    'sarcasm',
    'honesty',
    'verbosity',
    'warmth'
  ]

  for (const trait of numericTraits) {
    if (updates[trait] !== undefined) {
      const clamped = clampTrait(updates[trait], resolvedCurrent[trait])
      doc.setIn(['personality', trait], clamped)
    }
  }

  if (updates.customPrompt !== undefined) {
    const trimmedPrompt = typeof updates.customPrompt === 'string' ? updates.customPrompt.trim() : ''
    if (trimmedPrompt) {
      doc.setIn(['personality', 'customPrompt'], trimmedPrompt)
    } else {
      doc.deleteIn(['personality', 'customPrompt'])
    }
  }

  fs.writeFileSync(targetPath, doc.toString())

  const reloaded = YAML.parse(fs.readFileSync(targetPath, 'utf-8')) as Config
  const resolved = getPersonalityConfig(reloaded)

  const summaryParts: string[] = []
  if (resolved.preset) {
    summaryParts.push(`Preset: ${resolved.preset}`)
  }
  summaryParts.push(
    `Humor: ${resolved.humor}%`,
    `Sarcasm: ${resolved.sarcasm}%`,
    `Honesty: ${resolved.honesty}%`,
    `Verbosity: ${resolved.verbosity}%`,
    `Warmth: ${resolved.warmth}%`
  )

  return {
    success: true,
    message: `Updated personality calibration (${summaryParts.join(', ')}).`,
    personality: resolved
  }
}

interface ConfigTemplateSubKey {
  key: string
  line: string
}

interface ConfigTemplateSection {
  key: string
  raw: string
  commentedRaw: string
  subKeys: ConfigTemplateSubKey[]
}

export interface MissingConfigOptions {
  targetPath: string
  missingSections: ConfigTemplateSection[]
  missingSubKeys: Array<{ section: string, key: string, line: string }>
}

export interface ConfigSyncResult {
  updated: boolean
  targetPath: string
  addedSections: string[]
  addedSubKeys: string[]
}

function toCommentedBlock(raw: string): string {
  return raw
    .split(/\r?\n/)
    .map(line => (line.trim() === '' || line.trimStart().startsWith('#') ? line : `# ${line}`))
    .join('\n')
}

function parseConfigTemplateSections(templateText: string): ConfigTemplateSection[] {
  const blocks = templateText.trim().split(/\r?\n\s*\r?\n/)
  const sections: ConfigTemplateSection[] = []

  for (const block of blocks) {
    const lines = block.split(/\r?\n/)
    let sectionKey: string | null = null
    let isCommentedSection = false
    const subKeys: ConfigTemplateSubKey[] = []

    for (const line of lines) {
      if (!sectionKey) {
        const activeTop = line.match(/^([a-zA-Z0-9_]+):/)
        const commentedTop = line.match(/^#\s([a-zA-Z0-9_]+):/)
        if (activeTop) {
          sectionKey = activeTop[1]
          isCommentedSection = false
        } else if (commentedTop) {
          sectionKey = commentedTop[1]
          isCommentedSection = true
        }
        continue
      }

      const subMatch = isCommentedSection
        ? line.match(/^#\s{3}([a-zA-Z0-9_]+):/)
        : line.match(/^(?:#\s{2}|\s{2})([a-zA-Z0-9_]+):/)
      if (subMatch) {
        const trimmedLine = line.trimStart().startsWith('#') ? line : `# ${line}`
        subKeys.push({ key: subMatch[1], line: trimmedLine })
      }
    }

    if (sectionKey) {
      sections.push({
        key: sectionKey,
        raw: block,
        commentedRaw: toCommentedBlock(block),
        subKeys
      })
    }
  }

  return sections
}

function findSectionRange(lines: string[], sectionKey: string): { start: number, end: number } | null {
  const keyRegex = new RegExp(`^#?\\s?${sectionKey}:`)
  const topKeyRegex = /^#?\s?[a-zA-Z0-9_]+:/
  let start = -1

  for (let i = 0; i < lines.length; i++) {
    if (keyRegex.test(lines[i])) {
      start = i
      break
    }
  }
  if (start === -1) return null

  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (topKeyRegex.test(lines[i])) {
      end = i
      break
    }
  }
  while (end > start + 1 && lines[end - 1].trim() === '') {
    end--
  }
  return { start, end }
}

export function getMissingConfigOptions(customPath?: string, templateText?: string): MissingConfigOptions {
  const targetPath = customPath || getConfigPath()
  if (!fs.existsSync(targetPath)) {
    return { targetPath, missingSections: [], missingSubKeys: [] }
  }

  const template = templateText ?? getDefaultSettingsTemplate()
  const sections = parseConfigTemplateSections(template)
  const content = fs.readFileSync(targetPath, 'utf-8')
  const lines = content.split(/\r?\n/)
  const missingSections: ConfigTemplateSection[] = []
  const missingSubKeys: Array<{ section: string, key: string, line: string }> = []

  for (const sec of sections) {
    const range = findSectionRange(lines, sec.key)
    if (!range) {
      missingSections.push(sec)
      continue
    }

    const sectionSlice = lines.slice(range.start + 1, range.end).join('\n')
    for (const sub of sec.subKeys) {
      const subRegex = new RegExp(`^(?:#\\s*)?\\s{2,}${sub.key}:`, 'm')
      if (!subRegex.test(sectionSlice)) {
        missingSubKeys.push({ section: sec.key, key: sub.key, line: sub.line })
      }
    }
  }

  return { targetPath, missingSections, missingSubKeys }
}

export function syncConfigFile(customPath?: string, templateText?: string): ConfigSyncResult {
  const targetPath = customPath || ensureSettingsFile()
  const { missingSections, missingSubKeys } = getMissingConfigOptions(targetPath, templateText)

  if (missingSections.length === 0 && missingSubKeys.length === 0) {
    return {
      updated: false,
      targetPath,
      addedSections: [],
      addedSubKeys: []
    }
  }

  const lines = fs.readFileSync(targetPath, 'utf-8').split(/\r?\n/)
  const addedSubKeys: string[] = []
  const addedSections: string[] = []

  const subKeysBySection = new Map<string, Array<{ key: string, line: string }>>()
  for (const item of missingSubKeys) {
    const list = subKeysBySection.get(item.section) || []
    list.push({ key: item.key, line: item.line })
    subKeysBySection.set(item.section, list)
  }

  for (const [sectionKey, items] of subKeysBySection.entries()) {
    const range = findSectionRange(lines, sectionKey)
    if (!range) continue
    const insertLines = items.map(item => item.line)
    lines.splice(range.end, 0, ...insertLines)
    for (const item of items) {
      addedSubKeys.push(`${sectionKey}.${item.key}`)
    }
  }

  let updatedContent = lines.join('\n').trimEnd()
  for (const sec of missingSections) {
    updatedContent += `\n\n${sec.commentedRaw}`
    addedSections.push(sec.key)
  }
  updatedContent += '\n'

  fs.writeFileSync(targetPath, updatedContent, 'utf-8')

  return {
    updated: true,
    targetPath,
    addedSections,
    addedSubKeys
  }
}

export function getEffectiveConfig(customPath?: string): Record<string, unknown> {
  const config = customPath ? (fs.existsSync(customPath) ? (YAML.parse(fs.readFileSync(customPath, 'utf-8')) as Config || {}) : {}) : loadConfig()
  const autoRun = getAutoRunCommands(config)

  return {
    model: config.model ?? null,
    ollama_host: getOllamaHost(config) ?? 'http://127.0.0.1:11434',
    showThinking: Boolean(config.showThinking),
    shortcut: config.shortcut ?? 'ctrl+space',
    status_bar_position: getStatusBarPosition(config),
    scroll_mode: getScrollMode(config),
    chat_dialog_mode: getChatDialogMode(config),
    hide_for_apps: getHiddenApps(config),
    tabs: getTabsConfig(config),
    permissions: {
      auto_run: autoRun,
      allowed_commands: config.permissions?.allowed_commands ?? config.permissions?.allowedCommands ?? [],
      blocked_commands: config.permissions?.blocked_commands ?? config.permissions?.blockedCommands ?? []
    },
    security: getSecurityConfig(config),
    diagnostics: getDiagnosticsConfig(config),
    routines: getRoutinesConfig(config),
    messages: getMessagesConfig(config),
    sessions: getSessionsConfig(config),
    remotes: getRemotesConfig(config),
    personality: getPersonalityConfig(config)
  }
}

const FORBIDDEN_CONFIG_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function parseConfigKeyPath(keyPath: string): string[] {
  const parts = keyPath.split('.').map(part => part.trim()).filter(Boolean)
  if (parts.length === 0 || parts.some(part => FORBIDDEN_CONFIG_KEYS.has(part))) {
    throw new Error(`Invalid config key path: "${keyPath}"`)
  }
  return parts
}

function parseConfigInputValue(rawValue: unknown): unknown {
  if (typeof rawValue !== 'string') {
    return rawValue
  }
  const trimmed = rawValue.trim()
  const lower = trimmed.toLowerCase()
  if (lower === 'true') return true
  if (lower === 'false') return false
  if (lower === 'null' || lower === 'unset' || lower === 'delete') return null
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    return Number(trimmed)
  }
  if ((trimmed.startsWith('[') && trimmed.endsWith(']')) || (trimmed.startsWith('{') && trimmed.endsWith('}'))) {
    try {
      return JSON.parse(trimmed)
    } catch {
      return trimmed
    }
  }
  return trimmed
}

export function getConfigValue(keyPath: string, customPath?: string): unknown {
  const parts = parseConfigKeyPath(keyPath)
  let current: unknown = getEffectiveConfig(customPath)
  for (const part of parts) {
    if (current === null || typeof current !== 'object' || !(part in (current as Record<string, unknown>))) {
      return undefined
    }
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

export function setConfigValue(
  keyPath: string,
  rawValue: unknown,
  customPath?: string
): { success: boolean; message: string; key: string; value: unknown } {
  const parts = parseConfigKeyPath(keyPath)
  const { doc, targetPath } = getOrInitDoc(customPath)
  const parsedValue = parseConfigInputValue(rawValue)

  if (parsedValue === null || parsedValue === undefined) {
    doc.deleteIn(parts)
    fs.writeFileSync(targetPath, doc.toString(), 'utf-8')
    return {
      success: true,
      message: `Unset ${parts.join('.')} in ${targetPath}`,
      key: parts.join('.'),
      value: undefined
    }
  }

  doc.setIn(parts, parsedValue)
  fs.writeFileSync(targetPath, doc.toString(), 'utf-8')
  return {
    success: true,
    message: `Set ${parts.join('.')} = ${JSON.stringify(parsedValue)} in ${targetPath}`,
    key: parts.join('.'),
    value: parsedValue
  }
}
