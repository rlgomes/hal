import * as fs from 'fs'
import * as net from 'net'
import * as path from 'path'
import { getHalDir } from '../config'
import type {
  WatchBaseline,
  WatchCollectorId,
  WatchEvent,
  WatchSeverity
} from './types'

export interface IgnoredFingerprintEntry {
  fingerprint: string
  reason?: string
  ignoredAt: string
}

const SEVERITY_ORDER: Record<WatchSeverity, number> = {
  info: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4
}

export function severityRank(severity: WatchSeverity): number {
  return SEVERITY_ORDER[severity] ?? 0
}

export function meetsSeverityThreshold(severity: WatchSeverity, minSeverity: WatchSeverity): boolean {
  return severityRank(severity) >= severityRank(minSeverity)
}

export function getWatchDir(halDir?: string): string {
  return path.join(halDir || getHalDir(), 'security', 'watch')
}

export function getWatchEventsPath(halDir?: string): string {
  return path.join(getWatchDir(halDir), 'events.jsonl')
}

export function getWatchBaselinePath(halDir?: string): string {
  return path.join(getWatchDir(halDir), 'baseline.json')
}

export function getWatchIgnoredPath(halDir?: string): string {
  return path.join(getWatchDir(halDir), 'ignored.json')
}

export function getWatchServicePidPath(halDir?: string): string {
  return path.join(getWatchDir(halDir), 'watch-service.pid')
}

export function getWatchServiceMetaPath(halDir?: string): string {
  return path.join(getWatchDir(halDir), 'watch-service.json')
}

export function getWatchServiceLogPath(halDir?: string): string {
  const baseDir = halDir || getHalDir()
  return path.join(baseDir, 'logs', 'watch-service', 'service.log')
}

export function readWatchBaseline(halDir?: string): WatchBaseline | null {
  const filePath = getWatchBaselinePath(halDir)
  if (!fs.existsSync(filePath)) return null
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as WatchBaseline
  } catch {
    return null
  }
}

export function writeWatchBaseline(baseline: WatchBaseline, halDir?: string): void {
  const filePath = getWatchBaselinePath(halDir)
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, `${JSON.stringify(baseline, null, 2)}\n`, 'utf8')
}

export function listIgnoredFingerprints(halDir?: string): IgnoredFingerprintEntry[] {
  const filePath = getWatchIgnoredPath(halDir)
  if (!fs.existsSync(filePath)) return []
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function ignoreWatchFingerprint(
  fingerprint: string,
  reason?: string,
  halDir?: string
): { added: boolean, entry: IgnoredFingerprintEntry } {
  const normalized = fingerprint.trim()
  const existing = listIgnoredFingerprints(halDir)
  const found = existing.find(e => e.fingerprint === normalized)
  if (found) {
    return { added: false, entry: found }
  }
  const entry: IgnoredFingerprintEntry = {
    fingerprint: normalized,
    ...(reason?.trim() ? { reason: reason.trim() } : {}),
    ignoredAt: new Date().toISOString()
  }
  const filePath = getWatchIgnoredPath(halDir)
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, `${JSON.stringify([...existing, entry], null, 2)}\n`, 'utf8')
  return { added: true, entry }
}

export function appendWatchEvents(events: WatchEvent[], halDir?: string): void {
  if (events.length === 0) return
  const filePath = getWatchEventsPath(halDir)
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const payload = events.map(e => JSON.stringify(e)).join('\n') + '\n'
  fs.appendFileSync(filePath, payload, 'utf8')
}

export function readWatchLogs(options: {
  halDir?: string
  limit?: number
  severity?: WatchSeverity
  watcher?: WatchCollectorId
} = {}): WatchEvent[] {
  const filePath = getWatchEventsPath(options.halDir)
  if (!fs.existsSync(filePath)) return []
  const lines = fs.readFileSync(filePath, 'utf8').split('\n').filter(Boolean)
  const events: WatchEvent[] = []
  for (const line of lines) {
    try {
      const ev = JSON.parse(line) as WatchEvent
      if (options.severity && !meetsSeverityThreshold(ev.severity, options.severity)) {
        continue
      }
      if (options.watcher && ev.watcher !== options.watcher) {
        continue
      }
      events.push(ev)
    } catch {
      // Skip malformed log line
    }
  }
  const limit = options.limit ?? 50
  if (limit > 0 && events.length > limit) {
    return events.slice(events.length - limit)
  }
  return events
}

export function pruneWatchLogs(retentionDays: number, halDir?: string, nowMs = Date.now()): number {
  const filePath = getWatchEventsPath(halDir)
  if (!fs.existsSync(filePath)) return 0
  const cutoffMs = nowMs - retentionDays * 24 * 60 * 60 * 1000
  const lines = fs.readFileSync(filePath, 'utf8').split('\n').filter(Boolean)
  const kept: string[] = []
  let removed = 0
  for (const line of lines) {
    try {
      const ev = JSON.parse(line) as WatchEvent
      const ts = Date.parse(ev.timestamp)
      if (!Number.isNaN(ts) && ts < cutoffMs) {
        removed++
        continue
      }
      kept.push(line)
    } catch {
      removed++
    }
  }
  if (removed > 0) {
    fs.writeFileSync(filePath, kept.length > 0 ? `${kept.join('\n')}\n` : '', 'utf8')
  }
  return removed
}

export function clearWatchLogs(options: {
  halDir?: string
  olderThanDays?: number
  nowMs?: number
} = {}): { removed: number, remaining: number } {
  const filePath = getWatchEventsPath(options.halDir)
  if (!fs.existsSync(filePath)) return { removed: 0, remaining: 0 }

  if (options.olderThanDays !== undefined) {
    const before = fs.readFileSync(filePath, 'utf8').split('\n').filter(Boolean).length
    const removed = pruneWatchLogs(options.olderThanDays, options.halDir, options.nowMs)
    return { removed, remaining: Math.max(0, before - removed) }
  }

  const lines = fs.readFileSync(filePath, 'utf8').split('\n').filter(Boolean)
  fs.writeFileSync(filePath, '', 'utf8')
  return { removed: lines.length, remaining: 0 }
}

export async function notifyHalShell(
  message: string,
  options: {
    socketPath?: string
    color?: 'green' | 'orange' | 'yellow' | 'red'
    ttlMs?: number
  } = {}
): Promise<boolean> {
  const socketPath = options.socketPath ?? process.env.HAL_SHELL_SOCKET
  if (!socketPath) return false

  const payload = JSON.stringify({
    type: 'notify',
    message,
    ...(options.color ? { color: options.color } : {}),
    ...(options.ttlMs !== undefined ? { ttlMs: options.ttlMs } : {}),
    ...(process.env.HAL_SHELL_TOKEN ? { token: process.env.HAL_SHELL_TOKEN } : {})
  })

  return new Promise<boolean>((resolve) => {
    let settled = false
    const finish = (ok: boolean) => {
      if (!settled) {
        settled = true
        resolve(ok)
      }
    }
    const client = net.createConnection(socketPath, () => {
      client.write(payload)
      client.end()
    })
    client.on('close', () => finish(true))
    client.on('error', () => finish(false))
  })
}
