import { describe, it, expect, vi, beforeEach } from 'vitest'
import { MemoryManager } from '../src/memory'
import * as fs from 'fs'

vi.mock('fs')

describe('MemoryManager', () => {
  beforeEach(() => {
    (fs.existsSync as any).mockReturnValue(false);
    (fs.readFileSync as any).mockReturnValue('');
    (fs.writeFileSync as any).mockClear()
  })

  it('stores a fact and saves to file', () => {
    const memory = new MemoryManager()
    memory.store('My favorite color is blue')

    expect(fs.writeFileSync).toHaveBeenCalled()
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
