import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { ShellHistory } from '../src/history'
import { LLM } from '../src/llm'

vi.mock('../src/llm')

describe('ShellHistory', () => {
  let tmpDir: string
  let historyFile: string
  let legacyFile: string
  let llm: any

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-history-test-'))
    historyFile = path.join(tmpDir, 'history.db')
    legacyFile = path.join(tmpDir, 'shell_history.yaml')
    process.env.JARVIS_HISTORY_FILE = historyFile
    process.env.JARVIS_CONFIG = tmpDir

    llm = new LLM()
    llm.getDelegate = vi.fn().mockReturnValue({
      stream: vi.fn()
    })
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
    delete process.env.JARVIS_HISTORY_FILE
    delete process.env.JARVIS_CONFIG
  })

  it('should initialize an empty database', () => {
    const history = new ShellHistory(llm)
    expect(history.getAllHistory()).toEqual([])
  })

  it('should log and retrieve history', () => {
    const history = new ShellHistory(llm)
    const entry = { timestamp: '2026-05-12T00:00:00Z', input: 'ls', output: 'file1' }
    history.logCommandHistory(entry)
    expect(history.getAllHistory()).toEqual([entry])
  })

  it('should search history correctly', () => {
    const history = new ShellHistory(llm)
    history.logCommandHistory({ timestamp: '1', input: 'npm install', output: 'ok' })
    history.logCommandHistory({ timestamp: '2', input: 'ls', output: 'file1' })
    history.logCommandHistory({ timestamp: '3', input: 'npm start', output: 'running' })

    const results = history.searchHistory('npm')
    expect(results).toHaveLength(2)
    expect(results[0].input).toBe('npm install')
    expect(results[1].input).toBe('npm start')
  })

  it('should migrate legacy history', () => {
    const legacyData = [
      { timestamp: '1', input: 'legacy cmd', output: 'done' }
    ]
    const yaml = require('yaml')
    fs.writeFileSync(legacyFile, yaml.stringify(legacyData))

    const history = new ShellHistory(llm)
    expect(history.getAllHistory()).toEqual(legacyData)
  })

  it('should respect limits in searchHistory', () => {
    const history = new ShellHistory(llm)
    for (let i = 1; i <= 20; i++) {
      history.logCommandHistory({ timestamp: i.toString(), input: `cmd ${i}`, output: 'out' })
    }

    const results = history.searchHistory(undefined, 5)
    expect(results).toHaveLength(5)
    expect(results[results.length - 1].input).toBe('cmd 20')
  })
})
