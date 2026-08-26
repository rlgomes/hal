import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { LLM } from '../src/llm'
import * as fs from 'fs'

vi.mock('fs')

describe('LLM context size handling', () => {
  it('uses default context size when not specified', () => {
    const llm = new LLM()
    expect(llm.getNumCtx()).toBe(1024 * 8)
  })

  it('overrides context size using options.numCtx', () => {
    const llm = new LLM({ numCtx: 1024 * 16 })
    expect(llm.getNumCtx()).toBe(1024 * 16)
  })

  it('converts LLM_CTX_KB environment variable from KB to tokens', () => {
    process.env.LLM_CTX_KB = '16'
    const llm = new LLM()
    expect(llm.getNumCtx()).toBe(16 * 1024)
  })

  it('prioritizes options.numCtx over LLM_CTX_KB', () => {
    process.env.LLM_CTX_KB = '16'
    const llm = new LLM({ numCtx: 32 * 1024 })
    expect(llm.getNumCtx()).toBe(32 * 1024)
  })

  it('falls back to default if LLM_CTX_KB is invalid', () => {
    process.env.LLM_CTX_KB = 'invalid'
    const llm = new LLM()
    expect(llm.getNumCtx()).toBe(1024 * 8)
  })
})

describe('LLM preload', () => {
  let originalFetch: typeof global.fetch

  beforeEach(() => {
    originalFetch = global.fetch
    global.fetch = vi.fn()
  })

  afterEach(() => {
    global.fetch = originalFetch
    vi.restoreAllMocks()
  })

  it('preloads model by downloading if not found locally', async () => {
    const mockFetch = vi.fn().mockResolvedValue({ ok: true })
    global.fetch = mockFetch

    // Mock the tags response to simulate model not being present locally
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ models: [] })
    })

    // Mock the pull response
    mockFetch.mockResolvedValueOnce({
      ok: true,
      body: {
        getReader: () => {
          let count = 0
          return {
            read: async () => {
              if (count === 0) {
                count++
                return { done: false, value: new TextEncoder().encode('{"status":"pulling","total":100,"completed":50}\n') }
              }
              return { done: true }
            }
          }
        }
      }
    })

    const llm = new LLM({ model: 'non-existent-model' })
    await llm.preload()

    expect(mockFetch).toHaveBeenCalledTimes(3)
    expect(mockFetch).toHaveBeenNthCalledWith(1, 'http://127.0.0.1:11434/api/tags')
    expect(mockFetch).toHaveBeenNthCalledWith(2, 'http://127.0.0.1:11434/api/pull', expect.any(Object))
    expect(mockFetch).toHaveBeenNthCalledWith(3, 'http://127.0.0.1:11434/api/generate', expect.any(Object))
  })

  it('builds an agent model from a Modelfile if agentName is provided', async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true)
    vi.mocked(fs.readFileSync).mockReturnValue(
      'FROM qwen2.5:1.5b\nPARAMETER num_ctx 4096\nPARAMETER temperature 0.7'
    )

    const mockFetch = vi.fn().mockResolvedValue({ ok: true })
    global.fetch = mockFetch

    // Mock the tags response so base model is found
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ models: [{ name: 'qwen2.5:1.5b' }] })
    })

    const llm = new LLM({ agentName: 'testAgent' })
    await llm.preload()

    expect(mockFetch).toHaveBeenCalledTimes(3)
    expect(mockFetch).toHaveBeenNthCalledWith(2, 'http://127.0.0.1:11434/api/create', expect.objectContaining({
      method: 'POST',
      body: expect.stringContaining('"parameters":{"num_ctx":4096,"temperature":0.7}')
    }))
  })
})
