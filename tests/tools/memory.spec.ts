import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach
} from 'vitest'
import { getMemoryTools } from '../../src/tools/memory'
import { MemoryManager } from '../../src/brain/memory'
import { ShellHistory } from '../../src/shell/history'

let mockMemoryManager: Partial<MemoryManager>
let mockShellHistory: Partial<ShellHistory>
let origDebug: string | undefined

beforeEach(() => {
  origDebug = process.env.DEBUG
  mockMemoryManager = {
    store: vi.fn().mockReturnValue('Fact stored successfully'),
    search: vi.fn().mockReturnValue([
      { id: '1', fact: 'User lives in Lisbon', timestamp: '2026-09-24T00:00:00Z', confidence: 0.95 }
    ])
  }
  mockShellHistory = {
    searchHistory: vi.fn().mockReturnValue([
      { id: 1, command: 'git status', output: 'clean', timestamp: '2026-09-24T12:00:00Z' }
    ]),
    clearHistory: vi.fn().mockReturnValue({
      deletedFolders: ['2026-10-01'],
      deletedEntriesCount: 5
    })
  }
})

afterEach(() => {
  if (origDebug !== undefined) {
    process.env.DEBUG = origDebug
  } else {
    delete process.env.DEBUG
  }
})

describe('store_memory', () => {
  it('stores string facts and logs in debug mode', async () => {
    process.env.DEBUG = '1'
    const tools = getMemoryTools({
      memoryManager: mockMemoryManager as MemoryManager,
      shellHistory: mockShellHistory as ShellHistory
    })
    const storeTool = tools.find(t => t.name === 'store_memory')!

    const result = await storeTool.invoke({ fact: 'User prefers dark mode' })
    expect(result).toBe('Fact stored successfully')
    expect(mockMemoryManager.store).toHaveBeenCalledWith('User prefers dark mode')
  })

  it('handles object fact with string property', async () => {
    const tools = getMemoryTools({
      memoryManager: mockMemoryManager as MemoryManager,
      shellHistory: mockShellHistory as ShellHistory
    })
    const storeTool = tools.find(t => t.name === 'store_memory')!

    const result = await storeTool.invoke({ fact: { fact: 'User is an engineer' } })
    expect(result).toBe('Fact stored successfully')
    expect(mockMemoryManager.store).toHaveBeenCalledWith('User is an engineer')
  })

  it('handles object fact with non-string fact property and raw non-string values', async () => {
    const tools = getMemoryTools({
      memoryManager: mockMemoryManager as MemoryManager,
      shellHistory: mockShellHistory as ShellHistory
    })
    const storeTool = tools.find(t => t.name === 'store_memory')!

    await storeTool.invoke({ fact: { fact: 12345 } })
    expect(mockMemoryManager.store).toHaveBeenCalledWith('12345')

    await storeTool.invoke({ fact: 999 })
    expect(mockMemoryManager.store).toHaveBeenCalledWith('999')
  })

  it('returns error message when memoryManager is not available (with and without debug)', async () => {
    delete process.env.DEBUG
    const toolsNoDebug = getMemoryTools({
      memoryManager: null as unknown as MemoryManager,
      shellHistory: mockShellHistory as ShellHistory
    })
    const storeToolNoDebug = toolsNoDebug.find(t => t.name === 'store_memory')!
    expect(await storeToolNoDebug.invoke({ fact: 'Some fact' })).toBe('Memory manager not available.')

    process.env.DEBUG = '1'
    const toolsWithDebug = getMemoryTools({
      memoryManager: null as unknown as MemoryManager,
      shellHistory: mockShellHistory as ShellHistory
    })
    const storeToolWithDebug = toolsWithDebug.find(t => t.name === 'store_memory')!
    expect(await storeToolWithDebug.invoke({ fact: 'Some fact' })).toBe('Memory manager not available.')
  })

  it('catches and formats errors thrown by store', async () => {
    mockMemoryManager.store = vi.fn().mockImplementation(() => {
      throw new Error('Disk full')
    })
    const tools = getMemoryTools({
      memoryManager: mockMemoryManager as MemoryManager,
      shellHistory: mockShellHistory as ShellHistory
    })
    const storeTool = tools.find(t => t.name === 'store_memory')!

    const result = await storeTool.invoke({ fact: 'Some fact' })
    expect(result).toBe('Error storing memory: Error: Disk full')
  })
})

describe('search_memory', () => {
  it('searches memory with string query and returns joined facts', async () => {
    process.env.DEBUG = '1'
    const tools = getMemoryTools({
      memoryManager: mockMemoryManager as MemoryManager,
      shellHistory: mockShellHistory as ShellHistory
    })
    const searchTool = tools.find(t => t.name === 'search_memory')!

    const result = await searchTool.invoke({ query: 'Where does user live?' })
    expect(result).toBe('User lives in Lisbon')
    expect(mockMemoryManager.search).toHaveBeenCalledWith('Where does user live?')
  })

  it('handles object query parameter with string and non-string query field', async () => {
    const tools = getMemoryTools({
      memoryManager: mockMemoryManager as MemoryManager,
      shellHistory: mockShellHistory as ShellHistory
    })
    const searchTool = tools.find(t => t.name === 'search_memory')!

    await searchTool.invoke({ query: { query: 'Lisbon' } })
    expect(mockMemoryManager.search).toHaveBeenCalledWith('Lisbon')

    await searchTool.invoke({ query: { query: { nested: true } } })
    expect(mockMemoryManager.search).toHaveBeenCalledWith('{"nested":true}')

    await searchTool.invoke({ query: 42 })
    expect(mockMemoryManager.search).toHaveBeenCalledWith('42')
  })

  it('returns empty string when no memory results are found', async () => {
    mockMemoryManager.search = vi.fn().mockReturnValue([])
    const tools = getMemoryTools({
      memoryManager: mockMemoryManager as MemoryManager,
      shellHistory: mockShellHistory as ShellHistory
    })
    const searchTool = tools.find(t => t.name === 'search_memory')!

    const result = await searchTool.invoke({ query: 'unknown' })
    expect(result).toBe('')
  })

  it('returns error message when memoryManager is not available', async () => {
    const tools = getMemoryTools({
      memoryManager: null as unknown as MemoryManager,
      shellHistory: mockShellHistory as ShellHistory
    })
    const searchTool = tools.find(t => t.name === 'search_memory')!

    const result = await searchTool.invoke({ query: 'some query' })
    expect(result).toBe('Memory manager not available.')
  })
})

describe('search_command_history', () => {
  it('returns JSON stringified matches when command history matches are found', async () => {
    const tools = getMemoryTools({
      memoryManager: mockMemoryManager as MemoryManager,
      shellHistory: mockShellHistory as ShellHistory
    })
    const searchHistoryTool = tools.find(t => t.name === 'search_command_history')!

    const result = await searchHistoryTool.invoke({ query: 'git', limit: 5, date: '2026-09-24' })
    expect(mockShellHistory.searchHistory).toHaveBeenCalledWith('git', 5, '2026-09-24')
    expect(JSON.parse(result)).toEqual([
      { id: 1, command: 'git status', output: 'clean', timestamp: '2026-09-24T12:00:00Z' }
    ])
  })

  it('returns fallback message when no command history is found', async () => {
    mockShellHistory.searchHistory = vi.fn().mockReturnValue([])
    const tools = getMemoryTools({
      memoryManager: mockMemoryManager as MemoryManager,
      shellHistory: mockShellHistory as ShellHistory
    })
    const searchHistoryTool = tools.find(t => t.name === 'search_command_history')!

    const result = await searchHistoryTool.invoke({ query: 'nonexistent' })
    expect(result).toBe('No command history found matching query.')
  })
})

describe('clear_command_history', () => {
  it('clears all history when all is true or no arguments provided', async () => {
    const tools = getMemoryTools({
      memoryManager: mockMemoryManager as MemoryManager,
      shellHistory: mockShellHistory as ShellHistory
    })
    const clearHistoryTool = tools.find(t => t.name === 'clear_command_history')!

    const result = await clearHistoryTool.invoke({ all: true })
    expect(mockShellHistory.clearHistory).toHaveBeenCalledWith({
      all: true,
      olderThanDays: undefined,
      beforeDate: undefined
    })
    expect(result).toContain('Successfully cleared command history for 1 day (5 entries removed): 2026-10-01')

    await clearHistoryTool.invoke({})
    expect(mockShellHistory.clearHistory).toHaveBeenCalledWith({
      all: true,
      olderThanDays: undefined,
      beforeDate: undefined
    })
  })

  it('clears history older than a week (7 days) with numeric or string days', async () => {
    mockShellHistory.clearHistory = vi.fn().mockReturnValue({
      deletedFolders: ['2026-10-01', '2026-10-02'],
      deletedEntriesCount: 12
    })
    const tools = getMemoryTools({
      memoryManager: mockMemoryManager as MemoryManager,
      shellHistory: mockShellHistory as ShellHistory
    })
    const clearHistoryTool = tools.find(t => t.name === 'clear_command_history')!

    const result = await clearHistoryTool.invoke({ olderThanDays: 7 })
    expect(mockShellHistory.clearHistory).toHaveBeenCalledWith({
      all: false,
      olderThanDays: 7,
      beforeDate: undefined
    })
    expect(result).toBe('Successfully cleared command history for 2 days (12 entries removed): 2026-10-01, 2026-10-02')

    await clearHistoryTool.invoke({ olderThanDays: '7' as unknown as number })
    expect(mockShellHistory.clearHistory).toHaveBeenCalledWith({
      all: false,
      olderThanDays: 7,
      beforeDate: undefined
    })
  })

  it('clears history before a specific date', async () => {
    mockShellHistory.clearHistory = vi.fn().mockReturnValue({
      deletedFolders: ['2026-10-01'],
      deletedEntriesCount: 1
    })
    const tools = getMemoryTools({
      memoryManager: mockMemoryManager as MemoryManager,
      shellHistory: mockShellHistory as ShellHistory
    })
    const clearHistoryTool = tools.find(t => t.name === 'clear_command_history')!

    const result = await clearHistoryTool.invoke({ beforeDate: '2026-10-05' })
    expect(mockShellHistory.clearHistory).toHaveBeenCalledWith({
      all: false,
      olderThanDays: undefined,
      beforeDate: '2026-10-05'
    })
    expect(result).toBe('Successfully cleared command history for 1 day (1 entry removed): 2026-10-01')
  })

  it('returns fallback message when no command history files matched', async () => {
    mockShellHistory.clearHistory = vi.fn().mockReturnValue({
      deletedFolders: [],
      deletedEntriesCount: 0
    })
    const tools = getMemoryTools({
      memoryManager: mockMemoryManager as MemoryManager,
      shellHistory: mockShellHistory as ShellHistory
    })
    const clearHistoryTool = tools.find(t => t.name === 'clear_command_history')!

    const result = await clearHistoryTool.invoke({ olderThanDays: 30 })
    expect(result).toBe('No command history files found matching the criteria to delete.')
  })
})

