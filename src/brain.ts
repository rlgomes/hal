import { PrefrontalCortex } from './agents/prefrontal/prefrontal'
import { MemoryManager } from './memory'
import { SkillManager } from './skills'
import { LLM } from './llm'
import { Measure } from './perf'

export interface BrainOptions {
  debug?: boolean
}

export type BrainResponse =
  | { type: 'content', value: string }
  | { type: 'command', value: string }
  | { type: 'error', value: string }

export class Brain {
  private options: BrainOptions
  private memoryManager: MemoryManager
  private skillManager: SkillManager
  private llm: LLM
  private prefrontal: PrefrontalCortex

  constructor(options: BrainOptions) {
    this.options = options
    this.memoryManager = new MemoryManager()
    this.skillManager = new SkillManager()

    // Initialize Prefrontal's LLM
    this.llm = new LLM({
      agentName: 'prefrontal',
      debug: options.debug
    })

    this.prefrontal = new PrefrontalCortex(this.llm)
  }

  @Measure()
  async *think(input: string): AsyncGenerator<BrainResponse> {
    try {
      // 1. Load Skills
      this.skillManager.loadSkills()
      const skills = this.skillManager.getRelevantSkills(input)
      const skillsMap = skills.length > 0
        ? skills.map((s: { name: string; instructions: string }) => `## ${s.name}\n${s.instructions}`).join('\n\n')
        : ''

      // 3. Construct Context
      const context = {
        skills: skillsMap,
        memoryManager: this.memoryManager
      }

      // 4. Process with Prefrontal Cortex
      await this.prefrontal.preload()
      const stream = await this.prefrontal.process(input, context)

      // 5. Stream and parse response
      let buffer = ''
      let isExecution = false
      let isStreaming = false
      let toolCallCommand = ''

      for await (const chunk of stream) {
        // Handle tool calls natively (LangChain streams tool arguments)
        if (chunk.tool_call_chunks && chunk.tool_call_chunks.length > 0) {
          isExecution = true
          isStreaming = false
          for (const tc of chunk.tool_call_chunks) {
            if (tc.args) toolCallCommand += tc.args
          }
          continue
        }

        const content = typeof chunk.content === 'string' ? chunk.content : (chunk.text || '')

        // If we were streaming content, continue streaming
        if (isStreaming) {
          if (content) yield { type: 'content', value: content as string }
          continue
        }

        buffer += content as string
        const trimmed = buffer.trimStart()
        const matchPrefix = 'EXECUTE:'

        if (trimmed.startsWith(matchPrefix)) {
          isExecution = true
          isStreaming = false // Stop streaming, gather full command
          continue
        }

        if (matchPrefix.startsWith(trimmed)) {
          // Partial match, wait for more
          continue
        }

        // Mismatch, flush buffer and start streaming
        if (buffer) {
          yield { type: 'content', value: buffer }
          buffer = ''
        }
        isStreaming = true
      }

      // 6. Handle final buffer
      if (isExecution) {
        let command = ''
        if (toolCallCommand) {
          try {
            const parsed = JSON.parse(toolCallCommand)
            command = parsed.command
          } catch (e) {
            command = toolCallCommand
          }
        } else {
          command = buffer.replace(/^\s*EXECUTE:\s*/, '').trim()
        }

        if (command) {
          yield { type: 'command', value: command }
        }
      } else {
        // Flush any remaining buffer
        if (!isStreaming && buffer.length > 0) {
          yield { type: 'content', value: buffer }
        }
      }
    } catch (error) {
      const err = error as Error
      yield { type: 'error', value: err.message }
    }
  }
}
