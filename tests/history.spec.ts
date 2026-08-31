import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { ShellHistory } from '../src/history'
import { LLM } from '../src/llm'

vi.mock('../src/llm')

describe('ShellHistory', () => {
  let tmpDir: string
  let legacyFile: string
  let legacyJsonFile: string
  let llm: any
  let todayTimestamp: string
  let todayDateStr: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-history-test-'))
    legacyFile = path.join(tmpDir, 'shell_history.yaml')
    legacyJsonFile = path.join(tmpDir, 'history.json')
    process.env.JARVIS_HISTORY_DIR = path.join(tmpDir, 'history')
    process.env.JARVIS_HISTORY_FILE = legacyJsonFile
    process.env.JARVIS_CONFIG = tmpDir

    llm = new LLM()
    llm.getDelegate = vi.fn().mockReturnValue({
      stream: vi.fn()
    })

    const today = new Date()
    todayTimestamp = today.toISOString()
    todayDateStr = today.toISOString().split('T')[0]
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
    delete process.env.JARVIS_HISTORY_DIR
    delete process.env.JARVIS_HISTORY_FILE
    delete process.env.JARVIS_CONFIG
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
})
