import { spawn } from 'child_process'
import * as fs from 'fs'
import * as path from 'path'
import {
  Config,
  getCveSecurityConfig,
  getHalDir,
  loadConfig
} from '../config'
import { CommandRunner } from './sbom'
import {
  checkOsvScannerAvailable,
  isPackageInstallCommand,
  PACKAGE_MANIFEST_FILES
} from './scanner'
import {
  getSecurityDir,
  listTrackedWorkspaces,
  readCveTrigger,
  registerTrackedWorkspace,
  triggerCveRescan
} from './state'
import {
  getCachedCveSummary,
  runCveScan
} from './index'
import {
  CveFinding,
  CveServiceStatus
} from './types'

interface CveServiceMetadata {
  pid: number
  startedAt: string
  lastCycleAt?: string
  intervalMinutes: number
}

export function getCveServicePidPath(halDir?: string): string {
  return path.join(getSecurityDir(halDir), 'cve-service.pid')
}

export function getCveServiceMetaPath(halDir?: string): string {
  return path.join(getSecurityDir(halDir), 'cve-service.json')
}

export function getCveServiceLogPath(halDir?: string): string {
  const baseDir = halDir || getHalDir()
  return path.join(baseDir, 'logs', 'cve-service', 'service.log')
}

export function readCveServiceLogs(options: {
  halDir?: string
  limit?: number
} = {}): { logFile: string, lines: string[] } {
  const logFile = getCveServiceLogPath(options.halDir)
  if (!fs.existsSync(logFile)) {
    return { logFile, lines: [] }
  }
  const allLines = fs.readFileSync(logFile, 'utf8')
    .split('\n')
    .map(l => l.trimEnd())
    .filter(Boolean)
  const limit = options.limit ?? 50
  const lines = limit > 0 && allLines.length > limit
    ? allLines.slice(allLines.length - limit)
    : allLines
  return { logFile, lines }
}

export function clearCveServiceLogs(options: {
  halDir?: string
} = {}): { logFile: string, cleared: boolean } {
  const logFile = getCveServiceLogPath(options.halDir)
  if (!fs.existsSync(logFile)) {
    return { logFile, cleared: false }
  }
  fs.writeFileSync(logFile, '', 'utf8')
  return { logFile, cleared: true }
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function readServiceMeta(halDir?: string): CveServiceMetadata | null {
  const metaPath = getCveServiceMetaPath(halDir)
  if (!fs.existsSync(metaPath)) return null
  try {
    return JSON.parse(fs.readFileSync(metaPath, 'utf8')) as CveServiceMetadata
  } catch {
    return null
  }
}

function writeServiceMeta(meta: CveServiceMetadata, halDir?: string): void {
  const metaPath = getCveServiceMetaPath(halDir)
  fs.mkdirSync(path.dirname(metaPath), { recursive: true })
  fs.writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
}

function appendServiceLog(message: string, halDir?: string): void {
  const logPath = getCveServiceLogPath(halDir)
  fs.mkdirSync(path.dirname(logPath), { recursive: true })
  const line = `[${new Date().toISOString()}] ${message}\n`
  fs.appendFileSync(logPath, line, 'utf8')
}

export function getCveServiceStatus(options: {
  halDir?: string
  config?: Config
  configPath?: string
  runner?: CommandRunner
} = {}): CveServiceStatus {
  const halDir = options.halDir || getHalDir()
  const config = options.config || loadConfig(options.configPath)
  const cveConfig = getCveSecurityConfig(config)
  const pidPath = getCveServicePidPath(halDir)
  const meta = readServiceMeta(halDir)

  let running = false
  let pid: number | undefined

  if (fs.existsSync(pidPath)) {
    const parsedPid = parseInt(fs.readFileSync(pidPath, 'utf8').trim(), 10)
    if (isPidAlive(parsedPid)) {
      running = true
      pid = parsedPid
    } else {
      fs.unlinkSync(pidPath)
    }
  }

  const osv = checkOsvScannerAvailable(cveConfig.osvScannerPath, options.runner)

  return {
    running,
    ...(pid !== undefined ? { pid } : {}),
    ...(meta?.startedAt ? { startedAt: meta.startedAt } : {}),
    ...(meta?.lastCycleAt ? { lastCycleAt: meta.lastCycleAt } : {}),
    intervalMinutes: meta?.intervalMinutes ?? cveConfig.intervalMinutes,
    osvScannerAvailable: osv.available,
    trackedWorkspaces: listTrackedWorkspaces(halDir),
    logFile: getCveServiceLogPath(halDir)
  }
}

export function runCveServiceCycle(options: {
  halDir?: string
  config?: Config
  configPath?: string
  runner?: CommandRunner
} = {}): { scannedWorkspaces: number, newFindings: CveFinding[], osvScannerAvailable: boolean } {
  const halDir = options.halDir || getHalDir()
  const config = options.config || loadConfig(options.configPath)
  const cveConfig = getCveSecurityConfig(config)

  if (!cveConfig.enabled) {
    return { scannedWorkspaces: 0, newFindings: [], osvScannerAvailable: false }
  }

  const osv = checkOsvScannerAvailable(cveConfig.osvScannerPath, options.runner)
  if (!osv.available) {
    appendServiceLog(`osv-scanner not found (${osv.binaryPath}). ${osv.installHint}`, halDir)
    return { scannedWorkspaces: 0, newFindings: [], osvScannerAvailable: false }
  }

  const workspaces = listTrackedWorkspaces(halDir)
  const allNewFindings: CveFinding[] = []
  let scannedToolchain = false

  for (const ws of workspaces) {
    const report = runCveScan({
      workspacePath: ws,
      includeToolchain: !scannedToolchain && cveConfig.scanToolchain,
      includeBrew: !scannedToolchain && cveConfig.scanBrew,
      config,
      halDir,
      runner: options.runner,
      registerWorkspace: false
    })
    scannedToolchain = true
    allNewFindings.push(...report.newFindings)
  }

  if (workspaces.length === 0 && (cveConfig.scanToolchain || cveConfig.scanBrew)) {
    const report = runCveScan({
      workspacePath: process.cwd(),
      includeToolchain: cveConfig.scanToolchain,
      includeBrew: cveConfig.scanBrew,
      config,
      halDir,
      runner: options.runner,
      registerWorkspace: false
    })
    allNewFindings.push(...report.newFindings)
  }

  const meta = readServiceMeta(halDir)
  if (meta) {
    meta.lastCycleAt = new Date().toISOString()
    writeServiceMeta(meta, halDir)
  }

  appendServiceLog(
    `Cycle complete: scanned ${workspaces.length} workspace(s), ${allNewFindings.length} new finding(s).`,
    halDir
  )

  return {
    scannedWorkspaces: workspaces.length,
    newFindings: allNewFindings,
    osvScannerAvailable: true
  }
}

export function startCveService(options: {
  halDir?: string
  config?: Config
  configPath?: string
  entryScript?: string
} = {}): { started: boolean, alreadyRunning: boolean, pid?: number, message: string } {
  const halDir = options.halDir || getHalDir()
  const config = options.config || loadConfig(options.configPath)
  const cveConfig = getCveSecurityConfig(config)

  if (!cveConfig.enabled) {
    return {
      started: false,
      alreadyRunning: false,
      message: 'CVE security checking is disabled in config (security.cve.enabled: false).'
    }
  }

  const current = getCveServiceStatus({ halDir, config })
  if (current.running && current.pid) {
    return {
      started: false,
      alreadyRunning: true,
      pid: current.pid,
      message: `CVE background service is already running (PID ${current.pid}).`
    }
  }

  const securityDir = getSecurityDir(halDir)
  fs.mkdirSync(securityDir, { recursive: true })
  const logPath = getCveServiceLogPath(halDir)
  fs.mkdirSync(path.dirname(logPath), { recursive: true })
  const outFd = fs.openSync(logPath, 'a')

  const entryScript = options.entryScript || process.argv[1]
  const child = spawn(
    process.execPath,
    [entryScript, 'security', 'cve', 'run'],
    {
      detached: true,
      stdio: ['ignore', outFd, outFd],
      env: {
        ...process.env,
        HAL_CVE_SERVICE_HAL_DIR: halDir,
        ...(options.configPath ? { HAL_CONFIG_FILE: options.configPath } : {})
      }
    }
  )

  fs.closeSync(outFd)

  if (!child.pid) {
    throw new Error('Failed to start CVE background service process.')
  }

  child.unref()

  const pidPath = getCveServicePidPath(halDir)
  fs.writeFileSync(pidPath, `${child.pid}\n`, 'utf8')
  writeServiceMeta({
    pid: child.pid,
    startedAt: new Date().toISOString(),
    intervalMinutes: cveConfig.intervalMinutes
  }, halDir)

  return {
    started: true,
    alreadyRunning: false,
    pid: child.pid,
    message: `Started CVE background service (PID ${child.pid}, interval ${cveConfig.intervalMinutes}m).`
  }
}

export function stopCveService(halDir?: string): { stopped: boolean, pid?: number, message: string } {
  const baseDir = halDir || getHalDir()
  const pidPath = getCveServicePidPath(baseDir)

  if (!fs.existsSync(pidPath)) {
    return { stopped: false, message: 'CVE background service is not running.' }
  }

  const pid = parseInt(fs.readFileSync(pidPath, 'utf8').trim(), 10)
  fs.unlinkSync(pidPath)

  if (!isPidAlive(pid)) {
    return { stopped: false, message: 'CVE background service was not running (cleaned stale PID file).' }
  }

  process.kill(pid, 'SIGTERM')
  return {
    stopped: true,
    pid,
    message: `Stopped CVE background service (PID ${pid}).`
  }
}

export function formatCveStatusBarSummary(findings: CveFinding[]): string | null {
  if (findings.length === 0) return null
  const primary = findings[0]
  const pkgLabel = `${primary.packageName}@${primary.packageVersion}`
  const fixLabel = primary.fixedVersions.length > 0
    ? ` → fix: ${primary.fixedVersions[0]}`
    : ''
  const uniquePackages = new Set(findings.map(f => `${f.packageName}@${f.packageVersion}`)).size
  const extraPkgs = uniquePackages > 1 ? ` (+${uniquePackages - 1} pkg)` : ''
  return `CVE: ${findings.length} ${primary.severity}+ in ${pkgLabel}${fixLabel}${extraPkgs} • hal security cve list`
}

export function getWorkspaceCveStatusBarSummary(options: {
  workspacePath: string
  halDir?: string
  config?: Config
  configPath?: string
}): string | null {
  const summary = getCachedCveSummary(options)
  return formatCveStatusBarSummary([...summary.workspaceFindings, ...summary.toolchainFindings])
}

export interface CveWatcherHandle {
  close: () => void
}

export function createFileChangeWatcher(
  dir: string,
  targetFilename: string,
  onChange: () => void,
  options: {
    debounceMs?: number
    pollIntervalMs?: number
    watchFn?: typeof fs.watch
  } = {}
): CveWatcherHandle {
  const targetPath = path.join(dir, targetFilename)
  const debounceMs = options.debounceMs ?? 0
  const pollIntervalMs = options.pollIntervalMs ?? 1000
  const watchFn = options.watchFn ?? fs.watch
  fs.mkdirSync(dir, { recursive: true })
  let timer: ReturnType<typeof setTimeout> | null = null

  const fire = () => {
    if (debounceMs <= 0) {
      onChange()
      return
    }
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      onChange()
    }, debounceMs)
  }

  try {
    const watcher = watchFn(dir, { persistent: false }, (_eventType, filename) => {
      if (String(filename) === targetFilename) {
        fire()
      }
    })
    watcher.once('close', () => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
    })
    return watcher
  } catch {
    let lastMtime = fs.existsSync(targetPath) ? fs.statSync(targetPath).mtimeMs : 0
    const poll = setInterval(() => {
      const nextMtime = fs.existsSync(targetPath) ? fs.statSync(targetPath).mtimeMs : 0
      if (nextMtime !== lastMtime) {
        lastMtime = nextMtime
        fire()
      }
    }, pollIntervalMs)
    poll.unref?.()
    return {
      close: () => {
        clearInterval(poll)
        if (timer) {
          clearTimeout(timer)
          timer = null
        }
      }
    }
  }
}

export function watchCveStateChanges(
  onUpdate: () => void,
  halDir?: string,
  pollIntervalMs: number = 1000,
  watchFn: typeof fs.watch = fs.watch
): CveWatcherHandle {
  return createFileChangeWatcher(getSecurityDir(halDir), 'cve-state.json', onUpdate, {
    debounceMs: 50,
    pollIntervalMs,
    watchFn
  })
}

export function initializeSessionCveMonitoring(options: {
  workspacePath: string
  halDir?: string
  config?: Config
  configPath?: string
  runner?: CommandRunner
  entryScript?: string
} ): string | null {
  const halDir = options.halDir || getHalDir()
  const config = options.config || loadConfig(options.configPath)
  const cveConfig = getCveSecurityConfig(config)
  if (!cveConfig.enabled) return null

  registerTrackedWorkspace(options.workspacePath, halDir)

  const osv = checkOsvScannerAvailable(cveConfig.osvScannerPath, options.runner)
  if (!osv.available) {
    return `CVE checks: osv-scanner not found. ${osv.installHint} (${osv.disableHint})`
  }

  if (cveConfig.autoStartService) {
    const startRes = startCveService({
      halDir,
      config,
      configPath: options.configPath,
      entryScript: options.entryScript
    })
    if (startRes.alreadyRunning && (cveConfig.scanToolchain || cveConfig.scanBrew)) {
      triggerCveRescan(options.workspacePath, 'session:reload', halDir)
    }
  }

  const summary = getCachedCveSummary({
    workspacePath: options.workspacePath,
    halDir,
    config,
    configPath: options.configPath
  })
  const total = summary.workspaceFindings.length + summary.toolchainFindings.length
  if (total > 0) {
    return `CVE alert: ${total} ${cveConfig.minSeverity}+ vulnerability(ies) in current workspace/toolchain (run 'hal security cve list')`
  }
  return null
}

export function notifySessionCommandCompleted(
  workspacePath: string,
  command: string,
  exitCode: number,
  halDir?: string
): boolean {
  if (exitCode !== 0 || !isPackageInstallCommand(command)) {
    return false
  }
  triggerCveRescan(workspacePath, `command:${command.slice(0, 80)}`, halDir)
  return true
}

export function ensureCveServiceRunning(options: {
  halDir?: string
  config?: Config
  configPath?: string
} = {}): { started: boolean, alreadyRunning: boolean, pid?: number, message: string } {
  const config = options.config || loadConfig(options.configPath)
  const cveConfig = getCveSecurityConfig(config)
  if (!cveConfig.enabled || !cveConfig.autoStartService) {
    return {
      started: false,
      alreadyRunning: false,
      message: 'CVE service auto-start is disabled.'
    }
  }
  return startCveService(options)
}

export function runCveTriggeredScan(options: {
  workspacePath: string
  reason: string
  halDir?: string
  config?: Config
  configPath?: string
  runner?: CommandRunner
}): { newFindings: CveFinding[], osvScannerAvailable: boolean } {
  const halDir = options.halDir || getHalDir()
  const config = options.config || loadConfig(options.configPath)
  const cveConfig = getCveSecurityConfig(config)
  if (!cveConfig.enabled) {
    return { newFindings: [], osvScannerAvailable: false }
  }

  const osv = checkOsvScannerAvailable(cveConfig.osvScannerPath, options.runner)
  if (!osv.available) {
    return { newFindings: [], osvScannerAvailable: false }
  }

  const includeToolchainAndBrew = /\b(?:brew|reload|startup)\b/i.test(options.reason)
  const report = runCveScan({
    workspacePath: options.workspacePath,
    includeToolchain: includeToolchainAndBrew ? cveConfig.scanToolchain : false,
    includeBrew: includeToolchainAndBrew ? cveConfig.scanBrew : false,
    config,
    halDir,
    runner: options.runner,
    registerWorkspace: true
  })

  appendServiceLog(
    `Triggered scan (${options.reason}) for ${report.workspacePath}: ${report.totalFindings} finding(s), ${report.newFindings.length} new.`,
    halDir
  )

  return {
    newFindings: report.newFindings,
    osvScannerAvailable: true
  }
}

export function runCveServiceLoop(options: {
  halDir?: string
  configPath?: string
  debounceMs?: number
  pollIntervalMs?: number
  runner?: CommandRunner
  watchFn?: typeof fs.watch
} = {}): { stop: () => void } {
  const halDir = options.halDir || process.env.HAL_CVE_SERVICE_HAL_DIR || getHalDir()
  const configPath = options.configPath || process.env.HAL_CONFIG_FILE
  const config = loadConfig(configPath)
  const cveConfig = getCveSecurityConfig(config)
  const debounceMs = options.debounceMs ?? 3000
  const pollIntervalMs = options.pollIntervalMs ?? 2000

  const pidPath = getCveServicePidPath(halDir)
  fs.mkdirSync(path.dirname(pidPath), { recursive: true })
  fs.writeFileSync(pidPath, `${process.pid}\n`, 'utf8')
  writeServiceMeta({
    pid: process.pid,
    startedAt: new Date().toISOString(),
    intervalMinutes: cveConfig.intervalMinutes
  }, halDir)

  appendServiceLog(`CVE service loop started (PID ${process.pid}, interval ${cveConfig.intervalMinutes}m).`, halDir)

  const watchers = new Map<string, CveWatcherHandle>()
  const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>()

  const scheduleWorkspaceScan = (workspacePath: string, reason: string) => {
    const resolved = path.resolve(workspacePath)
    const existing = debounceTimers.get(resolved)
    if (existing) {
      clearTimeout(existing)
    }
    const timer = setTimeout(() => {
      debounceTimers.delete(resolved)
      try {
        runCveTriggeredScan({
          workspacePath: resolved,
          reason,
          halDir,
          configPath,
          runner: options.runner
        })
      } catch (err) {
        appendServiceLog(`Triggered scan error: ${err instanceof Error ? err.message : String(err)}`, halDir)
      }
    }, debounceMs)
    debounceTimers.set(resolved, timer)
  }

  const syncWorkspaceWatchers = () => {
    const tracked = new Set(listTrackedWorkspaces(halDir))
    for (const [watchedPath, watcher] of watchers.entries()) {
      if (watchedPath !== '__security_dir__' && !tracked.has(watchedPath)) {
        watcher.close()
        watchers.delete(watchedPath)
      }
    }
    for (const ws of tracked) {
      if (watchers.has(ws) || !fs.existsSync(ws)) continue
      try {
        const watchFn = options.watchFn ?? fs.watch
        const watcher = watchFn(ws, { persistent: false }, (_eventType, filename) => {
          if (!filename) return
          const base = path.basename(String(filename))
          if (PACKAGE_MANIFEST_FILES.has(base)) {
            scheduleWorkspaceScan(ws, `file:${base}`)
          }
        })
        watchers.set(ws, watcher)
      } catch {
        // Fallback: secDir trigger watcher / periodic cycle still covers this workspace
      }
    }
  }

  const secDir = getSecurityDir(halDir)
  const secWatcher = createFileChangeWatcher(
    secDir,
    'cve-trigger.json',
    () => {
      const trigger = readCveTrigger(halDir)
      if (trigger) {
        scheduleWorkspaceScan(trigger.workspacePath, trigger.reason)
      }
    },
    { pollIntervalMs, watchFn: options.watchFn }
  )
  watchers.set('__security_dir__', secWatcher)

  const executeCycle = () => {
    try {
      syncWorkspaceWatchers()
      runCveServiceCycle({ halDir, configPath, runner: options.runner })
    } catch (err) {
      appendServiceLog(`Cycle error: ${err instanceof Error ? err.message : String(err)}`, halDir)
    }
  }

  executeCycle()

  const intervalMs = Math.max(1, cveConfig.intervalMinutes) * 60 * 1000
  const timer = setInterval(executeCycle, intervalMs)

  const onSignal = () => {
    stop()
    process.exit(0)
  }

  const stop = () => {
    process.off('SIGTERM', onSignal)
    process.off('SIGINT', onSignal)
    clearInterval(timer)
    for (const t of debounceTimers.values()) {
      clearTimeout(t)
    }
    debounceTimers.clear()
    for (const w of watchers.values()) {
      w.close()
    }
    watchers.clear()
    if (fs.existsSync(pidPath)) {
      const currentPid = parseInt(fs.readFileSync(pidPath, 'utf8').trim(), 10)
      if (currentPid === process.pid) {
        fs.unlinkSync(pidPath)
      }
    }
    appendServiceLog(`CVE service loop stopped (PID ${process.pid}).`, halDir)
  }

  process.once('SIGTERM', onSignal)
  process.once('SIGINT', onSignal)

  return { stop }
}
