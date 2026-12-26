import type { WatchEvent } from './types'

const TRIVIAL_EXACT_COMMANDS = new Set([
  'ls',
  'll',
  'la',
  'l',
  'cd',
  'pwd',
  'clear',
  'cls',
  'exit',
  'quit',
  'history',
  'whoami',
  'date',
  'uptime',
  'git status',
  'git diff',
  'git log',
  'git branch',
  'git fetch'
])

const TRIVIAL_PREFIX_RE = /^(?:cd|ls|ll|la|pwd|cat|less|more|head|tail|echo|which|type|man|help)\b/i

export interface RepetitionEntry {
  raw: string
  normalized: string
  timestampMs: number
}

export interface RepetitionDetectorOptions {
  maxHistory?: number
  singleThreshold?: number
  complexThreshold?: number
  workflowThreshold?: number
  suggestionCooldownMs?: number
}

export function normalizeCommandForRepetition(command: string): string {
  return command
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/(-m\s+)(?:"[^"]*"|'[^']*')/g, '$1<msg>')
}

export function isTrivialCommand(command: string): boolean {
  const normalized = command.trim().replace(/\s+/g, ' ').toLowerCase()
  if (!normalized) return true
  if (TRIVIAL_EXACT_COMMANDS.has(normalized)) return true
  if (TRIVIAL_PREFIX_RE.test(normalized) && !/[|;&]/.test(normalized)) return true
  if (!normalized.includes(' ') && normalized.length < 10) return true
  return false
}

function isComplexCommand(command: string): boolean {
  return command.length >= 35 || /[|;&]/.test(command)
}

export class RepetitionDetector {
  private readonly maxHistory: number
  private readonly singleThreshold: number
  private readonly complexThreshold: number
  private readonly workflowThreshold: number
  private readonly suggestionCooldownMs: number
  private readonly history: RepetitionEntry[] = []
  private readonly suggestedAt = new Map<string, number>()

  constructor(options: RepetitionDetectorOptions = {}) {
    this.maxHistory = options.maxHistory ?? 30
    this.singleThreshold = options.singleThreshold ?? 3
    this.complexThreshold = options.complexThreshold ?? 2
    this.workflowThreshold = options.workflowThreshold ?? 2
    this.suggestionCooldownMs = options.suggestionCooldownMs ?? 30 * 60 * 1000
  }

  record(command: string, exitCode: number, timestampMs = Date.now()): WatchEvent | null {
    const trimmed = command.trim()
    if (!trimmed || exitCode !== 0 || isTrivialCommand(trimmed)) {
      return null
    }

    const normalized = normalizeCommandForRepetition(trimmed)
    this.history.push({ raw: trimmed, normalized, timestampMs })
    if (this.history.length > this.maxHistory) {
      this.history.shift()
    }

    const workflowEvent = this.detectWorkflowRepetition(timestampMs)
    if (workflowEvent) return workflowEvent

    return this.detectSingleRepetition(trimmed, normalized, timestampMs)
  }

  private isOnCooldown(patternKey: string, nowMs: number): boolean {
    const last = this.suggestedAt.get(patternKey)
    return last !== undefined && nowMs - last < this.suggestionCooldownMs
  }

  private detectWorkflowRepetition(nowMs: number): WatchEvent | null {
    for (const seqLen of [3, 2]) {
      if (this.history.length < seqLen * this.workflowThreshold) continue
      const tail = this.history.slice(-seqLen)
      const tailKeys = tail.map(e => e.normalized)
      // Require at least 2 distinct commands in a workflow so single-command repeats don't masquerade as workflows
      if (new Set(tailKeys).size < 2) continue

      const patternKey = `seq:${tailKeys.join(' -> ')}`
      if (this.isOnCooldown(patternKey, nowMs)) continue

      const matches = this.countNonOverlappingSequenceMatches(tailKeys)
      if (matches >= this.workflowThreshold) {
        this.suggestedAt.set(patternKey, nowMs)
        return {
          type: 'repeated_workflow',
          command: tail[tail.length - 1].raw,
          exitCode: 0,
          durationMs: 0,
          failureStreak: 0,
          repeatCount: matches,
          sequence: tail.map(e => e.raw)
        }
      }
    }
    return null
  }

  private countNonOverlappingSequenceMatches(seqKeys: string[]): number {
    const seqLen = seqKeys.length
    let count = 0
    let i = 0
    while (i <= this.history.length - seqLen) {
      let matched = true
      for (let j = 0; j < seqLen; j += 1) {
        if (this.history[i + j].normalized !== seqKeys[j]) {
          matched = false
          break
        }
      }
      if (matched) {
        count += 1
        i += seqLen
      } else {
        i += 1
      }
    }
    return count
  }

  private detectSingleRepetition(raw: string, normalized: string, nowMs: number): WatchEvent | null {
    const patternKey = `cmd:${normalized}`
    if (this.isOnCooldown(patternKey, nowMs)) return null

    const threshold = isComplexCommand(raw) ? this.complexThreshold : this.singleThreshold
    const count = this.history.reduce((acc, entry) => acc + (entry.normalized === normalized ? 1 : 0), 0)
    if (count < threshold) return null

    this.suggestedAt.set(patternKey, nowMs)
    return {
      type: 'repeated_command',
      command: raw,
      exitCode: 0,
      durationMs: 0,
      failureStreak: 0,
      repeatCount: count
    }
  }
}
