import { MemoryManager } from './memory'
import { SkillManager } from './skills'
import { LLM } from './llm'
import { Measure } from './perf'
import { BackgroundTaskManager } from './background'
import { getTools } from './tools'
import { HumanMessage, ToolMessage, SystemMessage } from '@langchain/core/messages'
import { v4 as uuidv4 } from 'uuid'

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
  private backgroundTaskMgr: BackgroundTaskManager
  private showThinking: boolean
  private llm: LLM
  public parietal: any // For legacy compatibility if needed, though we should remove. Provide dummy for now if required.

  constructor() {
    this.memoryManager = new MemoryManager()
    this.skillManager = new SkillManager()
    this.backgroundTaskMgr = new BackgroundTaskManager()
    this.showThinking = process.env.SHOW_THINKING === 'true'

    // Initialize single Core LLM
    this.llm = new LLM({
      agentName: 'core' // We will map this in llm.ts to src/Modelfile
    })

    this.parietal = { process: async () => { throw new Error('Parietal agent deprecated') } }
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

      await this.llm.preload()

      // 3. Construct Context (History context is now passed in via contextString if provided by ShellHistory)
      let recentHistory = contextString || ''
      if (!recentHistory) {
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
      
      if (skillsMap) {
        finalInput = `Relevant Skills:\n<skills>\n${skillsMap}\n</skills>\n\n${finalInput}`
      }

      const tools = getTools({ memoryManager: this.memoryManager, backgroundTaskMgr: this.backgroundTaskMgr })
      
      const toolDescriptions = tools.map(t => `- ${t.name}: ${t.description}`).join('\n')
      finalInput = `${finalInput}\n\n[SYSTEM DIRECTIVE: You have the following tools available. Determine which to use based on the user's intent. Options:\n${toolDescriptions}]`

      const messages: any[] = []
      const systemPrompt = this.llm.getSystemPrompt()
      if (systemPrompt) {
        messages.push(new SystemMessage(systemPrompt))
      }
      messages.push(new HumanMessage(finalInput))
      
      const toolsByName = Object.fromEntries(tools.map((t) => [t.name, t]))

      // Loop to allow model to call tools, receive output, and continue
      for (let i = 0; i < 5; i++) {
        const modelWithTools = this.llm.getDelegate().bindTools(tools)
        
        let streamChunkResponse = ''
        const stream = await modelWithTools.stream(messages)
        
        // We need to parse the stream both to yield content and trap tool calls organically
        const { parseLLMStream } = await import('./parser')
        const parsedStream = parseLLMStream(stream, { showThinking: this.showThinking })
        
        const toolCallsToExecute: any[] = []
        
        for await (const response of parsedStream) {
          if (response.type === 'tool_call') {
            toolCallsToExecute.push(response)
          } else if (response.type === 'content') {
            streamChunkResponse += response.value
            yield response
          } else {
            yield response
          }
        }
        
        if (toolCallsToExecute.length > 0) {
          // Model made tool calls
          messages.push({
            role: 'assistant',
            content: streamChunkResponse,
            tool_calls: toolCallsToExecute.map(tc => {
              let args = tc.args
              if (typeof args === 'string') {
                 try { args = JSON.parse(args) } catch { args = {} }
              }
              return { name: tc.name, args, id: tc.id || uuidv4() }
            })
          })
          
          let terminalCommandsToYield = []
          
          for (const toolCall of toolCallsToExecute) {
            let parsedArgs: any = {}
            if (typeof toolCall.args === 'string') {
              try { parsedArgs = JSON.parse(toolCall.args) } catch {}
            } else {
              parsedArgs = toolCall.args
            }
            
            const selectedTool: any = toolsByName[toolCall.name]
            const callId = toolCall.id || uuidv4()
            
            if (selectedTool) {
               // Special case: if it's execute_command, we yield it back to the shell and don't continue the LLM loop
               if (toolCall.name === 'execute_command') {
                  let cmd = typeof parsedArgs.command === 'string' ? parsedArgs.command : JSON.stringify(parsedArgs)
                  if (!cmd && typeof parsedArgs === 'string') cmd = parsedArgs
                  terminalCommandsToYield.push(cmd)
                  messages.push(new ToolMessage({ content: `Command yielded to user shell: ${cmd}`, tool_call_id: callId }))
               } else {
                  // Execute other background/memory tools without blocking
                  try {
                    const result = await selectedTool.invoke(parsedArgs)
                    messages.push(new ToolMessage({
                      content: typeof result === 'string' ? result : JSON.stringify(result),
                      tool_call_id: callId
                    }))
                    // If the tool produces content for the UI directly (like list_background_tasks):
                    if (toolCall.name === 'list_background_tasks' || toolCall.name === 'execute_scheduled_background_task' || toolCall.name === 'execute_background_commands') {
                       yield { type: 'content', value: `\n> ${result}\n` }
                    }
                  } catch (e: any) {
                    messages.push(new ToolMessage({ content: `Error: ${e.message}`, tool_call_id: callId }))
                  }
               }
            } else {
              messages.push(new ToolMessage({
                content: `Tool ${toolCall.name} not found`,
                tool_call_id: callId
              }))
            }
          }
          
          // Yield the terminal commands separately
          for (const cmd of terminalCommandsToYield) {
            yield { type: 'command', value: cmd }
          }
          
          // If the only tools called were execute_command, we can break as the shell will evaluate and run it
          if (toolCallsToExecute.every(tc => tc.name === 'execute_command')) {
             break
          }
          
        } else {
          // No tool calls, finish
          break
        }
      }

    } catch (error) {
      const err = error as Error
      yield { type: 'error', value: err.message }
    }
  }
}
