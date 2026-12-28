import { spawn } from 'child_process'
import * as fs from 'fs'
import * as path from 'path'
import {
  Config,
  getHalDir,
  getWatchSecurityConfig,
  loadConfig
} from '../config'
import { WatchCommandRunner } from './collectors'
import { runWatchSweep } from './index'
import {
  getWatchDir,
  getWatchEventsPath,
  getWatchServiceLogPath,
  getWatchServiceMetaPath,
  getWatchServicePidPath
} from './state'
import type {
  WatchCollectorId,
  WatchServiceStatus,
  WatchSweepResult
} from './types'

interface WatchServiceMetadata {
  pid: number
  startedAt: string
  lastCycleAt?: string
  intervalSeconds: number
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

function readServiceMeta(halDir?: string): WatchServiceMetadata | null {
  const metaPath = getWatchServiceMetaPath(halDir)
  if (!fs.existsSync(metaPath)) return null
  try {
    return JSON.parse(fs.readFileSync(metaPath, 'utf8')) as WatchServiceMetadata
  } catch {
    return null
  }
}

function writeServiceMeta(meta: WatchServiceMetadata, halDir?: string): void {
  const metaPath = getWatchServiceMetaPath(halDir)
  fs.mkdirSync(path.dirname(metaPath), { recursive: true })
  fs.writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
}

function appendServiceLog(message: string, halDir?: string): void {
  const logPath = getWatchServiceLogPath(halDir)
  fs.mkdirSync(path.dirname(logPath), { recursive: true })
  fs.appendFileSync(logPath, `[${new Date().toISOString()}] ${message}\n`, 'utf8')
}

export function getWatchServiceStatus(options: {
  halDir?: string
  config?: Config
  configPath?: string
} = {}): WatchServiceStatus {
  const halDir = options.halDir || getHalDir()
  const config = options.config || loadConfig(options.configPath)
  const watchConfig = getWatchSecurityConfig(config)
  const pidPath = getWatchServicePidPath(halDir)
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

  const watchers: WatchCollectorId[] = (['ports', 'auth', 'persistence', 'processes'] as WatchCollectorId[])
    .filter(w => watchConfig.watchers[w])

  return {
    running,
    ...(pid !== undefined ? { pid } : {}),
    ...(meta?.startedAt ? { startedAt: meta.startedAt } : {}),
    ...(meta?.lastCycleAt ? { lastCycleAt: meta.lastCycleAt } : {}),
    intervalSeconds: meta?.intervalSeconds ?? watchConfig.intervalSeconds,
    notifyInShell: Boolean(process.env.HAL_SHELL_SOCKET),
    watchers,
    logFile: getWatchServiceLogPath(halDir),
    eventsFile: getWatchEventsPath(halDir)
  }
}

export function startWatchService(options: {
  halDir?: string
  config?: Config
  configPath?: string
  entryScript?: string
  socketPath?: string
} = {}): { started: boolean, alreadyRunning: boolean, pid?: number, message: string } {
  const halDir = options.halDir || getHalDir()
  const config = options.config || loadConfig(options.configPath)
  const watchConfig = getWatchSecurityConfig(config)

  if (!watchConfig.enabled) {
    return {
      started: false,
      alreadyRunning: false,
      message: 'Security watch is disabled in config.'
    }
  }

  const current = getWatchServiceStatus({ halDir, config })
  if (current.running && current.pid) {
    return {
      started: false,
      alreadyRunning: true,
      pid: current.pid,
      message: `Security watch service is already running (PID ${current.pid}).`
    }
  }

  fs.mkdirSync(getWatchDir(halDir), { recursive: true })
  const logPath = getWatchServiceLogPath(halDir)
  fs.mkdirSync(path.dirname(logPath), { recursive: true })
  const outFd = fs.openSync(logPath, 'a')

  const entryScript = path.resolve(options.entryScript || process.argv[1])
  const child = spawn(
    process.execPath,
    [entryScript, 'security', 'watch', 'run'],
    {
      detached: true,
      stdio: ['ignore', outFd, outFd],
      env: {
        ...process.env,
        HAL_WATCH_SERVICE_HAL_DIR: halDir,
        ...(options.socketPath ? { HAL_SHELL_SOCKET: options.socketPath } : {}),
        ...(options.configPath ? { HAL_CONFIG_FILE: options.configPath } : {})
      }
    }
  )

  fs.closeSync(outFd)

  if (!child.pid) {
    throw new Error('Failed to start security watch service process.')
  }

  child.unref()

  fs.writeFileSync(getWatchServicePidPath(halDir), `${child.pid}\n`, 'utf8')
  writeServiceMeta({
    pid: child.pid,
    startedAt: new Date().toISOString(),
    intervalSeconds: watchConfig.intervalSeconds
  }, halDir)

  return {
    started: true,
    alreadyRunning: false,
    pid: child.pid,
    message: `Started security watch service (PID ${child.pid}, interval ${watchConfig.intervalSeconds}s).`
  }
}

export function stopWatchService(halDir?: string): { stopped: boolean, pid?: number, message: string } {
  const baseDir = halDir || getHalDir()
  const pidPath = getWatchServicePidPath(baseDir)

  if (!fs.existsSync(pidPath)) {
    return { stopped: false, message: 'Security watch service is not running.' }
  }

  const pid = parseInt(fs.readFileSync(pidPath, 'utf8').trim(), 10)
  fs.unlinkSync(pidPath)

  if (!isPidAlive(pid)) {
    return { stopped: false, message: 'Security watch service was not running (cleaned stale PID file).' }
  }

  process.kill(pid, 'SIGTERM')
  return {
    stopped: true,
    pid,
    message: `Stopped security watch service (PID ${pid}).`
  }
}

export function ensureWatchServiceRunning(options: {
  halDir?: string
  config?: Config
  configPath?: string
  entryScript?: string
  socketPath?: string
} = {}): { started: boolean, alreadyRunning: boolean, pid?: number, message: string } {
  const config = options.config || loadConfig(options.configPath)
  const watchConfig = getWatchSecurityConfig(config)
  if (!watchConfig.enabled || !watchConfig.autoStartService) {
    return {
      started: false,
      alreadyRunning: false,
      message: 'Security watch auto-start is disabled.'
    }
  }
  return startWatchService(options)
}

export async function runWatchServiceCycle(options: {
  halDir?: string
  config?: Config
  configPath?: string
  runner?: WatchCommandRunner
  socketPath?: string
} = {}): Promise<WatchSweepResult> {
  const halDir = options.halDir || getHalDir()
  const config = options.config || loadConfig(options.configPath)
  const watchConfig = getWatchSecurityConfig(config)

  const result = await runWatchSweep({
    halDir,
    config,
    configPath: options.configPath,
    runner: options.runner,
    socketPath: options.socketPath
  })

  const meta = readServiceMeta(halDir)
  writeServiceMeta({
    pid: meta?.pid ?? process.pid,
    startedAt: meta?.startedAt ?? result.ranAt,
    lastCycleAt: result.ranAt,
    intervalSeconds: watchConfig.intervalSeconds
  }, halDir)

  if (result.events.length > 0) {
    appendServiceLog(`Sweep recorded ${result.events.length} event(s), notified ${result.notifiedCount}.`, halDir)
  }

  return result
}

export function runWatchServiceLoop(options: {
  halDir?: string
  configPath?: string
} = {}): { stop: () => void } {
  const halDir = options.halDir || process.env.HAL_WATCH_SERVICE_HAL_DIR || getHalDir()
  const configPath = options.configPath || process.env.HAL_CONFIG_FILE
  const config = loadConfig(configPath)
  const watchConfig = getWatchSecurityConfig(config)

  fs.mkdirSync(getWatchDir(halDir), { recursive: true })
  fs.writeFileSync(getWatchServicePidPath(halDir), `${process.pid}\n`, 'utf8')
  writeServiceMeta({
    pid: process.pid,
    startedAt: new Date().toISOString(),
    intervalSeconds: watchConfig.intervalSeconds
  }, halDir)
  appendServiceLog(`Security watch service started (PID ${process.pid}, interval ${watchConfig.intervalSeconds}s).`, halDir)

  let stopped = false
  let timer: ReturnType<typeof setTimeout> | null = null

  const scheduleNext = () => {
    if (stopped) return
    timer = setTimeout(async () => {
      try {
        await runWatchServiceCycle({ halDir, configPath })
      } catch (err) {
        appendServiceLog(`Sweep error: ${(err as Error).message}`, halDir)
      }
      scheduleNext()
    }, watchConfig.intervalSeconds * 1000)
  }

  void runWatchServiceCycle({ halDir, configPath })
    .catch((err) => appendServiceLog(`Initial sweep error: ${(err as Error).message}`, halDir))
    .finally(() => scheduleNext())

  const shutdown = () => {
    if (stopped) return
    stopped = true
    if (timer) clearTimeout(timer)
    const pidPath = getWatchServicePidPath(halDir)
    if (fs.existsSync(pidPath)) {
      const recordedPid = parseInt(fs.readFileSync(pidPath, 'utf8').trim(), 10)
      if (recordedPid === process.pid) {
        fs.unlinkSync(pidPath)
      }
    }
    appendServiceLog('Security watch service stopped.', halDir)
  }

  process.on('SIGHUP', () => {
    // Detached background service should survive terminal/session hangup
  })

  process.on('SIGTERM', () => {
    shutdown()
    process.exit(0)
  })
  process.on('SIGINT', () => {
    shutdown()
    process.exit(0)
  })

  return { stop: shutdown }
}
