import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { MemoryManager } from '../src/memory'
import type { LLM } from '../src/llm'
import { setJarvisDir } from '../src/config'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'

describe('MemoryManager', () => {
  let tmpDir: string
  const originalEnv = { ...process.env }

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-memory-test-'))
    setJarvisDir(tmpDir)
    process.env.JARVIS_MEMORY_FILE = path.join(tmpDir, 'memory.json')
  })

  afterEach(() => {
    process.env = originalEnv
    fs.rmSync(tmpDir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  describe('Initialization & Migration', () => {
    it('creates memory directory if it does not exist', () => {
      const nestedDir = path.join(tmpDir, 'nested', 'deep')
      process.env.JARVIS_MEMORY_FILE = path.join(nestedDir, 'memory.json')
      new MemoryManager()
      expect(fs.existsSync(nestedDir)).toBe(true)
    })

    it('loads existing memories from JSON file', () => {
      const memoryFile = path.join(tmpDir, 'memory.json')
      const initialData = JSON.stringify({
        memories: {
          row1: { fact: 'Initial remembered fact', timestamp: 1000 }
        }
      })
      fs.writeFileSync(memoryFile, initialData)

      const memory = new MemoryManager()
      const all = memory.getAll()
      expect(all).toHaveLength(1)
      expect(all[0].fact).toBe('Initial remembered fact')
      expect(all[0].timestamp).toBe(1000)
    })

    it('migrates legacy YAML file when JSON file is empty', () => {
      const yamlFile = path.join(tmpDir, 'memory.yaml')
      const yamlContent = `- fact: Legacy fact 1\n  timestamp: 100\n- fact: Legacy fact 2\n  timestamp: 200\n`
      fs.writeFileSync(yamlFile, yamlContent)

      const memory = new MemoryManager()
      const all = memory.getAll()
      expect(all).toHaveLength(2)
      expect(all[0].fact).toBe('Legacy fact 1')
      expect(all[1].fact).toBe('Legacy fact 2')

      // Verifies JSON file was written
      const memoryFile = path.join(tmpDir, 'memory.json')
      expect(fs.existsSync(memoryFile)).toBe(true)
    })

    it('throws error when legacy YAML is malformed', () => {
      const yamlFile = path.join(tmpDir, 'memory.yaml')
      fs.writeFileSync(yamlFile, 'INVALID: YAML: [')

      expect(() => new MemoryManager()).toThrow()
    })

    it('persists changes to disk when new facts are added', () => {
      const memory = new MemoryManager()
      memory.store('Persisted fact')

      const memoryFile = path.join(tmpDir, 'memory.json')
      expect(fs.existsSync(memoryFile)).toBe(true)
      const content = fs.readFileSync(memoryFile, 'utf-8')
      expect(content).toContain('Persisted fact')
    })
  })

  describe('store & deduplicate', () => {
    it('stores a fact in the database', () => {
      const memory = new MemoryManager()
      const result = memory.store('My favorite color is blue')

      expect(result).toBe('Successfully remembered: "My favorite color is blue"')
      const stored = memory.getAll()
      expect(stored).toHaveLength(1)
      expect(stored[0].fact).toBe('My favorite color is blue')
    })

    it('cleans natural language prefixes and quotes', () => {
      const memory = new MemoryManager()
      memory.store('please remember that my birthday is in May')
      memory.store('remember that I like apples')
      memory.store('store in memory exactly that "I drive a sedan"')
      memory.store("'User works remotely'")

      const facts = memory.getAll().map(e => e.fact)
      expect(facts).toContain('my birthday is in May')
      expect(facts).toContain('I like apples')
      expect(facts).toContain('I drive a sedan')
      expect(facts).toContain('User works remotely')
    })

    it('updates timestamp and content when storing an existing fact with punctuation differences', () => {
      const memory = new MemoryManager()
      memory.store('My favorite color is blue')
      const initialTimestamp = memory.getAll()[0].timestamp

      memory.store('my favorite color is blue.')
      const stored = memory.getAll()
      expect(stored).toHaveLength(1)
      expect(stored[0].fact).toBe('my favorite color is blue.')
      expect(stored[0].timestamp).toBeGreaterThanOrEqual(initialTimestamp)
    })

    it('deduplicates multiple duplicate entries keeping the newest one', () => {
      // Create initial store with duplicates directly in json
      const memoryFile = path.join(tmpDir, 'memory.json')
      const duplicateData = JSON.stringify({
        memories: {
          row1: { fact: 'User lives in Paris', timestamp: 100 },
          row2: { fact: 'user lives in paris.', timestamp: 200 },
          row3: { fact: 'User likes coffee', timestamp: 150 }
        }
      })
      fs.writeFileSync(memoryFile, duplicateData)

      const memory = new MemoryManager()
      expect(memory.getAll()).toHaveLength(3)

      const removedCount = memory.deduplicate()
      expect(removedCount).toBe(1)

      const remaining = memory.getAll()
      expect(remaining).toHaveLength(2)
      expect(remaining.map(r => r.fact)).toEqual(['User likes coffee', 'user lives in paris.'])
    })
  })

  describe('search', () => {
    it('searches facts correctly and case-insensitively', () => {
      const memory = new MemoryManager()
      memory.store('I live in New York')
      memory.store('My favorite animal is a dog')

      const results = memory.search('york')
      expect(results).toHaveLength(1)
      expect(results[0].fact).toBe('I live in New York')
    })

    it('filters out stop words during search', () => {
      const memory = new MemoryManager()
      memory.store('The quick brown fox')

      // 'what is the' are stop words, only 'fox' matches
      const results = memory.search('what is the fox')
      expect(results).toHaveLength(1)
      expect(results[0].fact).toBe('The quick brown fox')
    })

    it('returns empty array when search query matches nothing', () => {
      const memory = new MemoryManager()
      memory.store('I live in New York')

      const results = memory.search('Tokyo')
      expect(results).toHaveLength(0)
    })
  })

  describe('consolidate & consolidateInBackground', () => {
    it('returns immediately if memories count is 1 or less', async () => {
      const memory = new MemoryManager()
      memory.store('Only one fact')

      const mockInvoke = vi.fn()
      const mockLLM = {
        getDelegate: () => ({ invoke: mockInvoke })
      } as unknown as LLM

      const result = await memory.consolidate(mockLLM)
      expect(result).toHaveLength(1)
      expect(mockInvoke).not.toHaveBeenCalled()
    })

    it('returns immediately if llm is not provided', async () => {
      const memory = new MemoryManager()
      memory.store('Fact 1')
      memory.store('Fact 2')

      const result = await memory.consolidate(undefined)
      expect(result).toHaveLength(2)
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

    it('handles non-string message content from LLM', async () => {
      const memory = new MemoryManager()
      memory.store('Fact A')
      memory.store('Fact B')

      const mockLLM = {
        getDelegate: () => ({
          invoke: vi.fn().mockResolvedValue({
            content: ['Fact B']
          })
        })
      } as unknown as LLM

      const consolidated = await memory.consolidate(mockLLM)
      expect(consolidated).toHaveLength(1)
      expect(consolidated[0].fact).toBe('Fact B')
    })

    it('preserves existing memories if LLM does not return a JSON array', async () => {
      const memory = new MemoryManager()
      memory.store('Fact 1')
      memory.store('Fact 2')

      const mockLLM = {
        getDelegate: () => ({
          invoke: vi.fn().mockResolvedValue({
            content: 'I cannot consolidate these memories.'
          })
        })
      } as unknown as LLM

      const consolidated = await memory.consolidate(mockLLM)
      expect(consolidated).toHaveLength(2)
    })

    it('preserves existing memories if JSON parsing fails', async () => {
      const memory = new MemoryManager()
      memory.store('Fact 1')
      memory.store('Fact 2')

      const mockLLM = {
        getDelegate: () => ({
          invoke: vi.fn().mockResolvedValue({
            content: '[invalid json here]'
          })
        })
      } as unknown as LLM

      const consolidated = await memory.consolidate(mockLLM)
      expect(consolidated).toHaveLength(2)
    })

    it('consolidateInBackground does nothing if llm is undefined', () => {
      const memory = new MemoryManager()
      expect(() => memory.consolidateInBackground(undefined)).not.toThrow()
    })

    it('consolidateInBackground handles errors gracefully without throwing', async () => {
      const memory = new MemoryManager()
      memory.store('Fact 1')
      memory.store('Fact 2')

      const mockLLM = {
        getDelegate: () => ({
          invoke: vi.fn().mockRejectedValue(new Error('LLM network failure'))
        })
      } as unknown as LLM

      expect(() => memory.consolidateInBackground(mockLLM)).not.toThrow()
    })
  })

  describe('getAll', () => {
    it('returns all entries sorted chronologically', () => {
      const memory = new MemoryManager()
      memory.store('First fact')
      memory.store('Second fact')

      const all = memory.getAll()
      expect(all).toHaveLength(2)
      expect(all[0].timestamp).toBeLessThanOrEqual(all[1].timestamp)
    })
  })
})

