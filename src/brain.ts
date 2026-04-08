import { PrefrontalCortex } from './agents/prefrontal/prefrontal'
import { Brainstem } from './agents/brainstem/brainstem'
import { Parietal } from './agents/parietal/parietal'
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
  public parietal: Parietal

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

    this.parietal = new Parietal(new LLM({
      agentName: 'parietal'
    }))
  }

  @Measure()
  async *think(input: string, contextString?: string): AsyncGenerator<BrainResponse> {
    try {
      // 1. Load Skills
      this.skillManager.loadSkills()
      const skills = this.skillManager.getRelevantSkills(input)
      const skillsMap = skills.length > 0
        ? skills.map((s: { name: string; instructions: string }) => `## ${s.name}\n${s.instructions}`).join('\n\n')
        : ''

      await this.prefrontal.preload()
      const subsystem = await this.prefrontal.classify(input)

      // 3. Construct Context (History context is now passed in via contextString if provided by ShellHistory)
      let recentHistory = contextString || ''
      if (!recentHistory && (subsystem === 'Parietal' || subsystem === 'Temporal')) {
        // Fallback if not provided, we could instantiate ShellHistory here, but the instruction says it's from the shell.
        // We will just let it be empty if not provided, or we can import ShellHistory and use it.
        // Let's import ShellHistory and use it here just in case.
        const { ShellHistory } = await import('./history')
        const history = new ShellHistory(this)
        recentHistory = await history.getContext(input)
      }

      let finalInput = input
      const memories = this.memoryManager.getAll().map(m => `- ${m.fact}`).join('\n')
      if (memories) {
        finalInput = `Background Context:\n<memory>\n${memories}\n</memory>\n\nUser Input: ${finalInput}`
      }

      if (recentHistory) {
        finalInput = `Here is the recent shell history for context:\n<recent_shell_history>\n${recentHistory}</recent_shell_history>\n\n${finalInput}`
      }

      const context = {
        skills: skillsMap,
        memoryManager: this.memoryManager,
        brainstem: this.brainstem
      }

      // 4. Process with Prefrontal Cortex
      const stream = await this.prefrontal.process(finalInput, context as any, subsystem)

      const { parseLLMStream } = await import('./parser')
      const parsedStream = parseLLMStream(stream, { showThinking: this.showThinking })

      for await (const response of parsedStream) {
        if (response.type === 'tool_call') {
          const tc = response
          let command = ''
          if (tc.args) {
            try {
              const parsed = JSON.parse(tc.args)
              if (typeof parsed.command === 'string') {
                command = parsed.command
              } else if (parsed.command && typeof parsed.command.command === 'string') {
                command = parsed.command.command
              } else {
                command = JSON.stringify(parsed.command)
              }
            } catch {
              command = tc.args
            }
          }

          if (tc.name === 'list_background_tasks') {
            const tasks = this.brainstem.listBackgroundTasks()
            yield { type: 'content', value: `\n${tasks}\n` }
          } else if (tc.name === 'execute_scheduled_background_task') {
            try {
              const parsed = JSON.parse(tc.args)
              const taskDesc = parsed.taskDescription
              if (taskDesc) {
                this.brainstem.addScheduledTask(taskDesc)
                yield { type: 'content', value: `\n> Scheduled background task added: ${taskDesc}\n` }
              }
            } catch (e: any) {
              yield { type: 'error', value: `Failed to add scheduled task: ${e.message}` }
            }
          } else if (tc.name === 'execute_background_commands') {
            try {
              const parsed = JSON.parse(tc.args)
              if (parsed.commands && Array.isArray(parsed.commands)) {
                for (const cmdObj of parsed.commands) {
                  const cmd = cmdObj.command
                  if (cmd) {
                    this.brainstem?.executeBackground(cmd)
                    yield { type: 'content', value: `\n> Background task started: ${cmd}\n` }
                  }
                }
              }
            } catch (e) {
              yield { type: 'error', value: `Failed to execute background commands` }
            }
          } else if (command) {
            yield { type: 'command', value: command }
          }
        } else {
          yield response
        }
      }
    } catch (error) {
      const err = error as Error
      yield { type: 'error', value: err.message }
    }
  }
}
