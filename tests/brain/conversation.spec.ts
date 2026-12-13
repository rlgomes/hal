import {
  describe,
  test,
  expect,
  beforeEach,
  afterEach
} from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import chalk from 'chalk'
import { ConversationLogger } from '../../src/brain/conversation'

describe('ConversationLogger', () => {
  let tmpDir: string
  let logger: ConversationLogger

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-conversations-'))
    logger = new ConversationLogger({ dir: tmpDir })
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  test('resolves directory and computes daily rotating log file path', () => {
    expect(logger.getDirectory()).toBe(tmpDir)

    const testDate = new Date('2026-11-27T12:00:00.000Z')
    expect(logger.getDateString(testDate)).toBe('2026-11-27')
    expect(logger.getLogFilePath(testDate)).toBe(path.join(tmpDir, '2026-11-27.log'))
  })

  test('logs user prompt and strips ANSI escape codes', () => {
    const testDate = new Date('2026-11-27T10:15:30.000Z')
    const styledPrompt = chalk.cyan('how do I check disk space?')

    logger.logPrompt(styledPrompt, testDate)

    const logPath = logger.getLogFilePath(testDate)
    expect(fs.existsSync(logPath)).toBe(true)

    const content = fs.readFileSync(logPath, 'utf-8')
    expect(content).toContain('[2026-11-27T10:15:30.000Z] [User]')
    expect(content).toContain('how do I check disk space?')
    expect(content).not.toContain('\x1b[')
  })

  test('does not log empty or whitespace-only prompts', () => {
    const testDate = new Date('2026-11-27T10:15:30.000Z')
    logger.logPrompt('   ', testDate)

    const logPath = logger.getLogFilePath(testDate)
    expect(fs.existsSync(logPath)).toBe(false)
  })

  test('logs hal response with action message and handles multi-line content', () => {
    const testDate = new Date('2026-11-27T10:15:35.000Z')
    const response = 'You can use df -h to view free space.\nLine 2 detail.'
    const action = 'Run: df -h • Tab to accept • Ctrl+Enter to run'

    logger.logResponse(response, action, testDate)

    const logPath = logger.getLogFilePath(testDate)
    const content = fs.readFileSync(logPath, 'utf-8')

    expect(content).toContain('[2026-11-27T10:15:35.000Z] [Hal]')
    expect(content).toContain('You can use df -h to view free space.\nLine 2 detail.')
    expect(content).toContain('Action: Run: df -h • Tab to accept • Ctrl+Enter to run')
  })

  test('daily rotating log writes to different files across days and appends within the same day', () => {
    const day1 = new Date('2026-11-26T23:59:00.000Z')
    const day2 = new Date('2026-11-27T00:01:00.000Z')

    logger.logPrompt('Question on day 1', day1)
    logger.logResponse('Answer on day 1', undefined, day1)

    logger.logPrompt('Question on day 2', day2)
    logger.logResponse('Answer on day 2', undefined, day2)

    const fileDay1 = logger.getLogFilePath(day1)
    const fileDay2 = logger.getLogFilePath(day2)

    expect(fileDay1).not.toBe(fileDay2)
    expect(fs.existsSync(fileDay1)).toBe(true)
    expect(fs.existsSync(fileDay2)).toBe(true)

    const contentDay1 = fs.readFileSync(fileDay1, 'utf-8')
    const contentDay2 = fs.readFileSync(fileDay2, 'utf-8')

    expect(contentDay1).toContain('Question on day 1')
    expect(contentDay1).toContain('Answer on day 1')
    expect(contentDay1).not.toContain('Question on day 2')

    expect(contentDay2).toContain('Question on day 2')
    expect(contentDay2).toContain('Answer on day 2')
    expect(contentDay2).not.toContain('Question on day 1')

    // Appending a second exchange on day 2
    logger.logPrompt('Follow up on day 2', day2)
    const updatedContentDay2 = fs.readFileSync(fileDay2, 'utf-8')
    expect(updatedContentDay2).toContain('Question on day 2')
    expect(updatedContentDay2).toContain('Follow up on day 2')
  })

  test('correctly parses log entries back into structured objects', () => {
    const day = new Date('2026-11-27T14:00:00.000Z')
    logger.logPrompt('how do I list files?', day)
    logger.logResponse('Use ls -la.', 'Run: ls -la', day)

    const entries = logger.getEntries(day)
    expect(entries).toHaveLength(2)

    expect(entries[0]).toEqual({
      timestamp: '2026-11-27T14:00:00.000Z',
      role: 'user',
      text: 'how do I list files?'
    })

    expect(entries[1]).toEqual({
      timestamp: '2026-11-27T14:00:00.000Z',
      role: 'hal',
      text: 'Use ls -la.',
      action: 'Run: ls -la'
    })
  })

  test('getDates and getAllEntries retrieve across days with limit', () => {
    const day1 = new Date('2026-11-25T10:00:00.000Z')
    const day2 = new Date('2026-11-26T10:00:00.000Z')
    const day3 = new Date('2026-11-27T10:00:00.000Z')

    logger.logPrompt('Q1', day1)
    logger.logPrompt('Q2', day2)
    logger.logPrompt('Q3', day3)

    const dates = logger.getDates()
    expect(dates).toEqual(['2026-11-25', '2026-11-26', '2026-11-27'])

    const all = logger.getAllEntries()
    expect(all).toHaveLength(3)

    const lastTwo = logger.getAllEntries(2)
    expect(lastTwo).toHaveLength(2)
    expect(lastTwo[0].text).toBe('Q2')
    expect(lastTwo[1].text).toBe('Q3')
  })

  test('handles missing directory, missing date logs, and action-only entries', () => {
    const nestedDir = path.join(tmpDir, 'nested', 'conversations')
    const freshLogger = new ConversationLogger({ dir: nestedDir })

    expect(freshLogger.getDates()).toEqual([])
    expect(freshLogger.getEntries('2026-01-01')).toEqual([])

    const day = new Date('2026-11-28T09:00:00.000Z')
    freshLogger.logResponse('', 'Run: pwd', day)
    expect(fs.existsSync(nestedDir)).toBe(true)

    const entries = freshLogger.getEntries(day)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toEqual({
      timestamp: '2026-11-28T09:00:00.000Z',
      role: 'hal',
      text: '',
      action: 'Run: pwd'
    })
  })

  test('rotate archives active daily logs and starts fresh for subsequent entries', () => {
    const day1 = new Date('2026-11-26T10:00:00.000Z')
    const day2 = new Date('2026-11-27T10:00:00.000Z')
    const day2Later = new Date('2026-11-27T11:00:00.000Z')

    logger.logPrompt('Before clear day 1', day1)
    logger.logPrompt('Before clear day 2', day2)

    const rotatedFirst = logger.rotate()
    expect(rotatedFirst).toEqual([
      path.join(tmpDir, '2026-11-26.1.log'),
      path.join(tmpDir, '2026-11-27.1.log')
    ])
    expect(fs.existsSync(path.join(tmpDir, '2026-11-26.1.log'))).toBe(true)
    expect(fs.existsSync(path.join(tmpDir, '2026-11-27.1.log'))).toBe(true)
    expect(fs.readFileSync(path.join(tmpDir, '2026-11-27.1.log'), 'utf-8')).toContain('Before clear day 2')
    expect(logger.getDates()).toEqual([])
    expect(logger.getAllEntries()).toEqual([])

    // Calling rotate when nothing is active is a no-op
    expect(logger.rotate()).toEqual([])

    // New entries logged after clear go into a fresh active daily log
    logger.logPrompt('After first clear', day2Later)
    expect(logger.getAllEntries()).toEqual([
      {
        timestamp: '2026-11-27T11:00:00.000Z',
        role: 'user',
        text: 'After first clear'
      }
    ])

    // Rotating again increments the archive suffix without overwriting .1.log
    const rotatedSecond = logger.rotate()
    expect(rotatedSecond).toEqual([path.join(tmpDir, '2026-11-27.2.log')])
    expect(fs.readFileSync(path.join(tmpDir, '2026-11-27.1.log'), 'utf-8')).toContain('Before clear day 2')
    expect(fs.readFileSync(path.join(tmpDir, '2026-11-27.2.log'), 'utf-8')).toContain('After first clear')
    expect(logger.getAllEntries()).toEqual([])
  })
})
