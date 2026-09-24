import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { ShellHistory } from '../src/history'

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

  it('reloads history from existing history.json file on disk and handles empty files', () => {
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

  it('uses default history directory under getHalDir() when HAL_HISTORY_DIR is not set and handles empty dates', () => {
    delete process.env.HAL_HISTORY_DIR
    const history = new ShellHistory()
    expect(history.getAllHistory()).toEqual([])
    expect(history.getAllHistory('1999-01-01')).toEqual([])
  })
})
