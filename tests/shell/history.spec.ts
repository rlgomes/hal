import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach
} from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { ShellHistory } from '../../src/shell/history'
import { hal } from '../util'

describe('ShellHistory', () => {
  let tmpDir: string
  let legacyJsonFile: string
  let todayTimestamp: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-history-test-'))
    legacyJsonFile = path.join(tmpDir, 'history.json')
    process.env.HAL_HISTORY_DIR = path.join(tmpDir, 'history')
    process.env.HAL_HISTORY_FILE = legacyJsonFile
    process.env.HAL_CONFIG = tmpDir

    const today = new Date()
    todayTimestamp = today.toISOString()
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
    delete process.env.HAL_HISTORY_DIR
    delete process.env.HAL_HISTORY_FILE
    delete process.env.HAL_CONFIG
  })

  it('should initialize an empty database', () => {
    const history = new ShellHistory()
    expect(history.getAllHistory()).toEqual([])
  })

  it('should log and retrieve history', () => {
    const history = new ShellHistory()
    const entry = { timestamp: todayTimestamp, input: 'ls', output: 'file1' }
    history.logCommandHistory(entry)
    expect(history.getAllHistory()).toEqual([entry])
  })

  it('should search history correctly', () => {
    const history = new ShellHistory()
    history.logCommandHistory({ timestamp: todayTimestamp, input: 'npm install', output: 'ok' })
    history.logCommandHistory({ timestamp: todayTimestamp, input: 'ls', output: 'file1' })
    history.logCommandHistory({ timestamp: todayTimestamp, input: 'npm start', output: 'running' })

    const results = history.searchHistory('npm')
    expect(results).toHaveLength(2)
    expect(results[0].input).toBe('npm install')
    expect(results[1].input).toBe('npm start')
  })

  it('should respect limits in searchHistory', () => {
    const history = new ShellHistory()
    for (let i = 1; i <= 20; i++) {
      // Just use slightly increasing timestamps for today
      const d = new Date()
      d.setSeconds(d.getSeconds() + i)
      history.logCommandHistory({ timestamp: d.toISOString(), input: `cmd ${i}`, output: 'out' })
    }

    const results = history.searchHistory(undefined, 5)
    expect(results).toHaveLength(5)
    expect(results[results.length - 1].input).toBe('cmd 20')
  })

  it('reloads history from existing history.json file on disk', () => {
    const history1 = new ShellHistory()
    const entry = { timestamp: todayTimestamp, input: 'git commit -m "feat"', output: '[main 12345]' }
    history1.logCommandHistory(entry)

    // Second instance reloads from the saved file on disk
    const history2 = new ShellHistory()
    expect(history2.getAllHistory()).toEqual([entry])

    // Empty or whitespace history.json file
    const dateStr = todayTimestamp.split('T')[0]
    const dbFile = path.join(process.env.HAL_HISTORY_DIR!, dateStr, 'history.json')
    fs.writeFileSync(dbFile, '   ')

    const history3 = new ShellHistory()
    expect(history3.getAllHistory()).toEqual([])
  })

  it('handles numeric timestamps and sorts entries chronologically', () => {
    const history = new ShellHistory()
    const now = Date.now()

    history.logCommandHistory({ timestamp: String(now + 2000), input: 'third', output: '3' })
    history.logCommandHistory({ timestamp: String(now), input: 'first', output: '1' })
    history.logCommandHistory({ timestamp: String(now + 1000), input: 'second', output: '2' })

    const entries = history.getAllHistory()
    expect(entries.map(e => e.input)).toEqual(['first', 'second', 'third'])
  })

  it('uses default history directory when HAL_HISTORY_DIR is not set', () => {
    delete process.env.HAL_HISTORY_DIR
    const history = new ShellHistory()
    expect(history.getAllHistory()).toEqual([])
    expect(history.getAllHistory('1999-01-01')).toEqual([])
  })

  describe('clearHistory', () => {
    it('returns empty result when history directory does not exist or has no entries', () => {
      const history = new ShellHistory()
      // Remove history dir to test non-existent check
      fs.rmSync(process.env.HAL_HISTORY_DIR!, { recursive: true, force: true })
      const result = history.clearHistory({ all: true })
      expect(result.deletedFolders).toEqual([])
      expect(result.deletedEntriesCount).toBe(0)
    })

    it('clears all history folders and entries when all is true', () => {
      const history = new ShellHistory()
      history.logCommandHistory({ timestamp: '2026-10-01T10:00:00Z', input: 'cmd 1', output: 'out 1' })
      history.logCommandHistory({ timestamp: '2026-10-02T10:00:00Z', input: 'cmd 2', output: 'out 2' })
      history.logCommandHistory({ timestamp: todayTimestamp, input: 'today cmd', output: 'ok' })

      // Create a dummy root history.json to ensure root cleanup works
      fs.writeFileSync(path.join(process.env.HAL_HISTORY_DIR!, 'history.json'), '{"dummy": true}')

      const result = history.clearHistory({ all: true })
      expect(result.deletedFolders).toHaveLength(3)
      expect(result.deletedEntriesCount).toBe(3)
      expect(history.getAllHistory('2026-10-01')).toEqual([])
      expect(history.getAllHistory('2026-10-02')).toEqual([])
      expect(history.getAllHistory()).toEqual([])
      expect(fs.existsSync(path.join(process.env.HAL_HISTORY_DIR!, 'history.json'))).toBe(false)
    })

    it('clears history older than 7 days (a week) while preserving newer history', () => {
      const history = new ShellHistory()
      // 10 days ago (older than a week)
      const date10DaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString()
      const date10Str = date10DaysAgo.split('T')[0]
      // 8 days ago (older than a week)
      const date8DaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString()
      const date8Str = date8DaysAgo.split('T')[0]
      // 2 days ago (within the week)
      const date2DaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString()
      const date2Str = date2DaysAgo.split('T')[0]

      history.logCommandHistory({ timestamp: date10DaysAgo, input: 'old cmd 1', output: '1' })
      history.logCommandHistory({ timestamp: date8DaysAgo, input: 'old cmd 2', output: '2' })
      history.logCommandHistory({ timestamp: date2DaysAgo, input: 'recent cmd', output: 'recent' })
      history.logCommandHistory({ timestamp: todayTimestamp, input: 'today cmd', output: 'today' })

      const result = history.clearHistory({ olderThanDays: 7 })
      expect(result.deletedFolders).toContain(date10Str)
      expect(result.deletedFolders).toContain(date8Str)
      expect(result.deletedFolders).not.toContain(date2Str)
      expect(result.deletedFolders).not.toContain(todayTimestamp.split('T')[0])
      expect(result.deletedEntriesCount).toBe(2)

      // Recent history should still exist
      expect(history.getAllHistory(date2Str)).toHaveLength(1)
      expect(history.getAllHistory()).toHaveLength(1)
    })

    it('clears history before a specific date', () => {
      const history = new ShellHistory()
      history.logCommandHistory({ timestamp: '2026-10-01T12:00:00Z', input: 'oct 1', output: '1' })
      history.logCommandHistory({ timestamp: '2026-10-05T12:00:00Z', input: 'oct 5', output: '5' })
      history.logCommandHistory({ timestamp: '2026-10-10T12:00:00Z', input: 'oct 10', output: '10' })

      const result = history.clearHistory({ beforeDate: '2026-10-05' })
      expect(result.deletedFolders).toEqual(['2026-10-01'])
      expect(result.deletedEntriesCount).toBe(1)
      expect(history.getAllHistory('2026-10-01')).toEqual([])
      expect(history.getAllHistory('2026-10-05')).toHaveLength(1)
      expect(history.getAllHistory('2026-10-10')).toHaveLength(1)
    })

    it('clears all previous history before today when olderThanDays is 0', () => {
      const history = new ShellHistory()
      const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
      const yesterdayStr = yesterday.split('T')[0]

      history.logCommandHistory({ timestamp: yesterday, input: 'yesterday cmd', output: 'yes' })
      history.logCommandHistory({ timestamp: todayTimestamp, input: 'today cmd', output: 'tod' })

      const result = history.clearHistory({ olderThanDays: 0 })
      expect(result.deletedFolders).toContain(yesterdayStr)
      expect(result.deletedFolders).not.toContain(todayTimestamp.split('T')[0])
      expect(history.getAllHistory(yesterdayStr)).toEqual([])
      expect(history.getAllHistory()).toHaveLength(1)
    })

    it('clears history on disk when not currently cached in memory', () => {
      const history1 = new ShellHistory()
      history1.logCommandHistory({ timestamp: '2026-10-01T10:00:00Z', input: 'offline cmd', output: 'ok' })

      const history2 = new ShellHistory()
      const result = history2.clearHistory({ all: true })
      expect(result.deletedFolders).toEqual(['2026-10-01'])
      expect(result.deletedEntriesCount).toBe(1)
    })
  })

  describe('cli history command', () => {
    it('prints today history or empty message', async () => {
      const emptyRes = await hal({
        args: ['--config', tmpDir, 'history'],
        env: { HAL_HISTORY_DIR: path.join(tmpDir, 'history') }
      })
      expect(emptyRes.output).toContain('No command history recorded for today.')

      const history = new ShellHistory()
      history.logCommandHistory({ timestamp: todayTimestamp, input: 'echo test-cli', output: 'ok' })

      const filledRes = await hal({
        args: ['--config', tmpDir, 'history'],
        env: { HAL_HISTORY_DIR: path.join(tmpDir, 'history') }
      })
      expect(filledRes.output).toContain('echo test-cli')
    })

    it('clears history via hal history --clear', async () => {
      const history = new ShellHistory()
      history.logCommandHistory({ timestamp: todayTimestamp, input: 'echo to-delete', output: 'ok' })

      const res = await hal({
        args: ['--config', tmpDir, 'history', '--clear'],
        env: { HAL_HISTORY_DIR: path.join(tmpDir, 'history') }
      })
      expect(res.output).toContain('Cleared command history')
      expect(new ShellHistory().getAllHistory()).toEqual([])

      const emptyClearRes = await hal({
        args: ['--config', tmpDir, 'history', '--clear'],
        env: { HAL_HISTORY_DIR: path.join(tmpDir, 'history') }
      })
      expect(emptyClearRes.output).toContain('No command history files found')
    })

    it('clears history older than days via hal history --clear --older-than 7', async () => {
      const history = new ShellHistory()
      const oldDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString()
      history.logCommandHistory({ timestamp: oldDate, input: 'old-cmd', output: 'ok' })
      history.logCommandHistory({ timestamp: todayTimestamp, input: 'new-cmd', output: 'ok' })

      const res = await hal({
        args: ['--config', tmpDir, 'history', '--clear', '--older-than', '7'],
        env: { HAL_HISTORY_DIR: path.join(tmpDir, 'history') }
      })
      expect(res.output).toContain('Cleared command history')
      expect(history.getAllHistory()).toHaveLength(1)
    })
  })
})
