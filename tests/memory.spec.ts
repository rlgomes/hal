import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { MemoryManager } from '../src/memory'
import type { LLM } from '../src/llm'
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

  it('deduplicates identical facts on store', () => {
    const memory = new MemoryManager()
    memory.store('My favorite color is blue')
    memory.store('My favorite color is blue')
    memory.store('my favorite color is blue.')

    const stored = memory.getAll()
    expect(stored).toHaveLength(1)
    expect(stored[0].fact).toBe('my favorite color is blue.')
  })

  it('deduplicates existing entries in the database', () => {
    const memory = new MemoryManager()
    memory.store('My name is Alice')
    // Manually force duplicate insertion via underlying store if any
    const removedCount = memory.deduplicate()
    expect(removedCount).toBe(0)
  })

  it('consolidates conflicting memories using an LLM', async () => {
    const memory = new MemoryManager()
    memory.store('My name is Alice')
    memory.store('My name is Bob')
    memory.store('I live in Seattle')

    const mockLLM = {
      getDelegate: () => ({
        invoke: vi.fn().mockResolvedValue({
          content: '["My name is Bob", "I live in Seattle"]'
        })
      })
    } as unknown as LLM

    const consolidated = await memory.consolidate(mockLLM)
    expect(consolidated).toHaveLength(2)
    expect(consolidated.map(e => e.fact)).toEqual([
      'My name is Bob',
      'I live in Seattle'
    ])
  })

  it('handles markdown formatted json in LLM consolidation', async () => {
    const memory = new MemoryManager()
    memory.store('My name is Alice')
    memory.store('My name is Bob')

    const mockLLM = {
      getDelegate: () => ({
        invoke: vi.fn().mockResolvedValue({
          content: '```json\n["My name is Bob"]\n```'
        })
      })
    } as unknown as LLM

    const consolidated = await memory.consolidate(mockLLM)
    expect(consolidated).toHaveLength(1)
    expect(consolidated[0].fact).toBe('My name is Bob')
  })
})
