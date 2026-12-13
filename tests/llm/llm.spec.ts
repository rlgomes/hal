import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach
} from 'vitest'
import { HumanMessage } from '@langchain/core/messages'
import { LLM, DEFAULT_OLLAMA_BASE_URL, resolveOllamaBaseUrl } from '../../src/llm'
import { MockChatModel } from '../../src/llm/mock-llm'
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
    delete process.env.OLLAMA_HOST
    delete process.env.OLLAMA_BASE_URL
    process.env.MOCK_LLM = 'false'
    vi.clearAllMocks()
  })

  afterEach(() => {
    process.env = { ...originalEnv }
  })

  it('instantiates default Ollama LLM delegate', () => {
    const llm = new LLM()
    expect(llm.getDelegate()).toBeInstanceOf(ChatOllama)
    expect(llm.getSystemPrompt()).toBeUndefined()
  })

  it('instantiates Gemini LLM when model starts with gemini/', () => {
    process.env.GOOGLE_API_KEY = 'test-google-api-key'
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
    expect(fs.existsSync).toHaveBeenCalledWith(expect.stringMatching(/src\/llm\/Modelfile$/))
    expect(llm.getSystemPrompt()).toBe('You are a helpful assistant.')
    expect((llm as unknown as { modelName: string }).modelName).toMatch(/^hal:[a-f0-9]{8}$/)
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
    delete process.env.OLLAMA_HOST
    delete process.env.OLLAMA_BASE_URL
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
    delete process.env.OLLAMA_HOST
    delete process.env.OLLAMA_BASE_URL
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
    expect(mockFetch).toHaveBeenNthCalledWith(3, 'http://127.0.0.1:11434/api/chat', expect.objectContaining({
      method: 'POST',
      body: expect.stringContaining('"num_predict":1')
    }))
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

  it('deduplicates concurrent/repeated preload calls and retries after a transient failure', async () => {
    const mockFetch = vi.fn()
      .mockRejectedValueOnce(new Error('ollama starting'))
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: 'qwen2.5:latest' }] })
      })
      .mockResolvedValueOnce({ ok: true })
    global.fetch = mockFetch

    const llm = new LLM({ model: 'ollama/qwen2.5' })

    // First call fails and clears cached promise so a retry works
    await expect(llm.preload()).rejects.toThrow('ollama starting')

    // Concurrent and repeated calls share a single preload execution
    await Promise.all([llm.preload(), llm.preload()])
    await llm.preload()

    expect(mockFetch).toHaveBeenCalledTimes(3)
    expect(mockFetch).toHaveBeenNthCalledWith(2, 'http://127.0.0.1:11434/api/tags')
    expect(mockFetch).toHaveBeenNthCalledWith(3, 'http://127.0.0.1:11434/api/chat', expect.any(Object))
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
    delete process.env.OLLAMA_HOST
    delete process.env.OLLAMA_BASE_URL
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

    model.addResponse('Say hello', 'Hello from mock')
    const bound = model.bindTools([])
    expect(bound.tools).toEqual([])

    const result = await bound._generate([new HumanMessage('Say hello')])
    expect(result.generations[0].text).toBe('Hello from mock')
  })

  it('handles matching rules, tool calls, and fallbacks in invoke', async () => {
    const model = new MockChatModel()

    model.addResponse('cancel', {
      content: 'Routine creation cancelled.',
      tool_calls: [{ name: 'cancel_routine', args: {} }]
    })
    model.addResponse(/alice/i, 'Bob in Seattle')
    model.addResponse(
      (text) => text.includes('custom-func'),
      () => 'dynamic response'
    )

    const exitMsg = await model.invoke([new HumanMessage('cancel')])
    expect(exitMsg.content).toContain('Routine creation cancelled')
    expect(exitMsg.tool_calls?.[0].name).toBe('cancel_routine')

    const aliceMsg = await model.invoke([new HumanMessage('Alice and Bob live here')])
    expect(aliceMsg.content).toBe('Bob in Seattle')

    const funcMsg = await model.invoke([new HumanMessage('this has custom-func')])
    expect(funcMsg.content).toBe('dynamic response')

    const fallbackMsg = await model.invoke([new HumanMessage('unknown query')])
    expect(fallbackMsg.content).toContain('Mock response for unknown query')
  })

  it('supports static rules, env rules, and clearing rules', async () => {
    MockChatModel.resetRules()
    MockChatModel.addResponse('global-query', 'global answer', { once: true })

    const model = new MockChatModel()
    const res1 = await model.invoke([new HumanMessage('test global-query')])
    expect(res1.content).toBe('global answer')

    const res2 = await model.invoke([new HumanMessage('test global-query')])
    expect(res2.content).toContain('Mock response')

    model.addResponse('local-once', 'local single', { once: true })
    expect((await model.invoke([new HumanMessage('local-once')])).content).toBe('local single')
    expect((await model.invoke([new HumanMessage('local-once')])).content).toContain('Mock response')

    model.addResponse('local-query', 'local answer')
    expect((await model.invoke([new HumanMessage('local-query')])).content).toBe('local answer')
    model.clearResponses()
    expect((await model.invoke([new HumanMessage('local-query')])).content).toContain('Mock response')

    // Test HAL_MOCK_RULES env loading
    process.env.HAL_MOCK_RULES = JSON.stringify([
      { match: 'env-key', response: 'env-val' },
      { invalid: true }
    ])
    const envModel = new MockChatModel()
    expect((await envModel.invoke([new HumanMessage('env-key')])).content).toBe('env-val')

    process.env.HAL_MOCK_RULES = 'not-valid-json'
    const fallbackEnvModel = new MockChatModel()
    expect((await fallbackEnvModel.invoke([new HumanMessage('anything')])).content).toContain('Mock response')
    delete process.env.HAL_MOCK_RULES

    MockChatModel.resetRules()
  })

  it('streams responses for commands, memories, and skills based on configured rules', async () => {
    const model = new MockChatModel()
    model.addResponse('Say hello', 'Hello')
    model.addResponse('What is my favorite color?', 'Your favorite color is crimson.')
    model.addResponse('run echo 1', '```bash\necho 1\n```')
    model.addResponse('install the skill', {
      tool_calls: [{ name: 'install_skill', args: { skill: 'my-skill' } }]
    })
    model.addResponse('remember my name', {
      tool_calls: [{ name: 'store_memory', args: { fact: 'my name is foobar' } }]
    })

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

    const install = await collectStream('install the skill my-skill')
    expect(install[0].tool_call_chunks?.[0].name).toBe('install_skill')

    const remember = await collectStream('remember my name is foobar')
    expect(remember[0].tool_call_chunks?.[0].name).toBe('store_memory')

    const fallback = await collectStream('something unknown')
    expect(fallback[0].content).toContain('Mock response for something unknown')
  })
})

describe('Ollama host configuration', () => {
  let originalFetch: typeof global.fetch
  const originalEnv = { ...process.env }

  beforeEach(() => {
    delete process.env.MODEL_NAME
    delete process.env.MODEL
    delete process.env.LLM_MODEL
    delete process.env.LLM_CTX_KB
    delete process.env.OLLAMA_HOST
    delete process.env.OLLAMA_BASE_URL
    process.env.MOCK_LLM = 'false'
    originalFetch = global.fetch
    global.fetch = vi.fn()
    vi.clearAllMocks()
  })

  afterEach(() => {
    process.env = { ...originalEnv }
    global.fetch = originalFetch
    vi.restoreAllMocks()
  })

  it('defaults to local Ollama URL when no host is configured', () => {
    const llm = new LLM()
    expect(resolveOllamaBaseUrl()).toBe(DEFAULT_OLLAMA_BASE_URL)
    expect(llm.getOllamaBaseUrl()).toBe('http://127.0.0.1:11434')
  })

  it('normalizes configured host values with or without scheme and port', () => {
    expect(resolveOllamaBaseUrl('192.168.236.1')).toBe('http://192.168.236.1:11434')
    expect(resolveOllamaBaseUrl('192.168.236.1:11434')).toBe('http://192.168.236.1:11434')
    expect(resolveOllamaBaseUrl('http://192.168.236.1:11434/')).toBe('http://192.168.236.1:11434')
    expect(resolveOllamaBaseUrl('https://ollama.example.com/')).toBe('https://ollama.example.com')
  })

  it('prioritizes OLLAMA_BASE_URL over OLLAMA_HOST over options.ollamaHost', () => {
    const fromOption = new LLM({ ollamaHost: '192.168.236.1:11434' })
    expect(fromOption.getOllamaBaseUrl()).toBe('http://192.168.236.1:11434')

    process.env.OLLAMA_HOST = '10.0.0.2:11434'
    const fromOllamaHost = new LLM({ ollamaHost: '192.168.236.1:11434' })
    expect(fromOllamaHost.getOllamaBaseUrl()).toBe('http://10.0.0.2:11434')

    process.env.OLLAMA_BASE_URL = 'https://remote.ollama.internal/'
    const fromBaseUrl = new LLM({ ollamaHost: '192.168.236.1:11434' })
    expect(fromBaseUrl.getOllamaBaseUrl()).toBe('https://remote.ollama.internal')
  })

  it('uses configured remote Ollama host for preload API calls', async () => {
    const mockFetch = vi.mocked(global.fetch)
    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ models: [{ name: 'qwen2.5:1.5b' }] })
      } as unknown as Response)
      .mockResolvedValueOnce({ ok: true } as unknown as Response)

    const llm = new LLM({ ollamaHost: '192.168.236.1:11434' })
    await llm.preload()

    expect(mockFetch).toHaveBeenNthCalledWith(1, 'http://192.168.236.1:11434/api/tags')
    expect(mockFetch).toHaveBeenNthCalledWith(2, 'http://192.168.236.1:11434/api/chat', expect.objectContaining({
      method: 'POST'
    }))
  })
})
