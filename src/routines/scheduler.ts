import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { spawn } from 'child_process'
import {
  getHalDir,
  loadConfig,
  getRoutinesConfig
} from '../config'
import {
  listRoutines,
  loadRoutine,
  getRoutineFilePath
} from './storage'
import { parseRoutineMarkdown } from './format'
import { RoutineDefinition } from './types'
import { Brain } from '../brain'
import { NoopInteractionHandler } from '../interaction'
import {
  extractCronFromCadence,
  matchesCron
} from './cron'

export { extractCronFromCadence, matchesCron }

export interface SchedulerOptions {
  baseDir?: string
  logFile?: string
  checkIntervalMs?: number
  notificationEnabled?: boolean
  logRetentionDays?: number
}

export interface RoutineRunResult {
  id: string
  title: string
  success: boolean
  output?: string
  error?: string
  startedAt: string
  finishedAt: string
}

export function sendDesktopNotification(title: string, message: string): void {
  const platform = os.platform()
  const cleanTitle = title.replace(/"/g, '\\"')
  const cleanMessage = message.replace(/"/g, '\\"')

  if (platform === 'linux') {
    try {
      const child = spawn('notify-send', [cleanTitle, cleanMessage], { stdio: 'ignore' })
      child.on('error', () => {
        // notification tool not available
      })
      child.unref()
    } catch {
      // ignore
    }
  } else if (platform === 'darwin') {
    try {
      const script = `display notification "${cleanMessage}" with title "${cleanTitle}"`
      const child = spawn('osascript', ['-e', script], { stdio: 'ignore' })
      child.on('error', () => {
        // osascript not available
      })
      child.unref()
    } catch {
      // ignore
    }
  }
}

export function getRoutineDailyLogDir(routineId: string, baseDir?: string): string {
  const halDir = baseDir || getHalDir()
  return path.join(halDir, 'logs', 'routines', routineId)
}

export function getRoutineDailyLogPath(routineId: string, date: Date = new Date(), baseDir?: string): string {
  const dir = getRoutineDailyLogDir(routineId, baseDir)
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return path.join(dir, `${year}-${month}-${day}.log`)
}

export function cleanRoutineDailyLogs(
  routineId: string,
  retentionDays?: number,
  baseDir?: string,
  now: Date = new Date()
): string[] {
  const dir = getRoutineDailyLogDir(routineId, baseDir)
  const deletedFiles: string[] = []

  if (!fs.existsSync(dir)) {
    return deletedFiles
  }

  let days = retentionDays
  if (days === undefined) {
    const config = loadConfig()
    const routinesConfig = getRoutinesConfig(config)
    days = routinesConfig.logRetentionDays
  }

  const msPerDay = 24 * 60 * 60 * 1000
  const cutoffTime = now.getTime() - days * msPerDay
  const cutoffDateStr = new Date(cutoffTime).toISOString().split('T')[0]

  const entries = fs.readdirSync(dir, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const match = entry.name.match(/^(\d{4}-\d{2}-\d{2})\.log$/)
    if (!match) continue
    const fileDateStr = match[1]

    if (fileDateStr < cutoffDateStr) {
      const filePath = path.join(dir, entry.name)
      fs.rmSync(filePath, { force: true })
      deletedFiles.push(filePath)
    }
  }

  return deletedFiles
}

export function cleanAllRoutineDailyLogs(
  retentionDays?: number,
  baseDir?: string,
  now: Date = new Date()
): Record<string, string[]> {
  const halDir = baseDir || getHalDir()
  const routinesLogDir = path.join(halDir, 'logs', 'routines')
  const results: Record<string, string[]> = {}

  if (!fs.existsSync(routinesLogDir)) {
    return results
  }

  const entries = fs.readdirSync(routinesLogDir, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const routineId = entry.name
    results[routineId] = cleanRoutineDailyLogs(routineId, retentionDays, baseDir, now)
  }

  return results
}

export function appendRoutineDailyLog(
  routine: RoutineDefinition,
  result: { success: boolean; output?: string; error?: string; startedAt: string; finishedAt: string },
  baseDir?: string,
  date: Date = new Date(),
  retentionDays?: number
): string {
  const filePath = getRoutineDailyLogPath(routine.id, date, baseDir)
  const dir = path.dirname(filePath)

  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true })
  }

  const status = result.success ? 'Succeeded' : 'Failed'
  const timeStr = date.toISOString()
  const lines: string[] = [
    `## [${timeStr}] Run: ${routine.title}`,
    `- **Status:** ${status}`,
    `- **Objective:** ${routine.objective}`,
    `- **Started:** ${result.startedAt}`,
    `- **Finished:** ${result.finishedAt}`
  ]

  if (result.output && result.output.trim()) {
    lines.push('- **Output:**')
    lines.push(result.output.trim())
  }

  if (result.error) {
    lines.push(`- **Error:** ${result.error}`)
  }

  lines.push('', '---', '')

  fs.appendFileSync(filePath, lines.join('\n'), 'utf8')

  cleanRoutineDailyLogs(routine.id, retentionDays, baseDir, date)

  return filePath
}

export class RoutineScheduler {
  private baseDir: string
  private logFilePath: string
  private checkIntervalMs: number
  private notificationEnabled: boolean
  private logRetentionDays: number
  private timer: NodeJS.Timeout | null = null
  private runningRoutines: Set<string> = new Set()
  private lastRunMinuteMap: Map<string, string> = new Map()
  private lastMtimes: Map<string, number> = new Map()
  private cachedRoutines: Map<string, RoutineDefinition> = new Map()

  constructor(options: SchedulerOptions = {}) {
    const config = loadConfig()
    const routinesConfig = getRoutinesConfig(config)
    this.baseDir = options.baseDir || getHalDir()
    this.logFilePath = options.logFile || path.join(this.baseDir, 'logs', 'routines.log')
    this.checkIntervalMs = options.checkIntervalMs || 10000
    this.notificationEnabled = options.notificationEnabled !== false
    this.logRetentionDays = options.logRetentionDays !== undefined ? options.logRetentionDays : routinesConfig.logRetentionDays
  }

  public getLogRetentionDays(): number {
    return this.logRetentionDays
  }

  public cleanRoutineLogs(routineId: string, retentionDays: number = this.logRetentionDays): string[] {
    const deleted = cleanRoutineDailyLogs(routineId, retentionDays, this.baseDir)
    if (deleted.length > 0) {
      this.log('INFO', `Cleaned ${deleted.length} old log file(s) for routine "${routineId}" (retention: ${retentionDays} days)`, routineId)
    }
    return deleted
  }

  public cleanAllRoutineLogs(retentionDays: number = this.logRetentionDays): Record<string, string[]> {
    return cleanAllRoutineDailyLogs(retentionDays, this.baseDir)
  }

  public getLogFilePath(): string {
    return this.logFilePath
  }

  public log(level: 'INFO' | 'PARSER' | 'ERROR' | 'RUN' | 'COMMAND' | 'OUTPUT', message: string, routineId?: string): void {
    const timestamp = new Date().toISOString()
    const tag = routineId ? ` [${routineId}]` : ''
    const lines = message.split(/\r?\n/)
    const entries = lines
      .map(line => {
        if (line.includes('\r')) {
          const parts = line.split('\r').filter(Boolean)
          return parts.length > 0 ? parts[parts.length - 1] : ''
        }
        return line
      })
      .filter(line => line.trim().length > 0)
      .map(line => `[${timestamp}] [${level}]${tag} ${line}\n`)
      .join('')

    if (!entries) return

    const dir = path.dirname(this.logFilePath)
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true })
    }

    fs.appendFileSync(this.logFilePath, entries, 'utf8')
  }

  public notify(title: string, message: string): void {
    if (!this.notificationEnabled) return
    sendDesktopNotification(title, message)
  }

  public loadAndParseRoutines(): Map<string, RoutineDefinition> {
    const routineIds = listRoutines(this.baseDir)
    const currentRoutines = new Map<string, RoutineDefinition>()

    for (const id of routineIds) {
      const filePath = getRoutineFilePath(id, this.baseDir)
      if (!fs.existsSync(filePath)) continue

      const stats = fs.statSync(filePath)
      const prevMtime = this.lastMtimes.get(id)

      if (prevMtime !== undefined && prevMtime === stats.mtimeMs && this.cachedRoutines.has(id)) {
        currentRoutines.set(id, this.cachedRoutines.get(id)!)
        continue
      }

      this.lastMtimes.set(id, stats.mtimeMs)
      const content = loadRoutine(id, this.baseDir)
      if (!content) {
        this.log('ERROR', `Could not read routine file at ${filePath}`, id)
        continue
      }

      const parsed = parseRoutineMarkdown(content)
      if (!parsed) {
        this.log('ERROR', `Failed to parse valid ROUTINE.md at ${filePath}`, id)
        continue
      }

      const cron = parsed.cron || extractCronFromCadence(parsed.cadence)
      if (!cron) {
        this.log('PARSER', `Routine parsed but no valid cron expression extracted from cadence: "${parsed.cadence}"`, id)
      } else {
        parsed.cron = cron
        this.log('PARSER', `Parsed routine "${parsed.title}" (cadence: ${parsed.cadence}, cron: ${cron})`, id)
      }

      currentRoutines.set(id, parsed)
      this.cachedRoutines.set(id, parsed)
    }

    // Clean up removed routines from cache
    for (const cachedId of this.cachedRoutines.keys()) {
      if (!currentRoutines.has(cachedId)) {
        this.cachedRoutines.delete(cachedId)
        this.lastMtimes.delete(cachedId)
        this.lastRunMinuteMap.delete(cachedId)
        this.log('PARSER', 'Routine removed from disk', cachedId)
      }
    }

    return currentRoutines
  }

  public isRoutineDue(routine: RoutineDefinition, date: Date = new Date()): boolean {
    const cron = routine.cron || extractCronFromCadence(routine.cadence)
    if (!cron) return false

    const minuteKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
    if (this.lastRunMinuteMap.get(routine.id) === minuteKey) {
      return false
    }

    const isMatch = matchesCron(cron, date)
    if (isMatch) {
      this.lastRunMinuteMap.set(routine.id, minuteKey)
      return true
    }

    return false
  }

  public async executeRoutine(routine: RoutineDefinition): Promise<RoutineRunResult> {
    const startedAt = new Date().toISOString()
    const brain = new Brain({ autonomous: true, interaction: new NoopInteractionHandler() })
    const stepsFormatted = routine.steps.map((step, idx) => `${idx + 1}. ${step}`).join('\n')
    const prompt = [
      `Execute automated steps for: "${routine.title}" (ID: ${routine.id})`,
      `Objective: ${routine.objective}`,
      'Steps:',
      stepsFormatted,
      'Perform all steps systematically using the available execution tools and report the final result upon completion.'
    ].join('\n')
    let finalOutput = ''
    let errorMsg: string | undefined

    this.runningRoutines.add(routine.id)

    this.notify('Hal Routine Started', `${routine.title} (${routine.id})`)
    this.log('RUN', `Starting execution: "${routine.title}"`, routine.id)
    this.log('INFO', `Objective: ${routine.objective}`, routine.id)
    if (routine.steps.length > 0) {
      this.log('INFO', `Steps: ${routine.steps.join(' -> ')}`, routine.id)
    }

    try {
      const stream = brain.think(prompt)
      for await (const response of stream) {
        if (response.type === 'command') {
          this.log('COMMAND', response.value, routine.id)
        } else if (response.type === 'output') {
          this.log('OUTPUT', response.value, routine.id)
        } else if (response.type === 'content' && response.value.trim()) {
          finalOutput += response.value
          this.log('INFO', response.value.trim(), routine.id)
        } else if (response.type === 'error') {
          errorMsg = response.value
          this.log('ERROR', response.value, routine.id)
        }
      }

      if (errorMsg) {
        throw new Error(errorMsg)
      }

      const now = new Date()
      const finishedAt = now.toISOString()
      const logSummary = finalOutput.trim() || 'Executed steps successfully.'
      const dailyLogPath = appendRoutineDailyLog(
        routine,
        { success: true, output: finalOutput, startedAt, finishedAt },
        this.baseDir,
        now,
        this.logRetentionDays
      )
      this.log('RUN', `Saved routine output to ${dailyLogPath}`, routine.id)
      this.log('RUN', `Routine completed successfully: ${logSummary}`, routine.id)
      this.notify('Hal Routine Succeeded', `${routine.title} completed successfully`)

      return {
        id: routine.id,
        title: routine.title,
        success: true,
        output: finalOutput,
        startedAt,
        finishedAt
      }
    } catch (err: unknown) {
      const now = new Date()
      const finishedAt = now.toISOString()
      errorMsg = err instanceof Error ? err.message : String(err)
      const dailyLogPath = appendRoutineDailyLog(
        routine,
        { success: false, error: errorMsg, startedAt, finishedAt },
        this.baseDir,
        now,
        this.logRetentionDays
      )
      this.log('ERROR', `Saved routine failure to ${dailyLogPath}`, routine.id)
      this.log('ERROR', `Routine execution failed: ${errorMsg}`, routine.id)
      this.notify('Hal Routine Failed', `${routine.title} failed: ${errorMsg}`)

      throw err
    } finally {
      this.runningRoutines.delete(routine.id)
    }
  }

  public async checkAndRunDueRoutines(now: Date = new Date()): Promise<RoutineRunResult[]> {
    const routines = this.loadAndParseRoutines()
    const results: RoutineRunResult[] = []

    for (const routine of routines.values()) {
      if (this.runningRoutines.has(routine.id)) {
        continue
      }

      if (this.isRoutineDue(routine, now)) {
        try {
          const result = await this.executeRoutine(routine)
          results.push(result)
        } catch (e: unknown) {
          const finishedAt = new Date().toISOString()
          results.push({
            id: routine.id,
            title: routine.title,
            success: false,
            error: e instanceof Error ? e.message : String(e),
            startedAt: now.toISOString(),
            finishedAt
          })
        }
      }
    }

    return results
  }

  public start(): void {
    if (this.timer) return

    this.log('INFO', 'Routine background scheduler started')
    this.timer = setInterval(async () => {
      try {
        await this.checkAndRunDueRoutines()
      } catch (err: unknown) {
        const errorMsg = err instanceof Error ? err.message : String(err)
        this.log('ERROR', `Unexpected error in scheduler loop: ${errorMsg}`)
      }
    }, this.checkIntervalMs)

    // Run first check shortly after start
    setTimeout(async () => {
      try {
        await this.checkAndRunDueRoutines()
      } catch (err: unknown) {
        const errorMsg = err instanceof Error ? err.message : String(err)
        this.log('ERROR', `Unexpected error in initial scheduler check: ${errorMsg}`)
      }
    }, 1000)
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
      this.log('INFO', 'Routine background scheduler stopped')
    }
  }
}
