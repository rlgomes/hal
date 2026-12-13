import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach
} from 'vitest'
import { MemoryManager } from '../../src/brain/memory'
import { LLM } from '../../src/llm'
import { MockChatModel } from '../../src/llm/mock-llm'
import { setHalDir } from '../../src/config'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { isMockLLM } from '../util'

let tmpDir: string
const originalEnv = { ...process.env }

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-memory-test-'))
  setHalDir(tmpDir)
  process.env.HAL_MEMORY_FILE = path.join(tmpDir, 'memory.json')
})

afterEach(() => {
  process.env = originalEnv
  fs.rmSync(tmpDir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('init & migration', () => {
  it('creates memory directory if it does not exist', () => {
    const nestedDir = path.join(tmpDir, 'nested', 'deep')
    process.env.HAL_MEMORY_FILE = path.join(nestedDir, 'memory.json')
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

describe('consolidation', () => {
  it('returns immediately if memories count is 1 or less without calling LLM', async () => {
    const memory = new MemoryManager()
    memory.store('Only one fact')

    const llm = new LLM()
    const result = await memory.consolidate(llm)
    expect(result).toHaveLength(1)
    expect(result[0].fact).toBe('Only one fact')
  })

  it('returns immediately if llm is not provided', async () => {
    const memory = new MemoryManager()
    memory.store('Fact 1')
    memory.store('Fact 2')

    const result = await memory.consolidate(undefined)
    expect(result).toHaveLength(2)
  })

  it('consolidates conflicting memories using the real LLM', async () => {
    const memory = new MemoryManager()
    const llm = new LLM()

    if (isMockLLM()) {
      const mock = llm.getDelegate() as MockChatModel
      mock.addResponse('Alice', JSON.stringify(['My name is Bob', 'I live in Seattle']))
    }

    memory.store('My name is Alice')
    memory.store('My name is Bob')
    memory.store('I live in Seattle')

    const consolidated = await memory.consolidate(llm)
    const facts = consolidated.map(e => e.fact)

    expect(facts.some(f => f.toLowerCase().includes('bob'))).toBe(true)
    expect(facts.some(f => f.toLowerCase().includes('alice'))).toBe(false)
  })

  it('consolidates updated preferences and distinct facts using the real LLM', async () => {
    const memory = new MemoryManager()
    const llm = new LLM()

    if (isMockLLM()) {
      const mock = llm.getDelegate() as MockChatModel
      mock.addResponse('light mode', JSON.stringify(['User prefers dark mode', 'User default shell is zsh']))
    }

    memory.store('User prefers light mode')
    memory.store('User prefers dark mode')
    memory.store('User default shell is zsh')

    const consolidated = await memory.consolidate(llm)
    const facts = consolidated.map(e => e.fact)

    expect(facts.some(f => f.toLowerCase().includes('dark mode'))).toBe(true)
    expect(facts.some(f => f.toLowerCase().includes('light mode'))).toBe(false)
    expect(facts.some(f => f.toLowerCase().includes('zsh'))).toBe(true)
  })

  it('consolidateInBackground executes consolidation with real LLM', async () => {
    const memory = new MemoryManager()
    const llm = new LLM()

    if (isMockLLM()) {
      const mock = llm.getDelegate() as MockChatModel
      mock.addResponse('frontend', JSON.stringify(['User switched to backend']))
    }

    memory.store('User works in frontend')
    memory.store('User switched to backend')

    memory.consolidateInBackground(llm)

    // Wait a short moment for async background execution to complete
    await new Promise((resolve) => setTimeout(resolve, isMockLLM() ? 50 : 3000))

    const facts = memory.getAll().map((e) => e.fact)
    expect(facts.some((f) => f.toLowerCase().includes('backend'))).toBe(true)
  })

  it('deduplicates when older duplicate entry comes after newer duplicate entry', () => {
    const memoryFile = path.join(tmpDir, 'memory.json')
    const duplicateData = JSON.stringify({
      memories: {
        row1: { fact: 'User lives in Paris', timestamp: 300 },
        row2: { fact: 'user lives in paris.', timestamp: 100 }
      }
    })
    fs.writeFileSync(memoryFile, duplicateData)

    const memory = new MemoryManager()
    const removedCount = memory.deduplicate()
    expect(removedCount).toBe(1)
    const remaining = memory.getAll()
    expect(remaining).toHaveLength(1)
    expect(remaining[0].timestamp).toBe(300)
  })

  it('consolidate returns current memories if LLM returns non-JSON text', async () => {
    const memory = new MemoryManager()
    memory.store('User is an engineer')
    memory.store('User is a designer')

    const mockLLM = {
      getDelegate: () => ({
        invoke: vi.fn().mockResolvedValue({
          content: 'I cannot parse these memories.'
        })
      })
    } as unknown as LLM

    const result = await memory.consolidate(mockLLM)
    expect(result).toHaveLength(2)
  })

  it('consolidateInBackground logs error in DEBUG mode when consolidation fails', async () => {
    process.env.DEBUG = 'true'
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const memory = new MemoryManager()
    memory.store('fact 1')
    memory.store('fact 2')

    const mockLLM = {
      getDelegate: () => ({
        invoke: vi.fn().mockRejectedValue(new Error('Consolidation network error'))
      })
    } as unknown as LLM

    memory.consolidateInBackground(mockLLM)
    await new Promise(resolve => setTimeout(resolve, 100))

    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('[MemoryManager]'),
      expect.any(Error)
    )
    delete process.env.DEBUG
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

