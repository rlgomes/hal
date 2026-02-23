import { PrefrontalCortex } from './agents/prefrontal'
import { HistoryManager } from './history'
import { MemoryManager } from './memory'
import { SkillManager } from './skills'
import { LLM } from './llm'
import { AGENT_MODELS } from './config'
import { Measure } from './perf'

export interface BrainOptions {
  debug?: boolean
  historyLength?: number
}

export type BrainResponse =
  | { type: 'content', value: string }
  | { type: 'command', value: string }
  | { type: 'error', value: string }

export class Brain {
  private options: BrainOptions
  private historyManager: HistoryManager
  private memoryManager: MemoryManager
  private skillManager: SkillManager
  private llm: LLM
  private prefrontal: PrefrontalCortex

  constructor(options: BrainOptions) {
    this.options = options
    this.historyManager = new HistoryManager(options.historyLength)
    this.memoryManager = new MemoryManager()
    this.skillManager = new SkillManager()

    // Initialize Prefrontal's LLM
    this.llm = new LLM({
      provider: AGENT_MODELS.prefrontal.provider,
      model: AGENT_MODELS.prefrontal.model,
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

      // 2. Load History
      const historyContext = this.historyManager.getHistoryContext()

      // 3. Construct Context
      const context = {
        history: historyContext,
        skills: skillsMap,
        historyManager: this.historyManager,
        memoryManager: this.memoryManager
      }

      // 4. Process with Prefrontal Cortex
      const stream = await this.prefrontal.process(input, context)

      // 5. Stream and parse response
      let buffer = ''
      let isExecution = false
      let isStreaming = false

      for await (const chunk of stream) {
        const content = chunk.text

        // If we were streaming content, continue streaming
        if (isStreaming) {
          yield { type: 'content', value: content as string }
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
        yield { type: 'content', value: buffer }
        buffer = ''
        isStreaming = true
      }

      // 6. Handle final buffer
      if (isExecution) {
        const command = buffer.replace(/^\s*EXECUTE:\s*/, '').trim()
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
