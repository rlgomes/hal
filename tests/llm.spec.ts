import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { HumanMessage } from '@langchain/core/messages'
import { LLM } from '../src/llm'
import { MockChatModel } from '../src/mock-llm'
import { ChatOllama } from '@langchain/ollama'
import { ChatGoogleGenerativeAI } from '@langchain/google-genai'
import * as fs from 'fs'

vi.mock('fs')

describe('LLM instantiation', () => {
  const originalEnv = { ...process.env }

  beforeEach(() => {
    delete process.env.MODEL_NAME
    delete process.env.MODEL
    delete process.env.LLM_MODEL
    delete process.env.LLM_CTX_KB
    process.env.MOCK_LLM = 'false'
    vi.clearAllMocks()
  })

  afterEach(() => {
    process.env = originalEnv
  })

  it('instantiates default Ollama LLM delegate', () => {
    const llm = new LLM()
    expect(llm.getDelegate()).toBeInstanceOf(ChatOllama)
    expect(llm.getSystemPrompt()).toBeUndefined()
  })

  it('instantiates Gemini LLM when model starts with gemini/', () => {
    const llm = new LLM({ model: 'gemini/gemini-2.5-flash' })
    expect(llm.getDelegate()).toBeInstanceOf(ChatGoogleGenerativeAI)
  })

  it('instantiates Ollama LLM when model starts with ollama/', () => {
    const llm = new LLM({ model: 'ollama/llama3.2' })
    expect(llm.getDelegate()).toBeInstanceOf(ChatOllama)
  })

  it('instantiates MockChatModel when MOCK_LLM is true or model starts with mock/', () => {
    const mockPrefixed = new LLM({ model: 'mock/test' })
    expect(mockPrefixed.getDelegate()).toBeInstanceOf(MockChatModel)

    process.env.MOCK_LLM = 'true'
    const llm = new LLM()
    expect(llm.getDelegate()).toBeInstanceOf(MockChatModel)

    const llmWithModel = new LLM({ model: 'custom-model' })
    expect(llmWithModel.getDelegate()).toBeInstanceOf(MockChatModel)
  })

  it('extracts system prompt from Modelfile when agentName is provided', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true)
    vi.mocked(fs.readFileSync).mockReturnValue('SYSTEM """You are a helpful assistant."""')

    const llm = new LLM({ agentName: 'core' })
    expect(llm.getSystemPrompt()).toBe('You are a helpful assistant.')
  })

  it('appends systemPromptSuffix to existing system prompt', () => {
    vi.mocked(fs.existsSync).mockReturnValue(true)
    vi.mocked(fs.readFileSync).mockReturnValue('SYSTEM """Base system prompt."""')

    const llm = new LLM({ agentName: 'testAgent', systemPromptSuffix: 'Additional instructions.' })
    expect(llm.getSystemPrompt()).toBe('Base system prompt.\n\nAdditional instructions.')
  })

  it('uses systemPromptSuffix when Modelfile does not have a system prompt', () => {
    vi.mocked(fs.existsSync).mockReturnValue(false)

    const llm = new LLM({ systemPromptSuffix: 'Only suffix.' })
    expect(llm.getSystemPrompt()).toBe('Only suffix.')
  })
})

describe('LLM context size', () => {
  const originalEnv = { ...process.env }

  beforeEach(() => {
    delete process.env.MODEL_NAME
    delete process.env.MODEL
    delete process.env.LLM_MODEL
    delete process.env.LLM_CTX_KB
    process.env.MOCK_LLM = 'false'
    vi.clearAllMocks()
  })

  afterEach(() => {
    process.env = originalEnv
  })

  it('uses default context size when not specified', () => {
    const llm = new LLM()
    expect(llm.getNumCtx()).toBe(1024 * 8)
  })

  it('reads context size from LLM_CTX_KB environment variable', () => {
    process.env.LLM_CTX_KB = '10'
    const llm = new LLM()
    expect(llm.getNumCtx()).toBe(4 * 1024)
  })

  it('overrides context size using options.numCtx', () => {
    const llm = new LLM({ numCtx: 1024 * 16 })
    expect(llm.getNumCtx()).toBe(1024 * 16)
  })
})

describe('LLM preload', () => {
  let originalFetch: typeof global.fetch
  const originalEnv = { ...process.env }

  beforeEach(() => {
    delete process.env.MODEL_NAME
    delete process.env.MODEL
    delete process.env.LLM_MODEL
    delete process.env.LLM_CTX_KB
    process.env.MOCK_LLM = 'false'
    originalFetch = global.fetch
    global.fetch = vi.fn()
    vi.clearAllMocks()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  })

  afterEach(() => {
    process.env = originalEnv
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
                return { done: false, value: new TextEncoder().encode('{"status":"verifying sha256"}\n{"status":"pulling","total":100,"completed":50}\n') }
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
    process.env.DEBUG = 'true'
    vi.mocked(fs.existsSync).mockReturnValue(true)
    vi.mocked(fs.readFileSync).mockReturnValue(
      'FROM qwen2.5:1.5b\nPARAMETER num_ctx 4096\nPARAMETER temperature 0.7\nPARAMETER flag true\nPARAMETER disabled false\nPARAMETER stop Observation:'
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
      body: expect.stringContaining('"parameters":{"num_ctx":4096,"temperature":0.7,"flag":true,"disabled":false,"stop":"Observation:"}')
    }))
    delete process.env.DEBUG
  })

  it('pulls base model if base model is not found locally when building agent', async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true)
    vi.mocked(fs.readFileSync).mockReturnValue('FROM base-model:latest')

    const mockFetch = vi.fn().mockResolvedValue({ ok: true })
    global.fetch = mockFetch

    // Mock tags response missing base model
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ models: [] })
    })

    const llm = new LLM({ agentName: 'customAgent' })
    await llm.preload()

    expect(mockFetch).toHaveBeenNthCalledWith(2, 'http://127.0.0.1:11434/api/pull', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ name: 'base-model:latest', stream: false })
    }))
  })

  it('bypasses preload when provider is mock', async () => {
    process.env.MOCK_LLM = 'true'
    const mockFetch = vi.fn()
    global.fetch = mockFetch
    const llm = new LLM()
    await llm.preload()
    expect(mockFetch).not.toHaveBeenCalled()
  })
})

describe('LLM errors', () => {
  let originalFetch: typeof global.fetch
  const originalEnv = { ...process.env }

  beforeEach(() => {
    delete process.env.MODEL_NAME
    delete process.env.MODEL
    delete process.env.LLM_MODEL
    delete process.env.LLM_CTX_KB
    process.env.MOCK_LLM = 'false'
    originalFetch = global.fetch
    global.fetch = vi.fn()
    vi.clearAllMocks()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  })

  afterEach(() => {
    process.env = originalEnv
    global.fetch = originalFetch
    vi.restoreAllMocks()
  })

  it('throws an error when building agent model fails with non-ok response', async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true)
    vi.mocked(fs.readFileSync).mockReturnValue('FROM qwen2.5:1.5b')

    const mockFetch = vi.fn()
    global.fetch = mockFetch

    // Mock tags response
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ models: [{ name: 'qwen2.5:1.5b' }] })
    })

    // Mock create response failure
    mockFetch.mockResolvedValueOnce({
      ok: false,
      text: async () => 'failed to create model: disk full'
    })

    const llm = new LLM({ agentName: 'errorAgent' })
    await expect(llm.preload()).rejects.toThrow('Failed to build agent model hal-errorAgent')
  })

  it('handles missing Modelfile when building agent model', async () => {
    vi.mocked(fs.existsSync).mockReturnValue(false)

    const mockFetch = vi.fn()
    global.fetch = mockFetch

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ models: [] })
    })

    const llm = new LLM({ agentName: 'nonExistentAgent' })
    // Does not throw, logs error and skips building
    await llm.preload()

    // Does not call api/create
    expect(mockFetch).not.toHaveBeenCalledWith('http://127.0.0.1:11434/api/create', expect.anything())
  })

  it('handles failed base model pull during agent build', async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true)
    vi.mocked(fs.readFileSync).mockReturnValue('FROM base-model:latest')

    const mockFetch = vi.fn()
    global.fetch = mockFetch

    // Mock tags response missing base model
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ models: [] })
    })

    // Mock pull response failure
    mockFetch.mockResolvedValueOnce({
      ok: false
    })

    // Mock create response success
    mockFetch.mockResolvedValueOnce({
      ok: true
    })

    const llm = new LLM({ agentName: 'pullFailAgent' })
    await llm.preload()

    expect(mockFetch).toHaveBeenNthCalledWith(2, 'http://127.0.0.1:11434/api/pull', expect.anything())
    expect(mockFetch).toHaveBeenNthCalledWith(3, 'http://127.0.0.1:11434/api/create', expect.anything())
  })

  it('handles failed direct model download during preload', async () => {
    const mockFetch = vi.fn()
    global.fetch = mockFetch

    // Mock tags response
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ models: [] })
    })

    // Mock pull response failure
    mockFetch.mockResolvedValueOnce({
      ok: false
    })

    const llm = new LLM({ model: 'fail-model' })
    await llm.preload()

    expect(mockFetch).toHaveBeenCalledTimes(3)
    expect(mockFetch).toHaveBeenNthCalledWith(2, 'http://127.0.0.1:11434/api/pull', expect.anything())
  })
})

describe('MockChatModel', () => {
  it('identifies llm type as mock and generates ChatResult', async () => {
    const model = new MockChatModel()
    expect(model._llmType()).toBe('mock')

    const bound = model.bindTools([])
    expect(bound.tools).toEqual([])

    const result = await model._generate([new HumanMessage('Say hello')])
    expect(result.generations[0].text).toBe('What task would you like to create? Please define the details.')
  })

  it('handles exit input and memory consolidation keywords in invoke', async () => {
    const model = new MockChatModel()

    const exitMsg = await model.invoke([new HumanMessage('cancel')])
    expect(exitMsg.content).toContain('Routine creation cancelled')

    const aliceMsg = await model.invoke([new HumanMessage('Alice and Bob live here')])
    expect(aliceMsg.content).toContain('Bob')

    const modeMsg = await model.invoke([new HumanMessage('light mode or dark mode')])
    expect(modeMsg.content).toContain('dark mode')

    const brewMsg = await model.invoke([new HumanMessage('echo hello every 5 minutes no brew upgrade')])
    expect(brewMsg.content).toContain('Here are the details')

    const confirmMsg = await model.invoke([
      new HumanMessage('create a task to run echo test every 5 minutes'),
      new HumanMessage('yes')
    ])
    expect(confirmMsg.content).toContain('Saving routine')
  })

  it('streams responses for commands, memories, and skills', async () => {
    const model = new MockChatModel()

    async function collectStream(text: string) {
      const chunks = []
      for await (const chunk of model.stream([new HumanMessage(text)])) {
        chunks.push(chunk)
      }
      return chunks
    }

    const hello = await collectStream('Say hello')
    expect(hello[0].content).toBe('Hello')

    const color = await collectStream('What is my favorite color?')
    expect(color[0].content).toContain('crimson')

    const echo = await collectStream('run echo 1')
    expect(echo[0].content).toContain('echo 1')

    const create = await collectStream('create a task')
    expect(create[0].content).toContain('I can help you create that routine')

    const install = await collectStream('install the skill my-skill')
    expect(install[0].tool_call_chunks?.[0].name).toBe('install_skill')

    const list = await collectStream('list installed skills')
    expect(list[0].tool_call_chunks?.[0].name).toBe('list_skills')

    const listFiles = await collectStream('list the files in /tmp')
    expect(listFiles[0].content).toContain('ls -la /tmp')

    const searchSkills = await collectStream('find a weather skill')
    expect(searchSkills[0].tool_call_chunks?.[0].name).toBe('search_skills')

    const remember = await collectStream('remember my name is foobar')
    expect(remember[0].tool_call_chunks?.[0].name).toBe('store_memory')

    const nameWithMemory = await collectStream('what is my name?\n\nRelevant Context from Memory:\n- my name is foobar')
    expect(nameWithMemory[0].content).toContain('foobar')

    const nameWithoutMemory = await collectStream('what is my name?')
    expect(nameWithoutMemory[0].content).toContain('Your name is foobar.')

    const fallback = await collectStream('something unknown')
    expect(fallback[0].content).toContain('Mock response for')
  })
})
