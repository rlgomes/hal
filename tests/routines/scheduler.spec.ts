import {
  describe,
  test,
  expect,
  vi,
  beforeEach,
  afterEach
} from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {
  RoutineScheduler,
  extractCronFromCadence,
  matchesCron,
  getRoutineDailyLogPath,
  getRoutineDailyLogDir,
  appendRoutineDailyLog,
  cleanRoutineDailyLogs,
  cleanAllRoutineDailyLogs,
  sendDesktopNotification
} from '../../src/routines/scheduler'
import {
  saveRoutine,
  getRoutinesBaseDir,
  loadRoutine,
  listRoutines
} from '../../src/routines/storage'
import { setHalDir } from '../../src/config'

let tmpDir: string

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-scheduler-test-'))
  setHalDir(tmpDir)
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('cron matching', () => {
  test('extracts cron expressions from various cadence formats', () => {
    expect(extractCronFromCadence('`0 7 * * *` (Daily at 07:00 local time)')).toBe('0 7 * * *')
    expect(extractCronFromCadence('0 8 * * 1-5 (Mon-Fri 8am)')).toBe('0 8 * * 1-5')
    expect(extractCronFromCadence('*/15 * * * * (Every 15 minutes)')).toBe('*/15 * * * *')
    expect(extractCronFromCadence('@yearly')).toBe('0 0 1 1 *')
    expect(extractCronFromCadence('@annually')).toBe('0 0 1 1 *')
    expect(extractCronFromCadence('@monthly')).toBe('0 0 1 * *')
    expect(extractCronFromCadence('@weekly')).toBe('0 0 * * 0')
    expect(extractCronFromCadence('@daily')).toBe('0 0 * * *')
    expect(extractCronFromCadence('@midnight')).toBe('0 0 * * *')
    expect(extractCronFromCadence('@hourly')).toBe('0 * * * *')
    expect(extractCronFromCadence('`0 * *` (Invalid code block)')).toBeNull()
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

describe('parsing & logging', () => {
  test('monitors and logs parser output as expected', () => {
    const routineContent = `---
id: routine-morning-brief
title: Daily Morning Briefing
cadence: "\`0 7 * * *\` (Daily at 07:00 local time)"
objective: Summarize today's calendar events and local weather forecast.
steps:
- Fetch current weather and afternoon forecast.
- Parse calendar entries for the current date.
---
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

describe('scheduling & execution', () => {
  test('runs due routines, logs execution details, and sends notifications', async () => {
    const routineContent = `---
id: routine-heartbeat
title: Heartbeat Check
cadence: "\`* * * * *\` (Every minute)"
objective: Perform system heartbeat check
steps:
- Check system date
---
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
    const routineContent = `---
id: routine-failing
title: Failing Job
cadence: "\`* * * * *\` (Every minute)"
objective: Doomed to fail
steps:
- Throw error
---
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

  test('tags every line of multi-line commands in routines.log', () => {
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

  test('creates and manages per routine daily logs', () => {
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
    expect(getRoutineDailyLogDir(routine.id, tmpDir)).toBe(path.join(tmpDir, 'logs', 'routines', routine.id))
  })
})

describe('lifecycle & notifications', () => {
  test('sendDesktopNotification executes cleanly on current platform', () => {
    expect(() => sendDesktopNotification('Test Title', 'Test "Message"')).not.toThrow()
  })

  test('matchesCron handles invalid fields, steps, ranges, and sunday aliases', () => {
    const testDate = new Date(2026, 8, 20, 7, 30, 0) // Sunday
    expect(matchesCron('invalid cron', testDate)).toBe(false)
    expect(matchesCron('30 7 * * 0', testDate)).toBe(true)
    expect(matchesCron('30 7 * * 7', testDate)).toBe(true) // 7 is Sunday
    expect(matchesCron('*/10 7 * * *', testDate)).toBe(true)
    expect(matchesCron('0-45/15 7 * * *', testDate)).toBe(true)
    expect(matchesCron('*/invalid 7 * * *', testDate)).toBe(false)
    expect(matchesCron('*/0 7 * * *', testDate)).toBe(false)
    expect(matchesCron('invalid-range 7 * * *', testDate)).toBe(false)
    expect(matchesCron('10-20 7 * * *', testDate)).toBe(false) // 30 is outside 10-20
  })

  test('RoutineScheduler start and stop manages interval lifecycle', () => {
    vi.useFakeTimers()
    const scheduler = new RoutineScheduler({
      baseDir: tmpDir,
      checkIntervalMs: 2000,
      notificationEnabled: false
    })

    const checkSpy = vi.spyOn(scheduler, 'checkAndRunDueRoutines').mockResolvedValue([])

    // Start scheduler
    scheduler.start()
    // Calling start again does nothing
    scheduler.start()

    // Advance timers for initial timeout (1000ms)
    vi.advanceTimersByTime(1000)
    expect(checkSpy).toHaveBeenCalledTimes(1)

    // Advance timers for interval check (2000ms)
    vi.advanceTimersByTime(2000)
    expect(checkSpy).toHaveBeenCalledTimes(2)

    // Stop scheduler
    scheduler.stop()
    vi.advanceTimersByTime(4000)
    expect(checkSpy).toHaveBeenCalledTimes(2)

    vi.useRealTimers()
  })

  test('loadAndParseRoutines uses cache and purges deleted routines', () => {
    const routineContent = `---
id: cached-routine
title: Cached Routine
cadence: 0 10 * * *
objective: Test caching
steps:
- echo cache
---
`
    saveRoutine('cached-routine', routineContent, tmpDir)

    const scheduler = new RoutineScheduler({ baseDir: tmpDir, notificationEnabled: false })

    // First parse: adds to cache
    const routines1 = scheduler.loadAndParseRoutines()
    expect(routines1.has('cached-routine')).toBe(true)

    // Second parse without file change: reuses cache
    const routines2 = scheduler.loadAndParseRoutines()
    expect(routines2.get('cached-routine')).toBe(routines1.get('cached-routine'))

    // Delete routine from disk: purged from cache
    fs.rmSync(path.join(tmpDir, 'routines', 'cached-routine'), { recursive: true, force: true })
    const routines3 = scheduler.loadAndParseRoutines()
    expect(routines3.has('cached-routine')).toBe(false)
  })

  test('getRoutinesBaseDir falls back to getHalDir() correctly', () => {
    expect(getRoutinesBaseDir()).toBe(path.join(tmpDir, 'routines'))
    expect(loadRoutine('non-existent-id', tmpDir)).toBeNull()
    expect(listRoutines(path.join(tmpDir, 'non-existent-subpath'))).toEqual([])

    // Save routine twice to cover directory exists branch
    const id = 're-save-test'
    saveRoutine(id, '--- \n id: re-save-test \n ---', tmpDir)
    saveRoutine(id, '--- \n id: re-save-test \n ---', tmpDir)
  })

  test('sendDesktopNotification supports darwin platform', () => {
    const origPlatform = process.platform
    try {
      Object.defineProperty(process, 'platform', { value: 'darwin' })
      sendDesktopNotification('Title', 'Message')
    } finally {
      Object.defineProperty(process, 'platform', { value: origPlatform })
    }
  })

  test('appendRoutineDailyLog formats errors and handles missing entries', () => {
    const routine = {
      id: 'error-routine',
      title: 'Error Routine',
      cadence: '0 8 * * *',
      objective: 'Test error logging',
      steps: ['echo test']
    }
    const logPath = appendRoutineDailyLog(
      routine,
      {
        success: false,
        error: 'Execution failed with code 1',
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString()
      },
      tmpDir
    )
    const content = fs.readFileSync(logPath, 'utf8')
    expect(content).toContain('- **Error:** Execution failed with code 1')
    expect(content).toContain('- **Status:** Failed')
  })

  test('matchesCron handles lists, invalid ranges, and date part mismatches', () => {
    // 2026-09-21 08:30:00 (Monday, Month 9, DOM 21, Hour 8, Minute 30)
    const testDate = new Date(2026, 8, 21, 8, 30, 0)

    // Comma-separated list matching and non-matching
    expect(matchesCron('15,30,45 8 * * *', testDate)).toBe(true)
    expect(matchesCron('10,20,40 8 * * *', testDate)).toBe(false)

    // Range edge cases: NaN range, out-of-range value
    expect(matchesCron('NaN-NaN 8 * * *', testDate)).toBe(false)
    expect(matchesCron('0-15 8 * * *', testDate)).toBe(false)

    // Day of month (DOM) mismatch
    expect(matchesCron('30 8 1 * *', testDate)).toBe(false)
    expect(matchesCron('30 8 21 * *', testDate)).toBe(true)

    // Month mismatch
    expect(matchesCron('30 8 * 1 *', testDate)).toBe(false)
    expect(matchesCron('30 8 * 9 *', testDate)).toBe(true)

    // Day of week (DOW) mismatch (Monday is 1)
    expect(matchesCron('30 8 * * 0', testDate)).toBe(false)
    expect(matchesCron('30 8 * * 1', testDate)).toBe(true)
  })

  test('isRoutineDue returns false for missing cron or when already run in current minute', () => {
    const scheduler = new RoutineScheduler({ baseDir: tmpDir, notificationEnabled: false })
    const routine = {
      id: 'no-cron-routine',
      title: 'No Cron',
      cadence: 'invalid cadence',
      objective: 'Test no cron',
      steps: ['echo test']
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(scheduler.isRoutineDue(routine as any, new Date())).toBe(false)

    const validRoutine = {
      id: 'min-routine',
      title: 'Min Routine',
      cadence: '* * * * *',
      objective: 'Test min routine',
      steps: ['echo test']
    }
    const now = new Date()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(scheduler.isRoutineDue(validRoutine as any, now)).toBe(true)

    // Second check in the same minute returns false
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(scheduler.isRoutineDue(validRoutine as any, now)).toBe(false)
  })

  test('loadAndParseRoutines logs read errors and unparseable cadences', () => {
    const scheduler = new RoutineScheduler({ baseDir: tmpDir, notificationEnabled: false })

    // Create a routine directory with unparseable cadence
    saveRoutine('bad-cadence', '---\nid: bad-cadence\ntitle: Bad Cadence\ncadence: no-cron-here\nobjective: test\nsteps:\n  - echo 1\n---\n', tmpDir)

    // Save a valid routine and make file unreadable via chmod
    saveRoutine('unreadable-routine', '---\nid: unreadable-routine\ntitle: Unreadable\ncadence: "* * * * *"\nobjective: test\nsteps:\n  - echo 1\n---\n', tmpDir)
    const unreadableFilePath = path.join(tmpDir, 'routines', 'unreadable-routine', 'ROUTINE.md')
    fs.chmodSync(unreadableFilePath, 0o000)

    try {
      const routines = scheduler.loadAndParseRoutines()
      expect(routines.has('bad-cadence')).toBe(true)
      expect(routines.get('bad-cadence')?.cron).toBeUndefined()
      expect(routines.has('unreadable-routine')).toBe(false)
    } finally {
      fs.chmodSync(unreadableFilePath, 0o644)
    }
  })

  test('executeRoutine handles Brain error responses, notifies and logs failure', async () => {
    const scheduler = new RoutineScheduler({ baseDir: tmpDir, notificationEnabled: true })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const notifySpy = vi.spyOn(scheduler as any, 'notify')

    const routine = {
      id: 'failing-routine',
      title: 'Failing Routine',
      cadence: '* * * * *',
      objective: 'Test failure handling',
      steps: ['echo fail']
    }

    const { Brain } = await import('../../src/brain')
    vi.spyOn(Brain.prototype, 'think').mockImplementation(async function* () {
      yield { type: 'command', value: 'echo fail' }
      yield { type: 'output', value: 'command output' }
      yield { type: 'content', value: 'partial summary' }
      yield { type: 'error', value: 'Step command failed with exit 1' }
    })

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await expect(scheduler.executeRoutine(routine as any)).rejects.toThrow('Step command failed with exit 1')
    expect(notifySpy).toHaveBeenCalledWith('Hal Routine Failed', expect.stringContaining('Failing Routine failed'))

    const logPath = getRoutineDailyLogPath(routine.id, new Date(), tmpDir)
    expect(fs.existsSync(logPath)).toBe(true)
    const logContent = fs.readFileSync(logPath, 'utf8')
    expect(logContent).toContain('Step command failed with exit 1')
  })

  test('scheduler start logs unexpected errors during loop and initial check', async () => {
    vi.useFakeTimers()
    const scheduler = new RoutineScheduler({
      baseDir: tmpDir,
      checkIntervalMs: 1000,
      notificationEnabled: false
    })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const logSpy = vi.spyOn(scheduler as any, 'log')
    vi.spyOn(scheduler, 'checkAndRunDueRoutines').mockRejectedValue(new Error('Tick exploded'))

    scheduler.start()

    // Initial check triggers
    await vi.advanceTimersByTimeAsync(1000)
    expect(logSpy).toHaveBeenCalledWith('ERROR', expect.stringContaining('Unexpected error in initial scheduler check'))

    // Interval check triggers
    await vi.advanceTimersByTimeAsync(1000)
    expect(logSpy).toHaveBeenCalledWith('ERROR', expect.stringContaining('Unexpected error in scheduler loop'))

    scheduler.stop()
    vi.useRealTimers()
  })

  test('sendDesktopNotification executes safely on linux platform', () => {
    const origPlatform = process.platform
    Object.defineProperty(process, 'platform', { value: 'linux' })

    try {
      expect(() => sendDesktopNotification('Test Title', 'Test Message')).not.toThrow()
    } finally {
      Object.defineProperty(process, 'platform', { value: origPlatform })
    }
  })

  test('checkAndRunDueRoutines skips routines currently running', async () => {
    const routineContent = `---
id: routine-skip-running
title: Skip Running
cadence: "* * * * *"
objective: Test skip running
steps:
- echo test
---`
    saveRoutine('routine-skip-running', routineContent, tmpDir)
    const scheduler = new RoutineScheduler({ baseDir: tmpDir, notificationEnabled: false })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(scheduler as any).runningRoutines.add('routine-skip-running')

    const execSpy = vi.spyOn(scheduler, 'executeRoutine')
    const results = await scheduler.checkAndRunDueRoutines(new Date())
    expect(results).toHaveLength(0)
    expect(execSpy).not.toHaveBeenCalled()
  })

  test('isRoutineDue returns false when date does not match cron', () => {
    const scheduler = new RoutineScheduler({ baseDir: tmpDir })
    const notDue = scheduler.isRoutineDue({
      id: 'routine-not-due',
      title: 'Not Due',
      cadence: '0 0 1 1 *',
      objective: 'Run only on Jan 1',
      steps: ['echo new year']
    }, new Date(2026, 5, 15, 12, 0, 0))
    expect(notDue).toBe(false)
  })

  describe('cleanRoutineDailyLogs & retention', () => {
    test('returns empty array if routine log directory does not exist', () => {
      const deleted = cleanRoutineDailyLogs('non-existent-routine', 7, tmpDir)
      expect(deleted).toEqual([])
    })

    test('deletes logs older than retention period and preserves recent logs', () => {
      const routineId = 'cleanup-test-routine'
      const routineLogDir = getRoutineDailyLogDir(routineId, tmpDir)
      const baseDate = new Date(2026, 5, 20, 12, 0, 0)
      const oldLogPath1 = path.join(routineLogDir, '2026-06-10.log')
      const oldLogPath2 = path.join(routineLogDir, '2026-06-12.log')
      const boundaryLogPath = path.join(routineLogDir, '2026-06-13.log')
      const recentLogPath = path.join(routineLogDir, '2026-06-18.log')
      const nonMatchingFile = path.join(routineLogDir, 'other.log.bak')
      const subDir = path.join(routineLogDir, 'nested-dir')
      fs.mkdirSync(subDir, { recursive: true })
      fs.writeFileSync(oldLogPath1, 'old log 1')
      fs.writeFileSync(oldLogPath2, 'old log 2')
      fs.writeFileSync(boundaryLogPath, 'boundary log')
      fs.writeFileSync(recentLogPath, 'recent log')
      fs.writeFileSync(nonMatchingFile, 'bak log')

      const deleted = cleanRoutineDailyLogs(routineId, 7, tmpDir, baseDate)
      expect(deleted).toHaveLength(2)
      expect(deleted).toContain(oldLogPath1)
      expect(deleted).toContain(oldLogPath2)
      expect(fs.existsSync(oldLogPath1)).toBe(false)
      expect(fs.existsSync(oldLogPath2)).toBe(false)
      expect(fs.existsSync(boundaryLogPath)).toBe(true)
      expect(fs.existsSync(recentLogPath)).toBe(true)
      expect(fs.existsSync(nonMatchingFile)).toBe(true)
    })

    test('uses config retentionDays when retentionDays is undefined', () => {
      const routineId = 'config-retention-routine'
      const routineLogDir = getRoutineDailyLogDir(routineId, tmpDir)
      const baseDate = new Date(2026, 5, 20, 12, 0, 0)
      const oldLogPath = path.join(routineLogDir, '2026-06-01.log')
      const recentLogPath = path.join(routineLogDir, '2026-06-19.log')
      fs.mkdirSync(routineLogDir, { recursive: true })
      fs.writeFileSync(oldLogPath, 'old log')
      fs.writeFileSync(recentLogPath, 'recent log')

      const deleted = cleanRoutineDailyLogs(routineId, undefined, tmpDir, baseDate)
      expect(deleted).toContain(oldLogPath)
      expect(fs.existsSync(oldLogPath)).toBe(false)
      expect(fs.existsSync(recentLogPath)).toBe(true)
    })

    test('cleanAllRoutineDailyLogs cleans across all routines and ignores non-directories', () => {
      const baseDate = new Date(2026, 5, 20, 12, 0, 0)
      const emptyResult = cleanAllRoutineDailyLogs(7, path.join(tmpDir, 'empty-base'), baseDate)
      expect(emptyResult).toEqual({})

      const routinesLogDir = path.join(tmpDir, 'logs', 'routines')
      const routine1Dir = path.join(routinesLogDir, 'routine-1')
      const routine2Dir = path.join(routinesLogDir, 'routine-2')
      const strayFile = path.join(routinesLogDir, 'stray-file.txt')
      fs.mkdirSync(routine1Dir, { recursive: true })
      fs.mkdirSync(routine2Dir, { recursive: true })
      fs.writeFileSync(strayFile, 'stray file')

      const oldLog1 = path.join(routine1Dir, '2026-06-01.log')
      const recentLog1 = path.join(routine1Dir, '2026-06-19.log')
      const oldLog2 = path.join(routine2Dir, '2026-06-05.log')
      fs.writeFileSync(oldLog1, 'old 1')
      fs.writeFileSync(recentLog1, 'recent 1')
      fs.writeFileSync(oldLog2, 'old 2')

      const allDeleted = cleanAllRoutineDailyLogs(7, tmpDir, baseDate)
      expect(allDeleted['routine-1']).toContain(oldLog1)
      expect(allDeleted['routine-1']).not.toContain(recentLog1)
      expect(allDeleted['routine-2']).toContain(oldLog2)
      expect(fs.existsSync(oldLog1)).toBe(false)
      expect(fs.existsSync(recentLog1)).toBe(true)
      expect(fs.existsSync(oldLog2)).toBe(false)
      expect(fs.existsSync(strayFile)).toBe(true)
    })

    test('appendRoutineDailyLog triggers cleanRoutineDailyLogs with retentionDays', () => {
      const routine = {
        id: 'append-clean-test',
        title: 'Append Clean Test',
        cadence: '* * * * *',
        objective: 'Testing cleanup on append',
        steps: ['echo 1']
      }
      const routineLogDir = getRoutineDailyLogDir(routine.id, tmpDir)
      const oldLogPath = path.join(routineLogDir, '2026-06-01.log')
      const appendDate = new Date(2026, 5, 20, 12, 0, 0)
      fs.mkdirSync(routineLogDir, { recursive: true })
      fs.writeFileSync(oldLogPath, 'old log')

      const newLogPath = appendRoutineDailyLog(
        routine,
        { success: true, output: 'ok', startedAt: '2026-06-20T12:00:00Z', finishedAt: '2026-06-20T12:00:01Z' },
        tmpDir,
        appendDate,
        7
      )
      expect(fs.existsSync(newLogPath)).toBe(true)
      expect(fs.existsSync(oldLogPath)).toBe(false)
    })

    test('RoutineScheduler exposes logRetentionDays and cleanup methods', () => {
      const scheduler = new RoutineScheduler({
        baseDir: tmpDir,
        logRetentionDays: 14,
        notificationEnabled: false
      })
      expect(scheduler.getLogRetentionDays()).toBe(14)

      const routineId = 'scheduler-clean-routine'
      const routineLogDir = getRoutineDailyLogDir(routineId, tmpDir)
      const oldLogPath = path.join(routineLogDir, '2020-01-01.log')
      fs.mkdirSync(routineLogDir, { recursive: true })
      fs.writeFileSync(oldLogPath, 'ancient log')

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const logSpy = vi.spyOn(scheduler as any, 'log')
      const deleted = scheduler.cleanRoutineLogs(routineId)
      expect(deleted).toContain(oldLogPath)
      expect(logSpy).toHaveBeenCalledWith('INFO', expect.stringContaining('Cleaned 1 old log file(s) for routine "scheduler-clean-routine"'), routineId)

      // No files left to clean -> log is not called again
      logSpy.mockClear()
      const deletedEmpty = scheduler.cleanRoutineLogs(routineId)
      expect(deletedEmpty).toHaveLength(0)
      expect(logSpy).not.toHaveBeenCalled()

      // Test cleanAllRoutineLogs
      const allCleaned = scheduler.cleanAllRoutineLogs()
      expect(allCleaned[routineId]).toBeDefined()
    })

    test('RoutineScheduler executeRoutine cleans old logs during execution', async () => {
      const routineContent = `---
id: exec-clean-routine
title: Exec Clean Routine
cadence: "* * * * *"
objective: Test log retention on execute
steps:
- echo test-clean
---`
      saveRoutine('exec-clean-routine', routineContent, tmpDir)
      const scheduler = new RoutineScheduler({
        baseDir: tmpDir,
        logRetentionDays: 7,
        notificationEnabled: false
      })
      const routineLogDir = getRoutineDailyLogDir('exec-clean-routine', tmpDir)
      const oldLogPath = path.join(routineLogDir, '2020-01-01.log')
      fs.mkdirSync(routineLogDir, { recursive: true })
      fs.writeFileSync(oldLogPath, 'ancient log')

      const routine = scheduler.loadAndParseRoutines().get('exec-clean-routine')!
      await scheduler.executeRoutine(routine)

      expect(fs.existsSync(oldLogPath)).toBe(false)
    })
  })
})
