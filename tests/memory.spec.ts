import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { MemoryManager } from '../src/memory'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'

describe('MemoryManager', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-memory-test-'))
    process.env.JARVIS_MEMORY_FILE = path.join(tmpDir, 'memory.json')
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('stores a fact in the database', () => {
    const memory = new MemoryManager()
    memory.store('My favorite color is blue')

    const stored = memory.getAll()
    expect(stored).toHaveLength(1)
    expect(stored[0].fact).toBe('My favorite color is blue')
  })

  it('searches facts correctly', () => {
    const memory = new MemoryManager()
    memory.store('I live in New York')
    memory.store('My favorite animal is a dog')

    const results = memory.search('York')
    expect(results).toHaveLength(1)
    expect(results[0].fact).toBe('I live in New York')
  })
})
