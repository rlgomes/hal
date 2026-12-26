import * as fs from 'fs'
import * as path from 'path'
import { getHalDir } from '../config'

export type HalMessageKind = 'message' | 'state' | 'alert'

export interface HalMessageEntry {
  timestamp: string
  kind: HalMessageKind
  status?: string
  color?: string
  message: string
  source?: string
}

export interface HalMessagesOptions {
  halDir?: string
  logPath?: string
  retentionHours?: number
  nowMs?: number
}

const PRUNE_INTERVAL_MS = 5 * 60 * 1000
const lastPruneByPath = new Map<string, number>()

export function getHalMessagesLogPath(halDir?: string, explicitPath?: string): string {
  if (explicitPath) return explicitPath
  if (process.env.HAL_MESSAGES_LOG_PATH) return process.env.HAL_MESSAGES_LOG_PATH
  return path.join(halDir || getHalDir(), 'logs', 'hal-messages.jsonl')
}

export function pruneHalMessages(
  retentionHours: number,
  options: Omit<HalMessagesOptions, 'retentionHours'> = {}
): number {
  if (!Number.isFinite(retentionHours) || retentionHours <= 0) return 0
  const filePath = getHalMessagesLogPath(options.halDir, options.logPath)
  if (!fs.existsSync(filePath)) return 0

  const nowMs = options.nowMs ?? Date.now()
  const cutoffMs = nowMs - retentionHours * 3600 * 1000
  const lines = fs.readFileSync(filePath, 'utf8').split('\n').filter(Boolean)
  const kept: string[] = []
  let removed = 0

  for (const line of lines) {
    try {
      const parsed = JSON.parse(line) as HalMessageEntry
      const ts = Date.parse(parsed.timestamp)
      if (!Number.isNaN(ts) && ts < cutoffMs) {
        removed += 1
        continue
      }
      kept.push(line)
    } catch {
      removed += 1
    }
  }

  if (removed > 0) {
    fs.writeFileSync(filePath, kept.length > 0 ? `${kept.join('\n')}\n` : '', 'utf8')
  }
  return removed
}

export function appendHalMessage(
  entry: HalMessageEntry,
  options: HalMessagesOptions = {}
): void {
  const filePath = getHalMessagesLogPath(options.halDir, options.logPath)
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.appendFileSync(filePath, `${JSON.stringify(entry)}\n`, 'utf8')

  const retentionHours = options.retentionHours ?? 24
  if (Number.isFinite(retentionHours) && retentionHours > 0) {
    const nowMs = options.nowMs ?? Date.now()
    const lastPrune = lastPruneByPath.get(filePath) ?? 0
    if (nowMs - lastPrune >= PRUNE_INTERVAL_MS) {
      lastPruneByPath.set(filePath, nowMs)
      pruneHalMessages(retentionHours, {
        halDir: options.halDir,
        logPath: options.logPath,
        nowMs
      })
    }
  }
}

export function readHalMessages(options: HalMessagesOptions & {
  kind?: HalMessageKind
  limit?: number
} = {}): HalMessageEntry[] {
  const filePath = getHalMessagesLogPath(options.halDir, options.logPath)
  if (!fs.existsSync(filePath)) return []

  const retentionHours = options.retentionHours ?? 24
  if (Number.isFinite(retentionHours) && retentionHours > 0) {
    pruneHalMessages(retentionHours, {
      halDir: options.halDir,
      logPath: options.logPath,
      nowMs: options.nowMs
    })
  }

  const lines = fs.readFileSync(filePath, 'utf8').split('\n').filter(Boolean)
  const entries: HalMessageEntry[] = []

  for (const line of lines) {
    try {
      const parsed = JSON.parse(line) as HalMessageEntry
      if (options.kind && parsed.kind !== options.kind) continue
      entries.push(parsed)
    } catch {
      // Skip malformed line
    }
  }

  const limit = options.limit ?? 50
  if (limit > 0 && entries.length > limit) {
    return entries.slice(entries.length - limit)
  }
  return entries
}

export function clearHalMessages(options: {
  halDir?: string
  logPath?: string
  olderThanHours?: number
  nowMs?: number
} = {}): { removed: number, remaining: number } {
  const filePath = getHalMessagesLogPath(options.halDir, options.logPath)
  if (!fs.existsSync(filePath)) {
    return { removed: 0, remaining: 0 }
  }

  const lines = fs.readFileSync(filePath, 'utf8').split('\n').filter(Boolean)
  if (options.olderThanHours === undefined) {
    fs.writeFileSync(filePath, '', 'utf8')
    return { removed: lines.length, remaining: 0 }
  }

  const nowMs = options.nowMs ?? Date.now()
  const cutoffMs = nowMs - options.olderThanHours * 3600 * 1000
  const kept: string[] = []
  let removed = 0

  for (const line of lines) {
    try {
      const parsed = JSON.parse(line) as HalMessageEntry
      const ts = Date.parse(parsed.timestamp)
      if (!Number.isNaN(ts) && ts < cutoffMs) {
        removed += 1
        continue
      }
      kept.push(line)
    } catch {
      removed += 1
    }
  }

  if (removed > 0) {
    fs.writeFileSync(filePath, kept.length > 0 ? `${kept.join('\n')}\n` : '', 'utf8')
  }
  return { removed, remaining: kept.length }
}
