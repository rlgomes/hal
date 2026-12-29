import chalk from 'chalk'
import YAML from 'yaml'
import { formatFindingLine } from '../cve/cli'
import type { CveFinding } from '../cve/types'
import {
  formatLocalSessions,
  formatRemoteSessions,
  formatSessionInfo,
  formatStoreConfig
} from '../sessions/cli'
import type { SessionMeta } from '../sessions'
import { formatEventLine } from '../watch/cli'
import type { WatchEvent } from '../watch/types'

type JsonFormatter = (data: Record<string, unknown>) => string | null

function parseJsonSafe(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    return null
  }
  return null
}

function formatCveFindingsSection(title: string, findings: CveFinding[]): string[] {
  const lines: string[] = []
  if (findings.length === 0) return lines
  lines.push(chalk.bold(`\n${title} (${findings.length}):`))
  for (const finding of findings) {
    lines.push(formatFindingLine(finding))
  }
  return lines
}

function colorizeYaml(yamlText: string): string {
  return yamlText
    .split('\n')
    .map((line) => {
      const match = line.match(/^(\s*)([^:\s][^:]*)(:)(.*)$/)
      if (!match) return line
      const [, indent, key, colon, rest] = match
      const trimmedRest = rest.trim()
      let styledRest = rest
      if (trimmedRest === 'true') {
        styledRest = rest.replace('true', chalk.green('true'))
      } else if (trimmedRest === 'false') {
        styledRest = rest.replace('false', chalk.yellow('false'))
      } else if (/^\d+(?:\.\d+)?$/.test(trimmedRest)) {
        styledRest = rest.replace(trimmedRest, chalk.magenta(trimmedRest))
      }
      return `${indent}${chalk.cyan(key)}${colon}${styledRest}`
    })
    .join('\n')
}

function formatListSavedSessions(data: Record<string, unknown>): string {
  const sessions = Array.isArray(data.sessions)
    ? data.sessions as Array<{ id: string; updatedAt: string; tabs: number }>
    : []
  const lastId = typeof data.lastSessionId === 'string' ? data.lastSessionId : null
  return formatLocalSessions(sessions, lastId)
}

function formatListRemoteSessions(data: Record<string, unknown>): string {
  const sessions = Array.isArray(data.sessions)
    ? data.sessions as Array<{ id: string; updatedAt?: string; tabs: number }>
    : []
  const location = typeof data.location === 'string' ? data.location : 'remote store'
  return formatRemoteSessions(sessions, location)
}

function formatGetSessionInfo(data: Record<string, unknown>): string | null {
  const session = data.session as SessionMeta | undefined
  const source = typeof data.location === 'string'
    ? data.location
    : (typeof data.source === 'string' ? data.source : 'local')
  const active = typeof data.active === 'boolean' ? data.active : undefined
  if (!session) return null
  return formatSessionInfo(session, source, active)
}

function formatConfigureSessionStore(data: Record<string, unknown>): string {
  if (data.removed) {
    return chalk.green('Removed remote session store configuration.')
  }
  const store = (data.store ?? null) as Parameters<typeof formatStoreConfig>[0]
  return formatStoreConfig(store)
}

function formatPushSession(data: Record<string, unknown>): string | null {
  const session = data.session as { id?: string; tabs?: number } | undefined
  const location = typeof data.location === 'string' ? data.location : 'remote store'
  if (!session?.id) return null
  const tabs = typeof session.tabs === 'number' ? session.tabs : 0
  const tabLabel = `${tabs} ${tabs === 1 ? 'tab' : 'tabs'}`
  return chalk.green(`Pushed session ${chalk.cyan(session.id)} (${tabLabel}) to ${location}.`)
}

function formatPullSession(data: Record<string, unknown>): string | null {
  const id = typeof data.id === 'string' ? data.id : ''
  const location = typeof data.location === 'string' ? data.location : 'remote store'
  const tabs = typeof data.tabs === 'number' ? data.tabs : 0
  if (!id) return null
  const tabLabel = `${tabs} ${tabs === 1 ? 'tab' : 'tabs'}`
  return `${chalk.green(`Pulled session ${chalk.cyan(id)} (${tabLabel}) from ${location}.`)}\n${chalk.gray(`Restore with: hal --session ${id}`)}`
}

function formatDeleteRemoteSession(data: Record<string, unknown>): string {
  const id = typeof data.id === 'string' ? data.id : ''
  const location = typeof data.location === 'string' ? data.location : 'remote store'
  return data.deleted
    ? chalk.green(`Deleted remote session ${chalk.cyan(id)} from ${location}.`)
    : chalk.yellow(`Remote session "${id}" not found in ${location}.`)
}

function formatDeleteLocalSession(data: Record<string, unknown>): string {
  const id = typeof data.id === 'string' ? data.id : ''
  return data.deleted
    ? chalk.green(`Deleted local session ${chalk.cyan(id)}.`)
    : chalk.yellow(`Local session "${id}" not found.`)
}

function formatPurgeSessions(data: Record<string, unknown>): string {
  const source = typeof data.source === 'string' ? data.source : 'local'
  const purged = Array.isArray(data.purged) ? data.purged.map(String) : []
  const count = typeof data.count === 'number' ? data.count : purged.length
  if (count === 0) {
    return chalk.yellow(`No ${source} sessions matched purge criteria.`)
  }
  const verb = data.dryRun ? 'Dry run: would purge' : 'Purged'
  const label = `${count} ${source} ${count === 1 ? 'session' : 'sessions'}`
  const items = purged.map(id => `  - ${chalk.cyan(id)}`).join('\n')
  return `${chalk.green(`${verb} ${label}:`)}\n${items}`
}

function formatGetConfig(data: Record<string, unknown>): string {
  if ('key' in data && 'found' in data && 'value' in data) {
    const key = String(data.key)
    if (!data.found) {
      return chalk.yellow(`Config key "${key}" is not set.`)
    }
    if (data.value !== null && typeof data.value === 'object') {
      return `${chalk.cyan(key)}:\n${colorizeYaml(YAML.stringify(data.value).trimEnd())}`
    }
    return `${chalk.cyan(key)}: ${String(data.value)}`
  }
  return colorizeYaml(YAML.stringify(data).trimEnd())
}

function formatSyncConfig(data: Record<string, unknown>): string {
  const targetPath = String(data.targetPath || '~/.hal/config.yaml')
  if (!data.updated) {
    return chalk.green(`Config is already up to date (${targetPath}).`)
  }
  const lines: string[] = [chalk.green(`Updated ${targetPath} with new commented defaults:`)]
  const sections = Array.isArray(data.addedSections) ? data.addedSections : []
  const subKeys = Array.isArray(data.addedSubKeys) ? data.addedSubKeys : []
  for (const sec of sections) {
    lines.push(`  + section: ${chalk.cyan(String(sec))}`)
  }
  for (const sub of subKeys) {
    lines.push(`  + option:  ${chalk.cyan(String(sub))}`)
  }
  return lines.join('\n')
}

function formatListRemotes(data: Record<string, unknown>): string {
  const remotes = Array.isArray(data.remotes)
    ? data.remotes as Array<{ name: string; host: string; port?: number; halBin?: string }>
    : []
  if (remotes.length === 0) {
    return 'No remote hosts configured. Add a \'remotes:\' section to ~/.hal/config.yaml.'
  }
  return remotes.map((r) => {
    const portPart = r.port ? `:${r.port}` : ''
    const binPart = r.halBin && r.halBin !== 'hal' ? ` (${r.halBin})` : ''
    return `${chalk.cyan(r.name)} -> ${r.host}${portPart}${chalk.gray(binPart)}`
  }).join('\n')
}

function formatCheckCommandSecurity(data: Record<string, unknown>): string {
  const cmd = String(data.normalizedCommand || '')
  if (data.isSafe) {
    return chalk.green(`Command is safe: ${chalk.cyan(cmd)}`)
  }
  const lines: string[] = [
    chalk.red(`Security Alert (${String(data.riskLevel || 'unknown')}): ${String(data.warningSummary || 'Unsafe command detected.')}`)
  ]
  const issues = Array.isArray(data.issues)
    ? data.issues as Array<{ type?: string; risk?: string; message?: string }>
    : []
  for (const issue of issues) {
    lines.push(`  - ${chalk.yellow(`[${String(issue.type || 'issue')}/${String(issue.risk || 'unknown')}]`)} ${String(issue.message || '')}`)
  }
  return lines.join('\n')
}

function formatCheckWorkspaceCves(data: Record<string, unknown>): string {
  if (!data.osvScannerAvailable) {
    return [
      chalk.yellow(`osv-scanner is not installed (checked "${String(data.binaryPath || 'osv-scanner')}").`),
      chalk.cyan(String(data.installHint || '')),
      chalk.gray(String(data.disableHint || ''))
    ].filter(Boolean).join('\n')
  }
  const workspacePath = String(data.workspacePath || process.cwd())
  const total = typeof data.totalFindings === 'number' ? data.totalFindings : 0
  const workspaceFindings = Array.isArray(data.workspaceFindings) ? data.workspaceFindings as CveFinding[] : []
  const toolchainFindings = Array.isArray(data.toolchainFindings) ? data.toolchainFindings as CveFinding[] : []
  const lines: string[] = [chalk.bold(`CVE Scan (${workspacePath})`)]
  if (total === 0) {
    lines.push(chalk.green('No matching vulnerabilities found.'))
    return lines.join('\n')
  }
  lines.push(...formatCveFindingsSection('Workspace', workspaceFindings))
  lines.push(...formatCveFindingsSection('Toolchain & OS Packages', toolchainFindings))
  return lines.join('\n')
}

function formatListWorkspaceCves(data: Record<string, unknown>): string {
  const workspaceFindings = Array.isArray(data.workspaceFindings) ? data.workspaceFindings as CveFinding[] : []
  const toolchainFindings = Array.isArray(data.toolchainFindings) ? data.toolchainFindings as CveFinding[] : []
  const all = [...workspaceFindings, ...toolchainFindings]
  if (all.length === 0) {
    const lines = [chalk.green('No cached CVE findings for this workspace.')]
    if (data.lastScannedAt) {
      lines.push(chalk.gray(`Last scanned: ${String(data.lastScannedAt)}`))
    }
    return lines.join('\n')
  }
  const lines = [chalk.bold(`Cached CVE Findings (${all.length}):`)]
  for (const f of all) {
    lines.push(formatFindingLine(f))
  }
  return lines.join('\n')
}

function formatCveServiceControl(data: Record<string, unknown>): string {
  if (data.cancelled) {
    return chalk.yellow(`Cancelled CVE service ${String(data.action)}.`)
  }
  if (typeof data.message === 'string') {
    return chalk.green(data.message)
  }
  const tracked = Array.isArray(data.trackedWorkspaces) ? data.trackedWorkspaces.length : 0
  const lines = [
    chalk.bold('Hal CVE Background Service:'),
    `  Status:       ${data.running ? chalk.green(`running (PID ${String(data.pid)})`) : chalk.yellow('stopped')}`,
    `  osv-scanner:  ${data.osvScannerAvailable ? chalk.green('available') : chalk.yellow('not installed')}`,
    `  Interval:     ${String(data.intervalMinutes)}m`,
    `  Workspaces:   ${tracked}`
  ]
  if (data.lastCycleAt) lines.push(`  Last cycle:   ${String(data.lastCycleAt)}`)
  if (data.logFile) lines.push(`  Log file:     ${chalk.gray(String(data.logFile))}`)
  return lines.join('\n')
}

function formatSecurityStatus(data: Record<string, unknown>): string {
  const cve = (data.cve || {}) as Record<string, unknown>
  const watch = (data.watch || {}) as Record<string, unknown>
  const signing = (data.signing || {}) as Record<string, unknown>
  const cveTracked = Array.isArray(cve.trackedWorkspaces) ? cve.trackedWorkspaces.length : 0
  const watchers = Array.isArray(watch.watchers) ? watch.watchers.join(', ') || 'none' : 'none'
  const targets = Array.isArray(signing.targets) ? signing.targets.length : 0
  const signingText = !signing.enabled
    ? chalk.yellow('disabled (run "hal security sign init" to enable)')
    : signing.allValid
      ? chalk.green(`verified (${String(signing.mode)}, ${targets} artifacts)`)
      : chalk.red(`FAILED (${String(signing.mode)}) — ${String(signing.summary || '')}`)
  return [
    chalk.bold('Hal Security Services:'),
    `  CVE Service:    ${cve.running ? chalk.green(`running (PID ${String(cve.pid)})`) : chalk.yellow('stopped')} (interval ${String(cve.intervalMinutes)}m, osv-scanner: ${cve.osvScannerAvailable ? 'available' : 'not installed'}, workspaces: ${cveTracked})`,
    `  Watch Service:  ${watch.running ? chalk.green(`running (PID ${String(watch.pid)})`) : chalk.yellow('stopped')} (interval ${String(watch.intervalSeconds)}s, watchers: ${watchers})`,
    `  Policy Signing: ${signingText}`
  ].join('\n')
}

function formatSecurityWatchControl(data: Record<string, unknown>): string {
  if (data.cancelled) {
    return chalk.yellow(`Cancelled security watch ${String(data.action)}.`)
  }
  if (typeof data.message === 'string') {
    return chalk.green(data.message)
  }
  if (Array.isArray(data.watchersRun)) {
    const events = Array.isArray(data.events) ? data.events as WatchEvent[] : []
    const lines = [chalk.bold(`Security Watch Sweep (${data.watchersRun.map(String).join(', ')})`)]
    if (events.length === 0) {
      lines.push(chalk.green('No new security events detected.'))
    } else {
      for (const ev of events) {
        lines.push(formatEventLine(ev))
      }
    }
    return lines.join('\n')
  }
  const watchers = Array.isArray(data.watchers) ? data.watchers.join(', ') || 'none' : 'none'
  const lines = [
    chalk.bold('Hal Security Watch Service:'),
    `  Status:           ${data.running ? chalk.green(`running (PID ${String(data.pid)})`) : chalk.yellow('stopped')}`,
    `  Watchers:         ${watchers}`,
    `  Interval:         ${String(data.intervalSeconds)}s`,
    `  Shell notify:     ${data.notifyInShell ? chalk.green('active (HAL_SHELL_SOCKET set)') : chalk.gray('inactive (not in Hal shell)')}`
  ]
  if (data.lastCycleAt) lines.push(`  Last sweep:       ${String(data.lastCycleAt)}`)
  if (data.eventsFile) lines.push(`  Events log:       ${chalk.gray(String(data.eventsFile))}`)
  if (data.logFile) lines.push(`  Service log:      ${chalk.gray(String(data.logFile))}`)
  return lines.join('\n')
}

function formatSecurityWatchLogs(data: Record<string, unknown>): string {
  if (data.cancelled) {
    return chalk.yellow('Cancelled clearing security watch logs.')
  }
  if (typeof data.removed === 'number') {
    return chalk.green(`Removed ${data.removed} security watch event(s) (${String(data.remaining ?? 0)} remaining).`)
  }
  const events = Array.isArray(data.events) ? data.events as WatchEvent[] : []
  if (events.length === 0) {
    return chalk.green('No matching security watch events recorded.')
  }
  const lines = [chalk.bold(`Security Watch Events (${events.length}):`)]
  for (const ev of events) {
    lines.push(formatEventLine(ev))
  }
  return lines.join('\n')
}

function formatSecurityWatchBaseline(data: Record<string, unknown>): string {
  if (data.cancelled) {
    return chalk.yellow('Cancelled updating security watch baseline.')
  }
  if (data.updated) {
    return chalk.green(`Updated security watch baseline (${String(data.portsCount ?? 0)} ports, ${String(data.persistenceCount ?? 0)} persistence entries).`)
  }
  if (data.exists === false) {
    return chalk.yellow('No baseline recorded yet. Run "hal security watch baseline update" or "hal security watch once".')
  }
  const ports = Array.isArray(data.ports) ? data.ports.length : 0
  const persistence = Array.isArray(data.persistence) ? data.persistence.length : 0
  const authIps = Array.isArray(data.knownAuthIps) ? data.knownAuthIps.length : 0
  return [
    chalk.bold('Security Watch Baseline:'),
    `  Updated:          ${chalk.gray(String(data.updatedAt || 'unknown'))}`,
    `  Ports:            ${chalk.cyan(String(ports))}`,
    `  Persistence:      ${chalk.cyan(String(persistence))}`,
    `  Known Auth IPs:   ${chalk.cyan(String(authIps))}`
  ].join('\n')
}

function formatSecuritySign(data: Record<string, unknown>): string | null {
  if (data.cancelled) {
    return chalk.yellow('Cancelled security policy signing.')
  }
  if (typeof data.summary === 'string' && 'allValid' in data) {
    const targets = Array.isArray(data.targets) ? data.targets.length : 0
    if (!data.enabled) {
      return chalk.yellow('Policy signing is disabled (run "hal security sign init" to enable).')
    }
    return data.allValid
      ? chalk.green(`Policy signing verified (${String(data.mode)}, ${targets} artifacts).`)
      : chalk.red(`Policy signing FAILED (${String(data.mode)}) — ${data.summary}`)
  }
  return typeof data.message === 'string' ? chalk.green(data.message) : null
}

function formatPersonalityText(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      if (line.startsWith('Current personality calibration:')) {
        return chalk.bold('Current Personality Calibration:')
      }
      const presetMatch = line.match(/^(\s*-\s*Preset:\s*)(.+)$/)
      if (presetMatch) return `${presetMatch[1]}${chalk.cyan(presetMatch[2])}`
      const humorMatch = line.match(/^(\s*-\s*Humor:\s*)(.+)$/)
      if (humorMatch) return `${humorMatch[1]}${chalk.yellow(humorMatch[2])}`
      const sarcasmMatch = line.match(/^(\s*-\s*Sarcasm:\s*)(.+)$/)
      if (sarcasmMatch) return `${sarcasmMatch[1]}${chalk.magenta(sarcasmMatch[2])}`
      const honestyMatch = line.match(/^(\s*-\s*Honesty:\s*)(.+)$/)
      if (honestyMatch) return `${honestyMatch[1]}${chalk.green(honestyMatch[2])}`
      const verbosityMatch = line.match(/^(\s*-\s*Verbosity:\s*)(.+)$/)
      if (verbosityMatch) return `${verbosityMatch[1]}${chalk.blue(verbosityMatch[2])}`
      const warmthMatch = line.match(/^(\s*-\s*Warmth:\s*)(.+)$/)
      if (warmthMatch) return `${warmthMatch[1]}${chalk.red(warmthMatch[2])}`
      return line
    })
    .join('\n')
}

function formatPermissionsText(toolName: string, text: string): string {
  let inDefaults = false
  return text
    .split('\n')
    .map((line) => {
      if (line === 'Configured auto-run commands:') {
        inDefaults = false
        return chalk.green(line)
      }
      if (line === 'Default read-only commands (always auto-run):') {
        inDefaults = true
        return chalk.gray(line)
      }
      if (line === 'Blocked commands:') {
        return chalk.red(line)
      }
      if (line.startsWith('No custom auto-run') || line.startsWith('No blocked commands')) {
        return chalk.yellow(line)
      }
      if (line.startsWith('  - ')) {
        const cmd = line.slice(4)
        if (toolName === 'list_blocked_commands') {
          return `  - ${chalk.red(cmd)}`
        }
        return inDefaults ? `  - ${chalk.gray(cmd)}` : `  - ${chalk.cyan(cmd)}`
      }
      return line
    })
    .join('\n')
}

const TOOL_FORMATTERS: Record<string, JsonFormatter> = {
  list_saved_sessions: formatListSavedSessions,
  list_remote_sessions: formatListRemoteSessions,
  get_session_info: formatGetSessionInfo,
  configure_session_store: formatConfigureSessionStore,
  push_session: formatPushSession,
  pull_session: formatPullSession,
  delete_remote_session: formatDeleteRemoteSession,
  delete_local_session: formatDeleteLocalSession,
  rename_local_session: (data) => chalk.green(`Renamed local session ${chalk.cyan(String(data.oldId))} -> ${chalk.cyan(String(data.newId))}.`),
  rename_remote_session: (data) => chalk.green(`Renamed remote session ${chalk.cyan(String(data.oldId))} -> ${chalk.cyan(String(data.newId))} in ${String(data.location || 'remote store')}.`),
  purge_sessions: formatPurgeSessions,
  get_config: formatGetConfig,
  set_config: (data) => data.cancelled
    ? chalk.yellow(`Cancelled: did not update "${String(data.key)}".`)
    : (typeof data.message === 'string' ? chalk.green(data.message) : null),
  sync_config: formatSyncConfig,
  list_remotes: formatListRemotes,
  check_command_security: formatCheckCommandSecurity,
  check_workspace_cves: formatCheckWorkspaceCves,
  list_workspace_cves: formatListWorkspaceCves,
  ignore_cve: (data) => {
    if (data.cancelled) return chalk.yellow(`Cancelled: did not ignore ${String(data.id)}.`)
    const entry = data.entry as { id?: string } | undefined
    const id = entry?.id || String(data.id || '')
    return data.added ? chalk.green(`Ignored ${id}.`) : chalk.yellow(`${id} is already ignored.`)
  },
  unignore_cve: (data) => {
    if (data.cancelled) return chalk.yellow(`Cancelled: did not unignore ${String(data.id)}.`)
    const id = String(data.id || '').trim().toUpperCase()
    return data.removed ? chalk.green(`Removed ${id} from ignored CVEs.`) : chalk.yellow(`${id} was not in the ignored list.`)
  },
  cve_service_control: formatCveServiceControl,
  cve_service_logs: (data) => {
    if (data.cancelled) return chalk.yellow('Cancelled clearing CVE scanner logs.')
    if (data.cleared !== undefined || data.removed !== undefined) {
      return chalk.green(`Cleared CVE scanner logs (${String(data.logFile || '')}).`)
    }
    const lines = Array.isArray(data.lines) ? data.lines.map(String) : []
    return lines.length === 0
      ? chalk.yellow(`No CVE service logs recorded (${String(data.logFile || '')}).`)
      : `${chalk.bold(`CVE Service Logs (${lines.length}):`)}\n${lines.join('\n')}`
  },
  security_status: formatSecurityStatus,
  security_watch_control: formatSecurityWatchControl,
  security_watch_logs: formatSecurityWatchLogs,
  security_watch_baseline: formatSecurityWatchBaseline,
  security_watch_ignore: (data) => {
    if (data.cancelled) return chalk.yellow(`Cancelled: did not ignore ${String(data.fingerprint)}.`)
    const entry = data.entry as { fingerprint?: string } | undefined
    const fp = entry?.fingerprint || String(data.fingerprint || '')
    return data.added
      ? chalk.green(`Ignored security watch fingerprint ${fp}.`)
      : chalk.yellow(`Fingerprint ${fp} is already ignored.`)
  },
  security_sign: formatSecuritySign
}

export function formatToolResultForConsole(
  toolName: string,
  resultStr: string
): string | null {
  const trimmed = resultStr.trim()
  if (!trimmed) return null

  if (toolName === 'get_personality') {
    return formatPersonalityText(trimmed)
  }
  if (toolName === 'set_personality') {
    return chalk.green(trimmed)
  }
  if (toolName === 'list_allowed_commands' || toolName === 'list_blocked_commands') {
    return formatPermissionsText(toolName, trimmed)
  }

  const formatter = TOOL_FORMATTERS[toolName]
  if (!formatter) return null

  const data = parseJsonSafe(trimmed)
  if (!data) return null

  return formatter(data)
}
