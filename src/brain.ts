import { PrefrontalCortex } from './agents/prefrontal/prefrontal'
import { Brainstem } from './agents/brainstem/brainstem'
import { MemoryManager } from './memory'
import { SkillManager } from './skills'
import { LLM } from './llm'
import { Measure } from './perf'

export interface BrainOptions {
  showThinking?: boolean
}

export type BrainResponse =
  | { type: 'content', value: string }
  | { type: 'command', value: string }
  | { type: 'error', value: string }

export class Brain {
  private memoryManager: MemoryManager
  private skillManager: SkillManager
  private showThinking: boolean
  private llm: LLM
  private prefrontal: PrefrontalCortex
  private brainstem: Brainstem

  constructor() {
    this.memoryManager = new MemoryManager()
    this.skillManager = new SkillManager()
    this.showThinking = process.env.SHOW_THINKING === 'true'

    // Initialize Prefrontal's LLM
    this.llm = new LLM({
      agentName: 'prefrontal'
    })

    this.prefrontal = new PrefrontalCortex(this.llm)

    this.brainstem = new Brainstem(new LLM({
      agentName: 'brainstem'
    }))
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
        memoryManager: this.memoryManager,
        brainstem: this.brainstem
      }

      // 4. Process with Prefrontal Cortex
      await this.prefrontal.preload()
      const stream = await this.prefrontal.process(input, context)

      // 5. Stream and parse response
      let buffer = ''
      let isExecution = false
      let isStreaming = false
      let toolCallName = ''
      let toolCallCommand = ''

      let isThinking = false
      let streamBuffer = ''

      for await (const chunk of stream) {
        // Handle tool calls natively (LangChain streams tool arguments)
        if (chunk.tool_call_chunks && chunk.tool_call_chunks.length > 0) {
          isExecution = true
          isStreaming = false
          for (const tc of chunk.tool_call_chunks) {
            if (tc.name) toolCallName += tc.name
            if (tc.args) toolCallCommand += tc.args
          }
          continue
        }

        const content = typeof chunk.content === 'string' ? chunk.content : (chunk.text || '')

        // If we were streaming content, continue streaming
        if (isStreaming) {
          if (!content) continue

          const text = content as string
          if (this.showThinking) {
            yield { type: 'content', value: text }
            continue
          }

          streamBuffer += text
          // Process streamBuffer to safely extract non-thinking parts
          while (streamBuffer.length > 0) {
            if (isThinking) {
              const endIdx = streamBuffer.indexOf('</think>')
              if (endIdx !== -1) {
                isThinking = false
                streamBuffer = streamBuffer.substring(endIdx + '</think>'.length)
              } else {
                // Check if we might be matching '</think>' partially at the end
                const possibleMatch = streamBuffer.lastIndexOf('<')
                if (possibleMatch !== -1 && '</think>'.startsWith(streamBuffer.substring(possibleMatch))) {
                  // wait for more
                  break
                }
                // Safe to drop everything before the last '<' (or everything if no '<')
                if (possibleMatch !== -1) {
                  streamBuffer = streamBuffer.substring(possibleMatch)
                } else {
                  streamBuffer = ''
                }
                break
              }
            } else {
              const startIdx = streamBuffer.indexOf('<think>')
              if (startIdx !== -1) {
                const yieldText = streamBuffer.substring(0, startIdx)
                if (yieldText) yield { type: 'content', value: yieldText }
                isThinking = true
                streamBuffer = streamBuffer.substring(startIdx + '<think>'.length)
              } else {
                // Check if we might be matching '<think>' partially
                const possibleMatch = streamBuffer.lastIndexOf('<')
                if (possibleMatch !== -1 && '<think>'.startsWith(streamBuffer.substring(possibleMatch))) {
                  const yieldText = streamBuffer.substring(0, possibleMatch)
                  if (yieldText) yield { type: 'content', value: yieldText }
                  streamBuffer = streamBuffer.substring(possibleMatch)
                  break
                }
                // Safe to yield everything
                yield { type: 'content', value: streamBuffer }
                streamBuffer = ''
                break
              }
            }
          }
          continue
        }

        buffer += content as string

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
            if (typeof parsed.command === 'string') {
              command = parsed.command
            } else if (parsed.command && typeof parsed.command.command === 'string') {
              command = parsed.command.command
            } else {
              command = JSON.stringify(parsed.command)
            }
          } catch {
            command = toolCallCommand
          }
        }

        if (toolCallName === 'list_background_tasks') {
          const tasks = this.brainstem.listBackgroundTasks()
          yield { type: 'content', value: `\n${tasks}\n` }
        } else if (toolCallName === 'execute_scheduled_background_task') {
          try {
            const parsed = JSON.parse(toolCallCommand)
            const taskDesc = parsed.taskDescription
            if (taskDesc) {
              this.brainstem.addScheduledTask(taskDesc)
              yield { type: 'content', value: `\n> Scheduled background task added: ${taskDesc}\n` }
            }
          } catch (e: any) {
            yield { type: 'error', value: `Failed to add scheduled task: ${e.message}` }
          }
        } else if (command) {
          if (toolCallName === 'execute_background_command') {
            this.brainstem?.executeBackground(command)
            yield { type: 'content', value: `\n> Background task started: ${command}\n` }
          } else {
            yield { type: 'command', value: command }
          }
        }
      } else {
        // Flush any remaining buffer
        if (!isStreaming && buffer.length > 0) {
          yield { type: 'content', value: buffer }
        }
        if (!this.showThinking && streamBuffer.length > 0 && !isThinking) {
          yield { type: 'content', value: streamBuffer }
        }
      }
    } catch (error) {
      const err = error as Error
      yield { type: 'error', value: err.message }
    }
  }
}
