import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { LLM } from '../src/llm'

describe('LLM context size handling', () => {
  const originalEnv = process.env

  beforeEach(() => {
    process.env = { ...originalEnv }
    delete process.env.LLM_CTX_KB
  })

  afterEach(() => {
    process.env = originalEnv
  })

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
