import { spawnSync } from 'child_process'
import * as crypto from 'crypto'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import type {
  PersistenceEntry,
  PortEntry,
  ProcessEntry,
  WatchBaseline,
  WatchCollectorId,
  WatchEvent,
  WatchSeverity
} from './types'

export interface WatchCommandResult {
  status: number
  stdout: string
  stderr: string
}

export type WatchCommandRunner = (command: string, args: string[]) => WatchCommandResult

export interface CollectorContext {
  runner?: WatchCommandRunner
  platform?: NodeJS.Platform
  homeDir?: string
  halDir?: string
  now?: () => Date
  allowedPorts?: number[]
  ignoreLocalhost?: boolean
  ignoreLocalhostPrograms?: string[]
  ignoredProcessPrograms?: string[]
  readProcessCmdline?: (pid: number) => string | null
  readProcessExe?: (pid: number) => string | null
}

export function defaultWatchRunner(command: string, args: string[]): WatchCommandResult {
  const res = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: 10000
  })
  return {
    status: res.status ?? (res.error ? 1 : 0),
    stdout: res.stdout || '',
    stderr: res.stderr || ''
  }
}

function sha256Short(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex').slice(0, 12)
}

function makeEvent(
  watcher: WatchCollectorId,
  severity: WatchSeverity,
  title: string,
  details: string,
  fingerprint: string,
  nowIso: string,
  evidence?: Record<string, unknown>
): WatchEvent {
  return {
    id: `${watcher}-${sha256Short(`${nowIso}:${fingerprint}:${title}`)}`,
    timestamp: nowIso,
    watcher,
    severity,
    title,
    details,
    fingerprint,
    ...(evidence ? { evidence } : {})
  }
}

function parseAddressPort(raw: string): { address: string, port: number } | null {
  const cleaned = raw.trim().replace(/\s+\(LISTEN\)$/i, '')
  const lastColon = cleaned.lastIndexOf(':')
  if (lastColon === -1) return null
  const addrPart = cleaned.slice(0, lastColon).replace(/^\[/, '').replace(/\](?=%|$)/, '')
  const portStr = cleaned.slice(lastColon + 1)
  const port = parseInt(portStr, 10)
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null
  return {
    address: addrPart || '*',
    port
  }
}

const INTERPRETER_PROCESS_RE = /^(?:python(?:\d+(?:\.\d+)*)?|node|nodejs|ruby|perl|php|sh|bash|zsh)$/i

function defaultReadProcessCmdline(pid: number): string | null {
  if (process.platform !== 'linux' || !Number.isInteger(pid) || pid <= 0) return null
  try {
    return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8')
  } catch {
    return null
  }
}

function resolveInterpreterProgram(
  processName: string,
  pid: number | undefined,
  readCmdline: (pid: number) => string | null
): string {
  if (!pid || !INTERPRETER_PROCESS_RE.test(processName)) return processName
  const raw = readCmdline(pid)
  if (!raw) return processName
  const args = raw.split('\0').filter(Boolean)
  if (args.length < 2) return processName

  for (let i = 1; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '-m' && args[i + 1]) {
      return `${processName}:${args[i + 1]}`
    }
    if (arg === '-c' || arg === '-e') {
      return `${processName}:inline`
    }
    if (arg.startsWith('-')) continue
    const base = path.basename(arg)
    return base || processName
  }
  return processName
}

export function parseSsOutput(stdout: string, ctx: CollectorContext = {}): PortEntry[] {
  const entries: PortEntry[] = []
  const seen = new Set<string>()
  const readCmdline = ctx.readProcessCmdline ?? (ctx.runner ? (() => null) : defaultReadProcessCmdline)
  for (const rawLine of stdout.split('\n')) {
    const line = rawLine.trim()
    if (!line || line.startsWith('Netid') || line.startsWith('State')) continue
    const parts = line.split(/\s+/)
    if (parts.length < 5) continue
    const proto = parts[0].toLowerCase()
    const state = parts[1].toUpperCase()
    if (state !== 'LISTEN' && state !== 'UNCONN') continue
    const localCol = parts[4]
    const parsed = parseAddressPort(localCol)
    if (!parsed) continue
    const procMatch = line.match(/users:\(\("([^"]+)"(?:,pid=(\d+))?/)
    const rawProcessName = procMatch ? procMatch[1] : 'unknown'
    const pid = procMatch?.[2] ? parseInt(procMatch[2], 10) : undefined
    const processName = resolveInterpreterProgram(rawProcessName, pid, readCmdline)
    const key = `${proto}:${parsed.address}:${parsed.port}:${processName}`
    if (!seen.has(key)) {
      seen.add(key)
      entries.push({
        proto,
        address: parsed.address,
        port: parsed.port,
        process: processName
      })
    }
  }
  return entries
}

export function parseLsofOutput(stdout: string, ctx: CollectorContext = {}): PortEntry[] {
  const entries: PortEntry[] = []
  const seen = new Set<string>()
  const readCmdline = ctx.readProcessCmdline ?? (ctx.runner ? (() => null) : defaultReadProcessCmdline)
  for (const rawLine of stdout.split('\n')) {
    const line = rawLine.trim()
    if (!line || line.startsWith('COMMAND')) continue
    const parts = line.split(/\s+/)
    if (parts.length < 9) continue
    const rawProcessName = parts[0]
    const parsedPid = parseInt(parts[1], 10)
    const pid = Number.isInteger(parsedPid) && parsedPid > 0 ? parsedPid : undefined
    const processName = resolveInterpreterProgram(rawProcessName, pid, readCmdline)
    const proto = parts[7]?.toLowerCase().includes('udp') ? 'udp' : 'tcp'
    const nameField = parts.slice(8).join(' ')
    const parsed = parseAddressPort(nameField)
    if (!parsed) continue
    const key = `${proto}:${parsed.address}:${parsed.port}:${processName}`
    if (!seen.has(key)) {
      seen.add(key)
      entries.push({
        proto,
        address: parsed.address,
        port: parsed.port,
        process: processName
      })
    }
  }
  return entries
}

export function collectPortsSnapshot(ctx: CollectorContext = {}): PortEntry[] {
  const runner = ctx.runner ?? defaultWatchRunner
  const platform = ctx.platform ?? process.platform

  if (platform === 'linux') {
    const ssRes = runner('ss', ['-tulnp'])
    if (ssRes.status === 0 && ssRes.stdout.trim()) {
      return parseSsOutput(ssRes.stdout, ctx)
    }
  }

  const lsofRes = runner('lsof', ['-i', '-P', '-n', '-sTCP:LISTEN'])
  if (lsofRes.status === 0 && lsofRes.stdout.trim()) {
    return parseLsofOutput(lsofRes.stdout, ctx)
  }

  return []
}

function isExposedAddress(address: string): boolean {
  return address === '0.0.0.0' || address === '::' || address === '*'
}

export function isLoopbackAddress(address: string): boolean {
  return address === '127.0.0.1' || address === '::1' || address === 'localhost'
}

export function isEphemeralUdpPort(entry: PortEntry): boolean {
  return entry.proto.toLowerCase() === 'udp' && entry.port >= 32768
}

export function isEphemeralLocalhostPort(entry: PortEntry): boolean {
  return isLoopbackAddress(entry.address) && entry.port >= 32768
}

export interface PortsDiffOptions {
  allowedPorts?: number[]
  ignoreLocalhost?: boolean
  ignoreLocalhostPrograms?: string[]
  ignoredPortPrograms?: string[]
  ignoreEphemeralUdp?: boolean
  ignoreEphemeralLocalhost?: boolean
}

export function filterPortEntries(
  entries: PortEntry[],
  allowedOrOptions: number[] | PortsDiffOptions = []
): PortEntry[] {
  const opts: PortsDiffOptions = Array.isArray(allowedOrOptions)
    ? { allowedPorts: allowedOrOptions }
    : allowedOrOptions
  const allowedSet = new Set(opts.allowedPorts || [])
  const ignoreLocalhost = opts.ignoreLocalhost === true
  const ignoreEphemeralUdp = opts.ignoreEphemeralUdp === true
  const ignoreEphemeralLocalhost = opts.ignoreEphemeralLocalhost === true
  const ignoredLocalPrograms = new Set((opts.ignoreLocalhostPrograms || []).map(p => p.toLowerCase()))
  const ignoredPortPrograms = new Set((opts.ignoredPortPrograms || []).map(p => p.toLowerCase()))

  return entries.filter((entry) => {
    if (allowedSet.has(entry.port)) return false
    if (ignoreEphemeralUdp && isEphemeralUdpPort(entry)) return false
    if (ignoreEphemeralLocalhost && isEphemeralLocalhostPort(entry)) return false
    const procLower = entry.process.toLowerCase()
    if (ignoredPortPrograms.has(procLower) || ignoredPortPrograms.has(`${entry.proto.toLowerCase()}:${procLower}`)) return false
    if (isLoopbackAddress(entry.address)) {
      if (ignoreLocalhost) return false
      if (ignoredLocalPrograms.has(procLower)) return false
    }
    return true
  })
}

export function diffPortsBaseline(
  current: PortEntry[],
  baselinePorts: PortEntry[],
  allowedOrOptions: number[] | PortsDiffOptions = [],
  nowIso = new Date().toISOString()
): WatchEvent[] {
  const baselineKeys = new Set(baselinePorts.map(p => `${p.proto}:${p.address}:${p.port}:${p.process}`))
  const events: WatchEvent[] = []

  for (const entry of filterPortEntries(current, allowedOrOptions)) {
    const key = `${entry.proto}:${entry.address}:${entry.port}:${entry.process}`
    if (baselineKeys.has(key)) continue
    const exposed = isExposedAddress(entry.address)
    const severity: WatchSeverity = exposed ? 'high' : 'medium'
    const scopeLabel = exposed ? 'exposed' : 'local'
    events.push(
      makeEvent(
        'ports',
        severity,
        `New ${scopeLabel} listener ${entry.proto}:${entry.port} (${entry.process})`,
        `Process "${entry.process}" began listening on ${entry.address}:${entry.port} (${entry.proto}).`,
        `ports:${key}`,
        nowIso,
        { proto: entry.proto, address: entry.address, port: entry.port, process: entry.process, exposed }
      )
    )
  }
  return events
}

export function collectAuthEvents(
  baseline: WatchBaseline,
  ctx: CollectorContext = {}
): { events: WatchEvent[], latestTimestamp?: string, updatedKnownAuthIps: string[] } {
  const runner = ctx.runner ?? defaultWatchRunner
  const platform = ctx.platform ?? process.platform
  const nowIso = (ctx.now ? ctx.now() : new Date()).toISOString()

  let rawLines: string[] = []
  if (platform === 'darwin') {
    const res = runner('log', ['show', '--predicate', 'process == "sshd" OR process == "sudo"', '--last', '5m', '--style', 'syslog'])
    if (res.status === 0 && res.stdout) {
      rawLines = res.stdout.split('\n')
    }
  } else {
    const res = runner('journalctl', ['-u', 'ssh', '-u', 'sshd', '-n', '100', '--no-pager', '-o', 'short-iso'])
    if (res.status === 0 && res.stdout) {
      rawLines = res.stdout.split('\n')
    } else if (fs.existsSync('/var/log/auth.log')) {
      try {
        const content = fs.readFileSync('/var/log/auth.log', 'utf8')
        rawLines = content.split('\n').slice(-100)
      } catch {
        rawLines = []
      }
    }
  }

  let latestTimestamp = baseline.lastAuthTimestamp
  const knownIps = new Set(baseline.knownAuthIps)
  const failedByIp = new Map<string, number>()
  const acceptedNewIp: Array<{ user: string, ip: string }> = []
  let sudoFailures = 0

  for (const line of rawLines) {
    if (!line.trim()) continue
    const isoMatch = line.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:[+-]\d{2}:?\d{2}|Z)?)/)
    const lineTs = isoMatch ? isoMatch[1] : undefined
    if (lineTs && baseline.lastAuthTimestamp && lineTs <= baseline.lastAuthTimestamp) {
      continue
    }
    if (lineTs && (!latestTimestamp || lineTs > latestTimestamp)) {
      latestTimestamp = lineTs
    }

    const failMatch = line.match(/(?:Failed password|Invalid user|Connection closed by authenticating user).*?(?:from|user\s+\S+\s+from)\s+([0-9a-fA-F.:]+)/)
    if (failMatch) {
      const ip = failMatch[1]
      failedByIp.set(ip, (failedByIp.get(ip) || 0) + 1)
      continue
    }

    const acceptMatch = line.match(/Accepted\s+\S+\s+for\s+(\S+)\s+from\s+([0-9a-fA-F.:]+)/)
    if (acceptMatch) {
      const user = acceptMatch[1]
      const ip = acceptMatch[2]
      const ignoredLoopback = isLoopbackAddress(ip) && (
        ctx.ignoreLocalhost === true ||
        (ctx.ignoreLocalhostPrograms || []).some(p => p.toLowerCase() === 'ssh' || p.toLowerCase() === 'sshd')
      )
      if (!ignoredLoopback && !knownIps.has(ip)) {
        knownIps.add(ip)
        acceptedNewIp.push({ user, ip })
      }
      continue
    }

    if (/sudo:.*(?:authentication failure|incorrect password attempts)/i.test(line)) {
      sudoFailures++
    }
  }

  const events: WatchEvent[] = []
  for (const [ip, count] of failedByIp.entries()) {
    const severity: WatchSeverity = count >= 5 ? 'high' : 'low'
    const label = count >= 5 ? 'SSH brute-force attempt' : 'SSH authentication failure'
    events.push(
      makeEvent(
        'auth',
        severity,
        `${label} from ${ip} (${count}x)`,
        `Detected ${count} failed SSH login attempt(s) from ${ip}.`,
        `auth:ssh-fail:${ip}`,
        nowIso,
        { ip, count }
      )
    )
  }

  for (const login of acceptedNewIp) {
    const severity: WatchSeverity = login.user === 'root' ? 'high' : 'medium'
    events.push(
      makeEvent(
        'auth',
        severity,
        `New SSH login for ${login.user} from ${login.ip}`,
        `Accepted SSH login for user "${login.user}" from previously unseen IP ${login.ip}.`,
        `auth:ssh-accept:${login.user}:${login.ip}`,
        nowIso,
        login
      )
    )
  }

  if (sudoFailures > 0) {
    events.push(
      makeEvent(
        'auth',
        'medium',
        `Sudo authentication failure (${sudoFailures}x)`,
        `Detected ${sudoFailures} failed sudo authentication attempt(s).`,
        'auth:sudo-fail',
        nowIso,
        { count: sudoFailures }
      )
    )
  }

  return {
    events,
    latestTimestamp,
    updatedKnownAuthIps: [...knownIps]
  }
}

export function collectPersistenceSnapshot(ctx: CollectorContext = {}): PersistenceEntry[] {
  const runner = ctx.runner ?? defaultWatchRunner
  const platform = ctx.platform ?? process.platform
  const homeDir = ctx.homeDir ?? os.homedir()
  const entries: PersistenceEntry[] = []

  const authKeysPath = path.join(homeDir, '.ssh', 'authorized_keys')
  if (fs.existsSync(authKeysPath)) {
    try {
      const lines = fs.readFileSync(authKeysPath, 'utf8')
        .split('\n')
        .map(l => l.trim())
        .filter(l => l && !l.startsWith('#'))
      for (const line of lines) {
        const parts = line.split(/\s+/)
        const label = parts[2] || parts[0] || 'ssh-key'
        entries.push({
          kind: 'authorized_keys',
          target: authKeysPath,
          hash: sha256Short(line),
          summary: `SSH key (${label})`
        })
      }
    } catch {
      // Ignore unreadable authorized_keys
    }
  }

  const cronRes = runner('crontab', ['-l'])
  if (cronRes.status === 0 && cronRes.stdout.trim()) {
    const lines = cronRes.stdout
      .split('\n')
      .map(l => l.trim())
      .filter(l => l && !l.startsWith('#'))
    for (const line of lines) {
      entries.push({
        kind: 'crontab',
        target: 'user-crontab',
        hash: sha256Short(line),
        summary: line.length > 80 ? `${line.slice(0, 77)}...` : line
      })
    }
  }

  const serviceDir = platform === 'darwin'
    ? path.join(homeDir, 'Library', 'LaunchAgents')
    : path.join(homeDir, '.config', 'systemd', 'user')
  const serviceKind = platform === 'darwin' ? 'launch_agent' : 'systemd_user'
  const serviceExt = platform === 'darwin' ? '.plist' : '.service'

  if (fs.existsSync(serviceDir)) {
    try {
      for (const file of fs.readdirSync(serviceDir)) {
        if (!file.endsWith(serviceExt)) continue
        const fullPath = path.join(serviceDir, file)
        try {
          const content = fs.readFileSync(fullPath, 'utf8')
          entries.push({
            kind: serviceKind,
            target: fullPath,
            hash: sha256Short(content),
            summary: file
          })
        } catch {
          // Ignore unreadable unit/plist
        }
      }
    } catch {
      // Ignore unreadable directory
    }
  }

  const addFilePersistence = (kind: PersistenceEntry['kind'], filePath: string, summary: string) => {
    if (!fs.existsSync(filePath)) return
    try {
      const content = fs.readFileSync(filePath, 'utf8')
      entries.push({
        kind,
        target: filePath,
        hash: sha256Short(content),
        summary
      })
    } catch {
      // Ignore unreadable file
    }
  }

  for (const rcFile of ['.bashrc', '.bash_profile', '.zshrc', '.zprofile', '.profile']) {
    addFilePersistence('shell_rc', path.join(homeDir, rcFile), rcFile)
  }

  addFilePersistence('ssh_rc', path.join(homeDir, '.ssh', 'rc'), '.ssh/rc')

  const autostartDir = path.join(homeDir, '.config', 'autostart')
  if (fs.existsSync(autostartDir)) {
    try {
      for (const file of fs.readdirSync(autostartDir)) {
        if (!file.endsWith('.desktop')) continue
        addFilePersistence('autostart', path.join(autostartDir, file), file)
      }
    } catch {
      // Ignore unreadable autostart directory
    }
  }

  const halPersistenceDir = ctx.halDir || path.join(homeDir, '.hal')
  addFilePersistence('hal_persistence', path.join(halPersistenceDir, 'recipes.yaml'), 'recipes.yaml')
  const routinesDir = path.join(halPersistenceDir, 'routines')
  if (fs.existsSync(routinesDir)) {
    try {
      for (const file of fs.readdirSync(routinesDir)) {
        if (!file.endsWith('.md')) continue
        addFilePersistence('hal_persistence', path.join(routinesDir, file), `routines/${file}`)
      }
    } catch {
      // Ignore unreadable routines directory
    }
  }

  return entries
}

export function diffPersistenceBaseline(
  current: PersistenceEntry[],
  baselinePersistence: PersistenceEntry[],
  nowIso = new Date().toISOString()
): WatchEvent[] {
  const baselineKeys = new Set(baselinePersistence.map(p => `${p.kind}:${p.target}:${p.hash}`))
  const events: WatchEvent[] = []

  for (const entry of current) {
    const key = `${entry.kind}:${entry.target}:${entry.hash}`
    if (baselineKeys.has(key)) continue
    events.push(
      makeEvent(
        'persistence',
        'high',
        `New persistence entry (${entry.kind}): ${entry.summary}`,
        `Detected new or modified ${entry.kind} entry at ${entry.target}: ${entry.summary}`,
        `persistence:${key}`,
        nowIso,
        { kind: entry.kind, target: entry.target, summary: entry.summary }
      )
    )
  }
  return events
}

const TEMP_EXEC_DIR_RE = /^\/(?:tmp|var\/tmp|dev\/shm|run\/user)(?:\/|$)/
const KERNEL_THREAD_NAME_RE = /^\[(?:kworker|ksoftirqd|migration|kthreadd|rcu_|watchdog|kswapd|jbd2|loop)/i
const SYSTEM_DAEMON_NAMES = new Set(['sshd', 'systemd', 'cron', 'crond', 'init', 'sudo'])

const SUSPICIOUS_CMDLINE_RULES: Array<{
  id: string
  severity: WatchSeverity
  title: string
  pattern: RegExp
}> = [
  {
    id: 'reverse-shell-devtcp',
    severity: 'high',
    title: 'Interactive /dev/tcp or /dev/udp shell',
    pattern: /\/dev\/(?:tcp|udp)\/[^/\s]+\/\d+/i
  },
  {
    id: 'reverse-shell-netcat',
    severity: 'high',
    title: 'Netcat/ncat reverse shell execution',
    pattern: /\b(?:nc|ncat|netcat)\b[^\n]*\s-(?:e|c)\s+/i
  },
  {
    id: 'reverse-shell-inline-socket',
    severity: 'high',
    title: 'Inline interpreter socket shell',
    pattern: /\b(?:python(?:\d+(?:\.\d+)*)?|perl|ruby|php)\b[^\n]*\s-(?:c|e|r)\s+[^\n]*socket[^\n]*(?:dup2|pty\.spawn|subprocess|\/bin\/(?:ba)?sh)/i
  },
  {
    id: 'crypto-miner',
    severity: 'high',
    title: 'Crypto-miner process or stratum pool flags',
    pattern: /(?:stratum\+(?:tcp|ssl):\/\/|--donate-level\b|\bxmrig\b)/i
  },
  {
    id: 'curl-pipe-shell',
    severity: 'medium',
    title: 'Remote script piped directly to shell',
    pattern: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh|python(?:\d+(?:\.\d+)*)?)\b/i
  },
  {
    id: 'base64-pipe-shell',
    severity: 'medium',
    title: 'Base64-decoded payload piped to shell',
    pattern: /\bbase64\b[^\n|]*(?:-d|--decode)[^\n|]*\|\s*(?:sh|bash|zsh|python(?:\d+(?:\.\d+)*)?|perl)\b/i
  }
]

function defaultReadProcessExe(pid: number): string | null {
  if (process.platform !== 'linux' || !Number.isInteger(pid) || pid <= 0) return null
  try {
    return fs.readlinkSync(`/proc/${pid}/exe`)
  } catch {
    return null
  }
}

function deriveCommFromCmdline(cmdline: string): string {
  const trimmed = cmdline.trim()
  if (!trimmed) return 'unknown'
  const firstToken = trimmed.split(/\s+/)[0] || ''
  if (firstToken.startsWith('[') && firstToken.endsWith(']')) {
    return firstToken
  }
  const clean = firstToken.replace(/:$/, '')
  return path.basename(clean) || clean || 'unknown'
}

export function parsePsOutput(stdout: string, ctx: CollectorContext = {}): ProcessEntry[] {
  const entries: ProcessEntry[] = []
  const platform = ctx.platform ?? process.platform
  const readExe = ctx.readProcessExe ?? (ctx.runner && platform !== 'linux' ? (() => null) : (ctx.runner ? (() => null) : defaultReadProcessExe))

  for (const rawLine of stdout.split('\n')) {
    const line = rawLine.trim()
    if (!line) continue
    const match = line.match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/)
    if (!match) continue
    const pid = parseInt(match[1], 10)
    const ppid = parseInt(match[2], 10)
    const user = match[3]
    const cmdline = match[4].trim()
    if (!Number.isInteger(pid) || pid <= 0 || !cmdline) continue

    const comm = deriveCommFromCmdline(cmdline)
    const rawExe = readExe(pid)
    let exePath: string | undefined
    let deletedExe = false

    if (rawExe) {
      if (rawExe.endsWith(' (deleted)')) {
        deletedExe = true
        exePath = rawExe.slice(0, -' (deleted)'.length)
      } else {
        exePath = rawExe
      }
    } else {
      const firstToken = cmdline.split(/\s+/)[0] || ''
      if (firstToken.startsWith('/')) {
        exePath = firstToken
      }
    }

    entries.push({
      pid,
      ...(Number.isInteger(ppid) ? { ppid } : {}),
      user,
      comm,
      ...(exePath ? { exePath } : {}),
      ...(deletedExe ? { deletedExe } : {}),
      cmdline
    })
  }
  return entries
}

export function collectProcessesSnapshot(ctx: CollectorContext = {}): ProcessEntry[] {
  const runner = ctx.runner ?? defaultWatchRunner
  const res = runner('ps', ['-eo', 'pid=,ppid=,user=,args='])
  if (res.status === 0 && res.stdout.trim()) {
    return parsePsOutput(res.stdout, ctx)
  }
  return []
}

function analyzeSingleProcess(entry: ProcessEntry, nowIso: string): WatchEvent[] {
  const events: WatchEvent[] = []
  const commLower = entry.comm.toLowerCase()

  if (entry.deletedExe) {
    events.push(
      makeEvent(
        'processes',
        'high',
        `Process running from deleted binary (${entry.comm})`,
        `PID ${entry.pid} (${entry.user || 'unknown'}) is executing "${entry.exePath || entry.comm}" which has been deleted from disk.`,
        `processes:deleted-exe:${entry.comm}:${entry.exePath || entry.comm}`,
        nowIso,
        { pid: entry.pid, user: entry.user, comm: entry.comm, exePath: entry.exePath, cmdline: entry.cmdline }
      )
    )
  }

  if (KERNEL_THREAD_NAME_RE.test(entry.comm) && entry.exePath) {
    events.push(
      makeEvent(
        'processes',
        'high',
        `Process masquerading as kernel thread ${entry.comm}`,
        `PID ${entry.pid} uses kernel-thread name ${entry.comm} but resolves to executable "${entry.exePath}".`,
        `processes:masquerade:${entry.comm}:${entry.exePath}`,
        nowIso,
        { pid: entry.pid, user: entry.user, comm: entry.comm, exePath: entry.exePath, cmdline: entry.cmdline }
      )
    )
  } else if (SYSTEM_DAEMON_NAMES.has(commLower) && entry.exePath && TEMP_EXEC_DIR_RE.test(entry.exePath)) {
    events.push(
      makeEvent(
        'processes',
        'high',
        `Process masquerading as ${entry.comm} from temp path`,
        `PID ${entry.pid} is named "${entry.comm}" but executing from "${entry.exePath}".`,
        `processes:masquerade:${entry.comm}:${entry.exePath}`,
        nowIso,
        { pid: entry.pid, user: entry.user, comm: entry.comm, exePath: entry.exePath, cmdline: entry.cmdline }
      )
    )
  } else if (entry.exePath && TEMP_EXEC_DIR_RE.test(entry.exePath)) {
    const inDevShm = entry.exePath.startsWith('/dev/shm')
    events.push(
      makeEvent(
        'processes',
        inDevShm ? 'high' : 'medium',
        `Process executing from temporary path (${entry.comm})`,
        `PID ${entry.pid} (${entry.user || 'unknown'}) is running "${entry.exePath}".`,
        `processes:temp-exec:${entry.exePath}`,
        nowIso,
        { pid: entry.pid, user: entry.user, comm: entry.comm, exePath: entry.exePath, cmdline: entry.cmdline }
      )
    )
  }

  for (const rule of SUSPICIOUS_CMDLINE_RULES) {
    if (rule.pattern.test(entry.cmdline)) {
      events.push(
        makeEvent(
          'processes',
          rule.severity,
          `${rule.title} (${entry.comm})`,
          `PID ${entry.pid} (${entry.user || 'unknown'}) matched suspicious command pattern: ${entry.cmdline.slice(0, 200)}`,
          `processes:cmdline:${rule.id}:${entry.comm}`,
          nowIso,
          { pid: entry.pid, user: entry.user, comm: entry.comm, rule: rule.id, cmdline: entry.cmdline }
        )
      )
    }
  }

  return events
}

export function analyzeProcesses(
  entries: ProcessEntry[],
  options: { ignoredProcessPrograms?: string[], selfPid?: number } = {},
  nowIso = new Date().toISOString()
): WatchEvent[] {
  const ignored = new Set((options.ignoredProcessPrograms || []).map(p => p.toLowerCase()))
  const selfPid = options.selfPid ?? process.pid
  const events: WatchEvent[] = []
  const seenFingerprints = new Set<string>()

  for (const entry of entries) {
    if (entry.pid === selfPid) continue
    const commLower = entry.comm.toLowerCase()
    const exeBaseLower = entry.exePath ? path.basename(entry.exePath).toLowerCase() : ''
    if (ignored.has(commLower) || (exeBaseLower && ignored.has(exeBaseLower))) {
      continue
    }
    for (const ev of analyzeSingleProcess(entry, nowIso)) {
      if (!seenFingerprints.has(ev.fingerprint)) {
        seenFingerprints.add(ev.fingerprint)
        events.push(ev)
      }
    }
  }

  return events
}
