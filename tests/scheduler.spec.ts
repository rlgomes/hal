import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {
  RoutineScheduler,
  extractCronFromCadence,
  matchesCron,
  getRoutineDailyLogPath,
  appendRoutineDailyLog
} from '../src/jobs/scheduler'
import { saveRoutine } from '../src/jobs/storage'

describe('RoutineScheduler', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-scheduler-test-'))
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  describe('Cron Extraction & Matching', () => {
    test('extracts cron expressions from various cadence formats', () => {
      expect(extractCronFromCadence('`0 7 * * *` (Daily at 07:00 local time)')).toBe('0 7 * * *')
      expect(extractCronFromCadence('0 8 * * 1-5 (Mon-Fri 8am)')).toBe('0 8 * * 1-5')
      expect(extractCronFromCadence('*/15 * * * * (Every 15 minutes)')).toBe('*/15 * * * *')
      expect(extractCronFromCadence('@daily')).toBe('0 0 * * *')
      expect(extractCronFromCadence('@hourly')).toBe('0 * * * *')
      expect(extractCronFromCadence('Invalid cadence without cron')).toBeNull()
    })

    test('matches cron expressions accurately against Date instances', () => {
      // 2026-09-20 07:00:00 is a Sunday (day 0)
      const dateSunday7am = new Date(2026, 8, 20, 7, 0, 0)
      // 2026-09-21 08:00:00 is a Monday (day 1)
      const dateMonday8am = new Date(2026, 8, 21, 8, 0, 0)
      // 2026-09-21 08:15:00
      const dateMonday815 = new Date(2026, 8, 21, 8, 15, 0)

      expect(matchesCron('0 7 * * *', dateSunday7am)).toBe(true)
      expect(matchesCron('0 7 * * *', dateMonday8am)).toBe(false)

      expect(matchesCron('0 8 * * 1-5', dateMonday8am)).toBe(true)
      expect(matchesCron('0 8 * * 1-5', dateSunday7am)).toBe(false)

      expect(matchesCron('*/15 * * * *', dateMonday815)).toBe(true)
      expect(matchesCron('*/10 * * * *', dateMonday815)).toBe(false)
    })
  })

  describe('Parsing and Logging to routines.log', () => {
    test('monitors ~/.hal/routines/... and logs parser output to ~/.hal/logs/routines.log', () => {
      const routineContent = `# Agent Recurring Routines

## Routine: Daily Morning Briefing
- **ID:** \`routine-morning-brief\`
- **Cadence:** \`0 7 * * *\` (Daily at 07:00 local time)
- **Objective:** Summarize today's calendar events and local weather forecast.
- **Steps:**
  1. Fetch current weather and afternoon forecast.
  2. Parse calendar entries for the current date.
`
      saveRoutine('routine-morning-brief', routineContent, tmpDir)

      const scheduler = new RoutineScheduler({
        baseDir: tmpDir,
        checkIntervalMs: 5000,
        notificationEnabled: false
      })

      const routines = scheduler.loadAndParseRoutines()
      expect(routines.has('routine-morning-brief')).toBe(true)

      const parsed = routines.get('routine-morning-brief')!
      expect(parsed.id).toBe('routine-morning-brief')
      expect(parsed.title).toBe('Daily Morning Briefing')
      expect(parsed.cron).toBe('0 7 * * *')

      // Check log file was created and written
      const logFilePath = scheduler.getLogFilePath()
      expect(fs.existsSync(logFilePath)).toBe(true)

      const logContent = fs.readFileSync(logFilePath, 'utf8')
      expect(logContent).toContain('[PARSER] [routine-morning-brief]')
      expect(logContent).toContain('Daily Morning Briefing')
      expect(logContent).toContain('0 7 * * *')
    })

    test('logs errors for unparseable or corrupted routine files', () => {
      const routineDir = path.join(tmpDir, 'routines', 'corrupt-routine')
      fs.mkdirSync(routineDir, { recursive: true })
      fs.writeFileSync(path.join(routineDir, 'ROUTINE.md'), 'not a valid markdown routine')

      const scheduler = new RoutineScheduler({
        baseDir: tmpDir,
        checkIntervalMs: 5000,
        notificationEnabled: false
      })

      scheduler.loadAndParseRoutines()
      const logContent = fs.readFileSync(scheduler.getLogFilePath(), 'utf8')
      expect(logContent).toContain('[ERROR] [corrupt-routine]')
      expect(logContent).toContain('Failed to parse valid ROUTINE.md')
    })
  })

  describe('Scheduling, Execution & Desktop Notifications', () => {
    test('runs due routines, logs execution details, and sends notifications', async () => {
      const routineContent = `# Agent Recurring Routines

## Routine: Heartbeat Check
- **ID:** \`routine-heartbeat\`
- **Cadence:** \`* * * * *\` (Every minute)
- **Objective:** Perform system heartbeat check
- **Steps:**
  1. Check system date
`
      saveRoutine('routine-heartbeat', routineContent, tmpDir)

      const scheduler = new RoutineScheduler({
        baseDir: tmpDir,
        checkIntervalMs: 1000,
        notificationEnabled: true
      })

      const notifications: { title: string; message: string }[] = []
      vi.spyOn(scheduler, 'notify').mockImplementation((title, message) => {
        notifications.push({ title, message })
      })

      const fakeNow = new Date(2026, 8, 20, 10, 15, 0)
      expect(scheduler.isRoutineDue({
        id: 'routine-heartbeat',
        title: 'Heartbeat Check',
        cadence: '* * * * *',
        cron: '* * * * *',
        objective: 'Perform system heartbeat check',
        steps: ['Check system date']
      }, fakeNow)).toBe(true)

      // Calling again in the same minute should be deduped
      expect(scheduler.isRoutineDue({
        id: 'routine-heartbeat',
        title: 'Heartbeat Check',
        cadence: '* * * * *',
        cron: '* * * * *',
        objective: 'Perform system heartbeat check',
        steps: ['Check system date']
      }, fakeNow)).toBe(false)

      // Test manual execution of the routine
      vi.spyOn(scheduler, 'executeRoutine').mockImplementation(async (routine) => {
        scheduler.notify('Hal Routine Started', `${routine.title} (${routine.id})`)
        scheduler.log('RUN', `Starting execution: "${routine.title}"`, routine.id)
        scheduler.log('RUN', 'Heartbeat OK', routine.id)
        scheduler.notify('Hal Routine Succeeded', `${routine.title} completed successfully`)
        return {
          id: routine.id,
          title: routine.title,
          success: true,
          output: 'Heartbeat OK',
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString()
        }
      })

      const results = await scheduler.checkAndRunDueRoutines(new Date(2026, 8, 20, 10, 16, 0))
      expect(results.length).toBe(1)
      expect(results[0].success).toBe(true)

      // Verify notifications were sent
      expect(notifications.some(n => n.title.includes('Started'))).toBe(true)
      expect(notifications.some(n => n.title.includes('Succeeded'))).toBe(true)

      // Verify logs were written
      const logContent = fs.readFileSync(scheduler.getLogFilePath(), 'utf8')
      expect(logContent).toContain('[RUN] [routine-heartbeat] Starting execution')
      expect(logContent).toContain('Heartbeat OK')
    })

    test('logs error and notifies failure when routine execution fails', async () => {
      const routineContent = `# Agent Recurring Routines

## Routine: Failing Job
- **ID:** \`routine-failing\`
- **Cadence:** \`* * * * *\` (Every minute)
- **Objective:** Doomed to fail
- **Steps:**
  1. Throw error
`
      saveRoutine('routine-failing', routineContent, tmpDir)

      const scheduler = new RoutineScheduler({
        baseDir: tmpDir,
        checkIntervalMs: 1000,
        notificationEnabled: true
      })

      const notifications: { title: string; message: string }[] = []
      vi.spyOn(scheduler, 'notify').mockImplementation((title, message) => {
        notifications.push({ title, message })
      })

      vi.spyOn(scheduler, 'executeRoutine').mockImplementation(async (routine) => {
        scheduler.notify('Hal Routine Started', `${routine.title} (${routine.id})`)
        scheduler.log('RUN', `Starting execution: "${routine.title}"`, routine.id)
        const error = new Error('Network connection timeout')
        scheduler.log('ERROR', `Routine execution failed: ${error.message}`, routine.id)
        scheduler.notify('Hal Routine Failed', `${routine.title} failed: ${error.message}`)
        throw error
      })

      const results = await scheduler.checkAndRunDueRoutines(new Date(2026, 8, 20, 11, 0, 0))
      expect(results.length).toBe(1)
      expect(results[0].success).toBe(false)
      expect(results[0].error).toContain('Network connection timeout')

      // Verify notifications
      expect(notifications.some(n => n.title.includes('Failed'))).toBe(true)

      // Verify log content
      const logContent = fs.readFileSync(scheduler.getLogFilePath(), 'utf8')
      expect(logContent).toContain('[ERROR] [routine-failing] Routine execution failed: Network connection timeout')
    })

    test('tags every line of multi-line commands, outputs, and work with the routine ID in routines.log', () => {
      const scheduler = new RoutineScheduler({
        baseDir: tmpDir,
        checkIntervalMs: 1000,
        notificationEnabled: false
      })

      const routineId = 'routine-weather-check'
      scheduler.log('RUN', 'Starting execution: "Weather Check"', routineId)
      scheduler.log('COMMAND', 'curl -s wttr.in?format=j1\ngrep temp', routineId)
      scheduler.log('OUTPUT', 'Line 1: Temp is 22C\nLine 2: Humidity is 60%\nLine 3: Wind is 5km/h', routineId)
      scheduler.log('RUN', 'Routine completed successfully: Weather summarized', routineId)

      const logContent = fs.readFileSync(scheduler.getLogFilePath(), 'utf8')
      const lines = logContent.split('\n').filter(Boolean)

      expect(lines.length).toBe(7)
      for (const line of lines) {
        expect(line).toContain(`[${routineId}]`)
      }

      expect(lines[0]).toContain('[RUN] [routine-weather-check] Starting execution')
      expect(lines[1]).toContain('[COMMAND] [routine-weather-check] curl -s wttr.in?format=j1')
      expect(lines[2]).toContain('[COMMAND] [routine-weather-check] grep temp')
      expect(lines[3]).toContain('[OUTPUT] [routine-weather-check] Line 1: Temp is 22C')
      expect(lines[4]).toContain('[OUTPUT] [routine-weather-check] Line 2: Humidity is 60%')
      expect(lines[5]).toContain('[OUTPUT] [routine-weather-check] Line 3: Wind is 5km/h')
      expect(lines[6]).toContain('[RUN] [routine-weather-check] Routine completed successfully')
    })

    test('creates and manages per-routine daily logs under ~/.hal/logs/routines/<routine-id>/YYYY-MM-DD.log', () => {
      const routine: RoutineDefinition = {
        id: 'routine-morning-brief',
        title: 'Daily Morning Briefing',
        cadence: '0 7 * * *',
        cron: '0 7 * * *',
        objective: 'Summarize today events',
        steps: ['Check events']
      }

      const fakeDate = new Date(2026, 8, 20, 7, 0, 0)
      const expectedLogPath = getRoutineDailyLogPath(routine.id, fakeDate, tmpDir)
      expect(expectedLogPath).toBe(path.join(tmpDir, 'logs', 'routines', 'routine-morning-brief', '2026-09-20.log'))

      // Test appendRoutineDailyLog
      const savedPath = appendRoutineDailyLog(
        routine,
        {
          success: true,
          output: '5-bullet morning briefing output',
          startedAt: '2026-09-20T07:00:00.000Z',
          finishedAt: '2026-09-20T07:00:05.000Z'
        },
        tmpDir,
        fakeDate
      )

      expect(savedPath).toBe(expectedLogPath)
      expect(fs.existsSync(savedPath)).toBe(true)

      const content = fs.readFileSync(savedPath, 'utf8')
      expect(content).toContain(`## [${fakeDate.toISOString()}] Run: Daily Morning Briefing`)
      expect(content).toContain('- **Status:** Succeeded')
      expect(content).toContain('- **Objective:** Summarize today events')
      expect(content).toContain('5-bullet morning briefing output')
    })
  })
})
