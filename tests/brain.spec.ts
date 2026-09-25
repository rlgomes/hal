import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const mockExec = vi.fn()
vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>()
  return {
    ...actual,
    exec: (cmd: unknown, opts: unknown, cb: unknown) => {
      const callback = typeof opts === 'function' ? opts : cb
      if (mockExec.getMockImplementation()) {
        return mockExec(cmd, opts, callback)
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return actual.exec(cmd as string, opts as any, callback as any)
    }
  }
})

import {
  Brain,
  extractMarkdownCommand,
  extractJsonToolCall,
  extractRegexToolCall,
  extractFallbackToolCall
} from '../src/brain'
import { LLM } from '../src/llm'
import { setHalDir } from '../src/config'
import { InteractionHandler } from '../src/interaction'
import { MemoryManager } from '../src/memory'
import * as creatorModule from '../src/routines/creator'

class MockInteractionHandler implements InteractionHandler {
  public closed = false
  public written: string[] = []

  async ask(): Promise<string | null> {
    return 'response'
  }

  async confirm(): Promise<boolean> {
    return true
  }

  write(text: string): void {
    this.written.push(text)
  }

  writeLine(text: string): void {
    this.written.push(text + '\n')
  }

  startProgress(): void {}
  stopProgress(): void {}

  close(): void {
    this.closed = true
  }
}

describe('Brain & Tool Call Extraction', () => {
  let tmpDir: string
  const originalEnv = { ...process.env }

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-brain-test-'))
    setHalDir(tmpDir)
    delete process.env.SHOW_THINKING
    delete process.env.DEBUG
    vi.clearAllMocks()
    vi.spyOn(MemoryManager.prototype, 'consolidateInBackground').mockImplementation(() => {})
    vi.spyOn(creatorModule, 'runRoutineCreatorInteractive').mockResolvedValue(true)
  })

  afterEach(() => {
    process.env = { ...originalEnv }
    fs.rmSync(tmpDir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  describe('extractMarkdownCommand', () => {
    it('extracts bash code block', () => {
      const input = 'Here is the command:\n```bash\necho "hello world"\n```\nPlease run it.'
      const res = extractMarkdownCommand(input)
      expect(res).not.toBeNull()
      expect(res?.type).toBe('tool_call')
      expect(res?.name).toBe('execute_command')
      expect(JSON.parse(res?.args || '{}')).toEqual({ command: 'echo "hello world"' })
    })

    it('extracts sh code block and strips leading dollar signs', () => {
      const input = '```sh\n$ git status\n$ git diff\n```'
      const res = extractMarkdownCommand(input)
      expect(res).not.toBeNull()
      expect(res?.name).toBe('execute_command')
      expect(JSON.parse(res?.args || '{}')).toEqual({ command: 'git status\ngit diff' })
    })

    it('extracts shell code block', () => {
      const input = '```shell\nls -la\n```'
      const res = extractMarkdownCommand(input)
      expect(res).not.toBeNull()
      expect(res?.name).toBe('execute_command')
      expect(JSON.parse(res?.args || '{}')).toEqual({ command: 'ls -la' })
    })

    it('returns null when no code block matches', () => {
      const input = 'Just conversational text without code block'
      expect(extractMarkdownCommand(input)).toBeNull()
    })
  })

  describe('extractJsonToolCall', () => {
    it('extracts JSON tool call with name and arguments', () => {
      const input = '{"name": "search_skills", "args": {"query": "typescript"}}'
      const res = extractJsonToolCall(input)
      expect(res).not.toBeNull()
      expect(res?.name).toBe('search_skills')
      expect(JSON.parse(res?.args || '{}')).toEqual({ query: 'typescript' })
    })

    it('extracts JSON tool call with arguments field', () => {
      const input = 'Result: {"name": "list_skills", "arguments": {"query": "test"}}'
      const res = extractJsonToolCall(input)
      expect(res).not.toBeNull()
      expect(res?.name).toBe('list_skills')
      expect(JSON.parse(res?.args || '{}')).toEqual({ query: 'test' })
    })

    it('extracts JSON tool call with preceding tool name', () => {
      const input = 'search_skills {"query": "testing"}'
      const res = extractJsonToolCall(input)
      expect(res).not.toBeNull()
      expect(res?.name).toBe('search_skills')
      expect(JSON.parse(res?.args || '{}')).toEqual({ query: 'testing' })
    })

    it('returns null on invalid or non-tool JSON', () => {
      expect(extractJsonToolCall('not a json string')).toBeNull()
      expect(extractJsonToolCall('{ invalid json')).toBeNull()
      expect(extractJsonToolCall('{"some_key": "some_value"}')).toBeNull()
    })
  })

  describe('extractRegexToolCall', () => {
    it('extracts tool calls with parentheses and arguments', () => {
      const input = 'search_skills("docker")'
      const res = extractRegexToolCall(input)
      expect(res).not.toBeNull()
      expect(res?.name).toBe('search_skills')
      expect(JSON.parse(res?.args || '{}')).toEqual({ query: 'docker' })
    })

    it('extracts tool calls with parentheses without arguments', () => {
      const input = 'list_routines()'
      const res = extractRegexToolCall(input)
      expect(res).not.toBeNull()
      expect(res?.name).toBe('list_routines')
      expect(JSON.parse(res?.args || '{}')).toEqual({})
    })

    it('extracts tool calls with quotes', () => {
      const input = 'store_memory "User prefers dark mode"'
      const res = extractRegexToolCall(input)
      expect(res).not.toBeNull()
      expect(res?.name).toBe('store_memory')
      expect(JSON.parse(res?.args || '{}')).toEqual({ fact: 'User prefers dark mode' })
    })

    it('extracts bare tool calls on a line', () => {
      const input = 'list_routines'
      const res = extractRegexToolCall(input)
      expect(res).not.toBeNull()
      expect(res?.name).toBe('list_routines')
      expect(JSON.parse(res?.args || '{}')).toEqual({})
    })

    it('ignores create_routine and save_routine when autonomous is true', () => {
      const input = 'create_routine("check disk space")'
      expect(extractRegexToolCall(input, true)).toBeNull()
      expect(extractRegexToolCall(input, false)).not.toBeNull()
    })

    it('returns null when no tool patterns match', () => {
      expect(extractRegexToolCall('hello there world')).toBeNull()
    })
  })

  describe('extractFallbackToolCall', () => {
    it('prefers markdown command if available', () => {
      const input = '```bash\necho "hello"\n```\nsearch_skills("test")'
      const res = extractFallbackToolCall(input)
      expect(res?.name).toBe('execute_command')
    })

    it('falls back to JSON tool call', () => {
      const input = '{"name": "search_memory", "args": {"query": "context"}}'
      const res = extractFallbackToolCall(input)
      expect(res?.name).toBe('search_memory')
    })

    it('falls back to regex tool call', () => {
      const input = 'search_command_history("git commit")'
      const res = extractFallbackToolCall(input)
      expect(res?.name).toBe('search_command_history')
    })

    it('returns null when nothing matches', () => {
      expect(extractFallbackToolCall('pure conversational output')).toBeNull()
    })
  })

  describe('Brain constructor and options', () => {
    it('initializes with default options in interactive mode', () => {
      const brain = new Brain()
      expect(brain).toBeDefined()
    })

    it('respects autonomous option and SHOW_THINKING env variable', () => {
      process.env.SHOW_THINKING = 'true'
      const brain = new Brain({ autonomous: true })
      expect(brain).toBeDefined()
    })

    it('respects explicit showThinking option and custom interaction handler', () => {
      const handler = new MockInteractionHandler()
      const brain = new Brain({ showThinking: true, interaction: handler })
      expect(brain).toBeDefined()
      brain.close()
      expect(handler.closed).toBe(true)
    })
  })

  describe('Brain.init', () => {
    it('loads skills, tools and configures prompt for interactive mode', async () => {
      vi.spyOn(LLM.prototype, 'preload').mockResolvedValue(undefined)

      const brain = new Brain({ autonomous: false })
      await brain.init()

      expect(brain.llm).toBeDefined()
      const options = brain.llm.options
      expect(options.systemPromptSuffix).toContain('Available Tools:')
      expect(options.systemPromptSuffix).toContain('SYSTEM DIRECTIVE:')
      expect(options.systemPromptSuffix).toContain('TOOLS: always try to find a specific tool')
    })

    it('configures autonomous prompt directive in autonomous mode', async () => {
      vi.spyOn(LLM.prototype, 'preload').mockResolvedValue(undefined)

      const brain = new Brain({ autonomous: true })
      await brain.init()

      const options = brain.llm.options
      expect(options.systemPromptSuffix).toContain('You are Hal operating in autonomous routine execution mode.')
      expect(options.systemPromptSuffix).not.toContain('TOOLS: always try to find a specific tool')
    })

    it('handles skills without description in skills map', async () => {
      vi.spyOn(LLM.prototype, 'preload').mockResolvedValue(undefined)

      const brain = new Brain()
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const skillManager = (brain as any).skillManager
      vi.spyOn(skillManager, 'getSkills').mockReturnValue([
        { name: 'custom-skill' }
      ])

      await brain.init()
      expect(brain.llm.options.systemPromptSuffix).toContain('- custom-skill: No description available')
    })

    it('triggers background memory consolidation if memory count > 1', async () => {
      vi.spyOn(LLM.prototype, 'preload').mockResolvedValue(undefined)

      const brain = new Brain()
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const memManager = (brain as any).memoryManager
      memManager.store('Fact number 1')
      memManager.store('Fact number 2')
      const consolidateSpy = vi.spyOn(memManager, 'consolidateInBackground').mockImplementation(() => {})

      await brain.init()
      expect(consolidateSpy).toHaveBeenCalled()
    })

    it('skips recreating LLM if this.llm already exists', async () => {
      const mockLLM = {
        preload: vi.fn().mockResolvedValue(undefined),
        options: { systemPromptSuffix: 'custom' }
      } as unknown as LLM

      const brain = new Brain()
      brain.llm = mockLLM

      await brain.init()
      expect(brain.llm).toBe(mockLLM)
      expect(mockLLM.preload).toHaveBeenCalled()
    })
  })

  describe('Brain.think execution', () => {
    async function collectResponses(generator: AsyncGenerator<unknown>) {
      const responses: unknown[] = []
      for await (const item of generator) {
        responses.push(item)
      }
      return responses
    }

    it('yields conversational content and stats from stream with showThinking: true', async () => {
      const brain = new Brain({ showThinking: true })
      async function* fakeStream() {
        yield { content: 'Thinking process...', usage_metadata: { input_tokens: 10, output_tokens: 5 } }
        yield { content: 'Final answer.', usage_metadata: { input_tokens: 0, output_tokens: 5 } }
      }

      const mockModel = {
        stream: vi.fn().mockResolvedValue(fakeStream())
      }
      const mockLLM = {
        preload: vi.fn().mockResolvedValue(undefined),
        getSystemPrompt: vi.fn().mockReturnValue(undefined),
        getDelegate: vi.fn().mockReturnValue({
          bindTools: vi.fn().mockReturnValue(mockModel)
        })
      } as unknown as LLM
      brain.llm = mockLLM

      const responses = await collectResponses(brain.think('Hello'))
      expect(responses).toContainEqual({ type: 'content', value: 'Thinking process...' })
      expect(responses).toContainEqual({ type: 'content', value: 'Final answer.' })
      expect(responses).toContainEqual(expect.objectContaining({ type: 'stats', tokensIn: 10, tokensOut: 10 }))
    })

    it('filters out <think> tags when showThinking is false and handles partial tags', async () => {
      const brain = new Brain({ showThinking: false })
      async function* fakeStream() {
        yield { content: '<th' }
        yield { content: 'ink>internal reasoning</think>Public response' }
      }

      const mockModel = {
        stream: vi.fn().mockResolvedValue(fakeStream())
      }
      const mockLLM = {
        preload: vi.fn().mockResolvedValue(undefined),
        getSystemPrompt: vi.fn().mockReturnValue(undefined),
        getDelegate: vi.fn().mockReturnValue({
          bindTools: vi.fn().mockReturnValue(mockModel)
        })
      } as unknown as LLM
      brain.llm = mockLLM

      const responses = await collectResponses(brain.think('Hello'))
      expect(responses).toContainEqual({ type: 'content', value: 'Public response' })
    })

    it('injects relevant memories into prompt and deduplicates them', async () => {
      const brain = new Brain()
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const memManager = (brain as any).memoryManager
      memManager.store('user likes zsh')
      memManager.store('user likes zsh')

      let capturedPrompt = ''
      async function* fakeStream() {
        yield { content: 'Understood.' }
      }
      const mockModel = {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        stream: vi.fn().mockImplementation((messages: any[]) => {
          capturedPrompt = messages[messages.length - 1].content
          return fakeStream()
        })
      }
      const mockLLM = {
        preload: vi.fn().mockResolvedValue(undefined),
        getSystemPrompt: vi.fn().mockReturnValue(undefined),
        getDelegate: vi.fn().mockReturnValue({
          bindTools: vi.fn().mockReturnValue(mockModel)
        })
      } as unknown as LLM
      brain.llm = mockLLM

      await collectResponses(brain.think('zsh'))
      expect(capturedPrompt).toContain('Relevant Context from Memory:')
      expect(capturedPrompt).toContain('- user likes zsh')
    })

    it('appends SystemMessage when provider is gemini or isOverride is true', async () => {
      const brain = new Brain()
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let capturedMessages: any[] = []
      async function* fakeStream() {
        yield { content: 'Ready.' }
      }
      const mockModel = {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        stream: vi.fn().mockImplementation((messages: any[]) => {
          capturedMessages = messages
          return fakeStream()
        })
      }
      const mockLLM = {
        preload: vi.fn().mockResolvedValue(undefined),
        provider: 'gemini',
        isOverride: true,
        getSystemPrompt: vi.fn().mockReturnValue('Gemini custom system prompt'),
        getDelegate: vi.fn().mockReturnValue({
          bindTools: vi.fn().mockReturnValue(mockModel)
        })
      } as unknown as LLM
      brain.llm = mockLLM

      await collectResponses(brain.think('Hello'))
      expect(capturedMessages.some(m => m.constructor.name === 'SystemMessage' && m.content === 'Gemini custom system prompt')).toBe(true)
    })

    it('exercises DEBUG mode logging branches during execution', async () => {
      process.env.DEBUG = 'true'
      const brain = new Brain()
      async function* fakeStream() {
        yield { content: 'Debug output.' }
      }
      const mockModel = {
        stream: vi.fn().mockResolvedValue(fakeStream())
      }
      const mockLLM = {
        preload: vi.fn().mockResolvedValue(undefined),
        getSystemPrompt: vi.fn().mockReturnValue(undefined),
        getDelegate: vi.fn().mockReturnValue({
          bindTools: vi.fn().mockReturnValue(mockModel)
        })
      } as unknown as LLM
      brain.llm = mockLLM

      const responses = await collectResponses(brain.think('Testing debug'))
      expect(responses).toContainEqual({ type: 'content', value: 'Debug output.' })
    })

    it('yields terminal commands to user shell in interactive mode', async () => {
      const brain = new Brain({ autonomous: false })
      async function* fakeStream() {
        yield {
          tool_call_chunks: [
            { index: 0, name: 'execute_command', args: '{"command": "git status"}' }
          ]
        }
      }
      const mockModel = {
        stream: vi.fn().mockResolvedValue(fakeStream())
      }
      const mockLLM = {
        preload: vi.fn().mockResolvedValue(undefined),
        getSystemPrompt: vi.fn().mockReturnValue(undefined),
        getDelegate: vi.fn().mockReturnValue({
          bindTools: vi.fn().mockReturnValue(mockModel)
        })
      } as unknown as LLM
      brain.llm = mockLLM

      const responses = await collectResponses(brain.think('run git status'))
      expect(responses).toContainEqual({ type: 'command', value: 'git status' })
    })

    it('executes command in autonomous mode via child_process.exec', async () => {
      const brain = new Brain({ autonomous: true })
      async function* fakeStream() {
        yield {
          tool_call_chunks: [
            { index: 0, name: 'execute_command', args: '{"command": "echo test"}' }
          ]
        }
      }
      let turn = 0
      const mockModel = {
        stream: vi.fn().mockImplementation(() => {
          turn++
          if (turn === 1) return fakeStream()
          async function* finalStream() {
            yield { content: 'Command completed successfully.' }
          }
          return finalStream()
        })
      }
      const mockLLM = {
        preload: vi.fn().mockResolvedValue(undefined),
        getSystemPrompt: vi.fn().mockReturnValue(undefined),
        getDelegate: vi.fn().mockReturnValue({
          bindTools: vi.fn().mockReturnValue(mockModel)
        })
      } as unknown as LLM
      brain.llm = mockLLM

      mockExec.mockImplementation((cmd, opts, callback) => {
        callback(null, 'test\n', '')
      })

      const responses = await collectResponses(brain.think('run echo test'))
      expect(responses).toContainEqual({ type: 'command', value: 'echo test' })
      expect(responses).toContainEqual({ type: 'output', value: 'test\n' })
    })

    it('handles non-zero exit code and empty output in autonomous execute_command', async () => {
      const brain = new Brain({ autonomous: true })
      async function* fakeStream() {
        yield {
          tool_call_chunks: [
            { index: 0, name: 'execute_command', args: '{"command": "false"}' }
          ]
        }
      }
      let turn = 0
      const mockModel = {
        stream: vi.fn().mockImplementation(() => {
          turn++
          if (turn === 1) return fakeStream()
          async function* finalStream() {
            yield { content: 'Done' }
          }
          return finalStream()
        })
      }
      const mockLLM = {
        preload: vi.fn().mockResolvedValue(undefined),
        getSystemPrompt: vi.fn().mockReturnValue(undefined),
        getDelegate: vi.fn().mockReturnValue({
          bindTools: vi.fn().mockReturnValue(mockModel)
        })
      } as unknown as LLM
      brain.llm = mockLLM

      mockExec.mockImplementation((cmd, opts, callback) => {
        const error = new Error('Command failed')
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ;(error as any).code = 127
        callback(error, '', '')
      })

      const responses = await collectResponses(brain.think('run false'))
      expect(responses).toContainEqual({ type: 'command', value: 'false' })
      expect(responses).toContainEqual({ type: 'output', value: 'Command exited with code 127' })
    })

    it('handles child_process.exec throwing error in autonomous execute_command', async () => {
      const brain = new Brain({ autonomous: true })
      async function* fakeStream() {
        yield {
          tool_call_chunks: [
            { index: 0, name: 'execute_command', args: '{"command": "crash"}' }
          ]
        }
      }
      let turn = 0
      const mockModel = {
        stream: vi.fn().mockImplementation(() => {
          turn++
          if (turn === 1) return fakeStream()
          async function* finalStream() {
            yield { content: 'Recovered' }
          }
          return finalStream()
        })
      }
      const mockLLM = {
        preload: vi.fn().mockResolvedValue(undefined),
        getSystemPrompt: vi.fn().mockReturnValue(undefined),
        getDelegate: vi.fn().mockReturnValue({
          bindTools: vi.fn().mockReturnValue(mockModel)
        })
      } as unknown as LLM
      brain.llm = mockLLM

      mockExec.mockImplementation(() => {
        throw new Error('Fatal spawn crash')
      })

      const responses = await collectResponses(brain.think('run crash'))
      expect(responses).toContainEqual({ type: 'error', value: 'Execution error: Fatal spawn crash' })
    })

    it('executes store_memory tool and triggers background consolidation', async () => {
      const brain = new Brain({ autonomous: true })
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const memManager = (brain as any).memoryManager
      const consolidateSpy = vi.spyOn(memManager, 'consolidateInBackground').mockImplementation(() => {})

      async function* fakeStream() {
        yield {
          tool_call_chunks: [
            { index: 0, name: 'store_memory', args: '{"fact": "Hal is great"}' }
          ]
        }
      }
      let turn = 0
      const mockModel = {
        stream: vi.fn().mockImplementation(() => {
          turn++
          if (turn === 1) return fakeStream()
          async function* finalStream() {
            yield { content: 'Stored.' }
          }
          return finalStream()
        })
      }
      const mockLLM = {
        preload: vi.fn().mockResolvedValue(undefined),
        getSystemPrompt: vi.fn().mockReturnValue(undefined),
        getDelegate: vi.fn().mockReturnValue({
          bindTools: vi.fn().mockReturnValue(mockModel)
        })
      } as unknown as LLM
      brain.llm = mockLLM

      const responses = await collectResponses(brain.think('remember that Hal is great'))
      expect(responses).toContainEqual({ type: 'command', value: 'Tool store_memory: {"fact":"Hal is great"}' })
      expect(consolidateSpy).toHaveBeenCalled()
    })

    it('handles tool execution errors gracefully', async () => {
      const brain = new Brain({ autonomous: true })
      const storageModule = await import('../src/routines/storage')
      vi.spyOn(storageModule, 'loadRoutine').mockImplementation(() => {
        throw new Error('Disk read error')
      })

      async function* fakeStream() {
        yield {
          tool_call_chunks: [
            { index: 0, name: 'get_routine', args: '{"id": "test-routine"}' }
          ]
        }
      }
      let turn = 0
      const mockModel = {
        stream: vi.fn().mockImplementation(() => {
          turn++
          if (turn === 1) return fakeStream()
          async function* finalStream() {
            yield { content: 'Proceeding despite error' }
          }
          return finalStream()
        })
      }
      const mockLLM = {
        preload: vi.fn().mockResolvedValue(undefined),
        getSystemPrompt: vi.fn().mockReturnValue(undefined),
        getDelegate: vi.fn().mockReturnValue({
          bindTools: vi.fn().mockReturnValue(mockModel)
        })
      } as unknown as LLM
      brain.llm = mockLLM

      const responses = await collectResponses(brain.think('test tool error'))
      expect(responses).toContainEqual({ type: 'error', value: 'Tool get_routine error: Disk read error' })
    })

    it('handles unknown tool call gracefully', async () => {
      const brain = new Brain({ autonomous: true })
      async function* fakeStream() {
        yield {
          tool_call_chunks: [
            { index: 0, name: 'non_existent_tool', args: '{}' }
          ]
        }
      }
      let turn = 0
      const mockModel = {
        stream: vi.fn().mockImplementation(() => {
          turn++
          if (turn === 1) return fakeStream()
          async function* finalStream() {
            yield { content: 'Handled missing tool' }
          }
          return finalStream()
        })
      }
      const mockLLM = {
        preload: vi.fn().mockResolvedValue(undefined),
        getSystemPrompt: vi.fn().mockReturnValue(undefined),
        getDelegate: vi.fn().mockReturnValue({
          bindTools: vi.fn().mockReturnValue(mockModel)
        })
      } as unknown as LLM
      brain.llm = mockLLM

      const responses = await collectResponses(brain.think('call missing tool'))
      expect(responses).toContainEqual({ type: 'content', value: 'Handled missing tool' })
    })

    it('handles routine creation intent fallback when LLM yields no tool call', async () => {
      const handler = new MockInteractionHandler()
      const brain = new Brain({ autonomous: false, interaction: handler })
      async function* fakeStream() {
        yield { content: 'I understand you want to schedule a routine.' }
      }
      const mockModel = {
        stream: vi.fn().mockResolvedValue(fakeStream())
      }
      const mockLLM = {
        preload: vi.fn().mockResolvedValue(undefined),
        getSystemPrompt: vi.fn().mockReturnValue(undefined),
        getDelegate: vi.fn().mockReturnValue({
          bindTools: vi.fn().mockReturnValue(mockModel)
        })
      } as unknown as LLM
      brain.llm = mockLLM

      const responses = await collectResponses(brain.think('create a task to run echo "hello world" every 5 minutes'))
      expect(responses.some(r => (r as { type: string }).type === 'content')).toBe(true)
    })

    it('handles routine creation intent fallback error when create_routine throws', async () => {
      const handler = new MockInteractionHandler()
      const brain = new Brain({ autonomous: false, interaction: handler })
      vi.spyOn(creatorModule, 'runRoutineCreatorInteractive').mockRejectedValue(new Error('Interactive routine creation aborted'))

      async function* fakeStream() {
        yield { content: 'I will create this routine.' }
      }
      const mockModel = {
        stream: vi.fn().mockResolvedValue(fakeStream())
      }
      const mockLLM = {
        preload: vi.fn().mockResolvedValue(undefined),
        getSystemPrompt: vi.fn().mockReturnValue(undefined),
        getDelegate: vi.fn().mockReturnValue({
          bindTools: vi.fn().mockReturnValue(mockModel)
        })
      } as unknown as LLM
      brain.llm = mockLLM

      const responses = await collectResponses(brain.think('create a task to run echo "hello world" every 5 minutes'))
      expect(responses).toContainEqual({ type: 'error', value: 'Interactive routine creation aborted' })
    })

    it('handles tools with directUIOutput and breaksLoop metadata', async () => {
      const brain = new Brain({ autonomous: false })
      async function* fakeStream() {
        yield {
          tool_call_chunks: [
            { index: 0, name: 'save_routine', args: JSON.stringify({ id: 'my-test-id', content: '# Routine\n' }) }
          ]
        }
      }
      const mockModel = {
        stream: vi.fn().mockResolvedValue(fakeStream())
      }
      const mockLLM = {
        preload: vi.fn().mockResolvedValue(undefined),
        getSystemPrompt: vi.fn().mockReturnValue(undefined),
        getDelegate: vi.fn().mockReturnValue({
          bindTools: vi.fn().mockReturnValue(mockModel)
        })
      } as unknown as LLM
      brain.llm = mockLLM

      const responses = await collectResponses(brain.think('save this routine'))
      expect(responses.some(r => (r as { type: string; value?: string }).type === 'content' && (r as { value: string }).value.includes('Routine successfully saved'))).toBe(true)
    })

    it('triggers fallback tool extraction in parseLLMStream and yields command', async () => {
      const brain = new Brain({ autonomous: false })
      async function* fakeStream() {
        yield { content: '```bash\necho "fallback inside think"\n```' }
      }
      const mockModel = {
        stream: vi.fn().mockResolvedValue(fakeStream())
      }
      const mockLLM = {
        preload: vi.fn().mockResolvedValue(undefined),
        getSystemPrompt: vi.fn().mockReturnValue(undefined),
        getDelegate: vi.fn().mockReturnValue({
          bindTools: vi.fn().mockReturnValue(mockModel)
        })
      } as unknown as LLM
      brain.llm = mockLLM

      const responses = await collectResponses(brain.think('run something'))
      expect(responses).toContainEqual({ type: 'command', value: 'echo "fallback inside think"' })
    })

    it('handles stream with empty content and thinking edge cases', async () => {
      const brain = new Brain({ showThinking: false })
      async function* fakeStream() {
        yield { content: '' } // empty content
        yield { content: 'Prefix <' } // potential think start
        yield { content: 'think>inside reasoning' }
        yield { content: ' more reasoning <' } // potential think end
        yield { content: '/think>Suffix text' }
        yield { content: ' <unknown tag> allowed' }
      }
      const mockModel = {
        stream: vi.fn().mockResolvedValue(fakeStream())
      }
      const mockLLM = {
        preload: vi.fn().mockResolvedValue(undefined),
        getSystemPrompt: vi.fn().mockReturnValue(undefined),
        getDelegate: vi.fn().mockReturnValue({
          bindTools: vi.fn().mockReturnValue(mockModel)
        })
      } as unknown as LLM
      brain.llm = mockLLM

      const responses = await collectResponses(brain.think('test stream chunking'))
      expect(responses.some(r => (r as { type: string }).type === 'content')).toBe(true)
    })

    it('exercises DEBUG mode tool execution and tool error logging', async () => {
      process.env.DEBUG = 'true'
      const brain = new Brain({ autonomous: true })
      mockExec.mockImplementation((cmd, opts, callback) => {
        callback(null, 'ok', '')
      })

      let turn = 0
      async function* fakeStream() {
        yield {
          tool_call_chunks: [
            { index: 0, name: 'execute_command', args: '{"command": "echo 1"}' }
          ]
        }
      }
      const mockModel = {
        stream: vi.fn().mockImplementation(() => {
          turn++
          if (turn === 1) return fakeStream()
          async function* finalStream() {
            yield { content: 'Done' }
          }
          return finalStream()
        })
      }
      const mockLLM = {
        preload: vi.fn().mockResolvedValue(undefined),
        getSystemPrompt: vi.fn().mockReturnValue(undefined),
        getDelegate: vi.fn().mockReturnValue({
          bindTools: vi.fn().mockReturnValue(mockModel)
        })
      } as unknown as LLM
      brain.llm = mockLLM

      const responses = await collectResponses(brain.think('debug run'))
      expect(responses).toContainEqual({ type: 'command', value: 'echo 1' })
    })

    it('yields stream text before tool execution when both content and tool calls exist', async () => {
      const brain = new Brain({ autonomous: false })
      async function* fakeStream() {
        yield { content: 'I will list the available routines: ' }
        yield {
          tool_call_chunks: [
            { index: 0, name: 'list_routines', args: '{}' }
          ]
        }
      }
      const mockModel = {
        stream: vi.fn().mockResolvedValue(fakeStream())
      }
      const mockLLM = {
        preload: vi.fn().mockResolvedValue(undefined),
        getSystemPrompt: vi.fn().mockReturnValue(undefined),
        getDelegate: vi.fn().mockReturnValue({
          bindTools: vi.fn().mockReturnValue(mockModel)
        })
      } as unknown as LLM
      brain.llm = mockLLM

      const responses = await collectResponses(brain.think('list routines'))
      expect(responses).toContainEqual({ type: 'content', value: 'I will list the available routines: ' })
    })

    it('handles think tags with unmatched open angles correctly', async () => {
      const brain = new Brain({ showThinking: false })
      async function* fakeStream() {
        yield { content: '<think>testing <div' }
        yield { content: ' id="test"> inside</think>Result' }
      }
      const mockModel = {
        stream: vi.fn().mockResolvedValue(fakeStream())
      }
      const mockLLM = {
        preload: vi.fn().mockResolvedValue(undefined),
        getSystemPrompt: vi.fn().mockReturnValue(undefined),
        getDelegate: vi.fn().mockReturnValue({
          bindTools: vi.fn().mockReturnValue(mockModel)
        })
      } as unknown as LLM
      brain.llm = mockLLM

      const responses = await collectResponses(brain.think('test think tag matching'))
      expect(responses).toContainEqual({ type: 'content', value: 'Result' })
    })

    it('catches top-level error during think() and yields error response', async () => {
      const brain = new Brain()
      const mockLLM = {
        preload: vi.fn().mockRejectedValue(new Error('Fatal init failure')),
        getSystemPrompt: vi.fn().mockReturnValue(undefined)
      } as unknown as LLM
      brain.llm = mockLLM

      const responses = await collectResponses(brain.think('Hello'))
      expect(responses).toContainEqual({ type: 'error', value: 'Fatal init failure' })
    })
  })
})
