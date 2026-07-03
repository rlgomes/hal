import { MemoryManager } from './memory'
import { SkillManager } from './skills'
import { LLM } from './llm'
import chalk from 'chalk'
import { Measure } from './perf'
import { BackgroundTaskManager } from './background'
import { getTools } from './tools/index'
import { ShellHistory } from './history'
import {
  HumanMessage,
  ToolMessage,
  SystemMessage,
  BaseMessage,
  BaseMessageChunk
} from '@langchain/core/messages'
import { v4 as uuidv4 } from 'uuid'

export interface BrainOptions {
  showThinking?: boolean
}

export type BrainResponse =
  | { type: 'content', value: string }
  | { type: 'command', value: string }
  | { type: 'error', value: string }
  | { type: 'stats', tokensIn: number, tokensOut: number, timeMs: number }

export interface ParseOptions {
  showThinking: boolean
}

export type ToolCall = { type: 'tool_call', name: string, args: string, id?: string }
export type ParsedResponse = BrainResponse | ToolCall

export class Brain {
  private memoryManager: MemoryManager
  private skillManager: SkillManager
  private backgroundTaskMgr: BackgroundTaskManager
  private history: ShellHistory
  private showThinking: boolean
  public llm: LLM

  constructor() {
    this.memoryManager = new MemoryManager()
    this.skillManager = new SkillManager()
    this.backgroundTaskMgr = new BackgroundTaskManager()
    this.showThinking = process.env.SHOW_THINKING === 'true'

    // Initialize single Core LLM
    this.llm = new LLM({
      agentName: 'core' // We will map this in llm.ts to src/Modelfile
    })

    this.history = new ShellHistory(this.llm)
  }

  async init(): Promise<void> {
    await this.llm.preload()
  }

  @Measure()
  async *think(input: string): AsyncGenerator<BrainResponse> {
    try {
      // 1. Load Skills
      this.skillManager.loadSkills()
      const skills = this.skillManager.getRelevantSkills(input)
      const skillsMap = skills.map(
        (skill: { name: string; description?: string }) => {
          return `- ${skill.name}: ${skill.description || 'No description available'}`
        }
      ).join('\n')

      await this.init()

      // 3. Construct Context
      let finalInput = input
      const memories = this.memoryManager.getAll().map(m => `- ${m.fact}`).join('\n')
      if (memories) {
        finalInput = `
Background Context:
<memory>
${memories}
</memory>

User Input: ${finalInput}`
      }

      const tools = getTools({ 
        memoryManager: this.memoryManager, 
        backgroundTaskMgr: this.backgroundTaskMgr,
        shellHistory: this.history,
        skillManager: this.skillManager,
      })

      const toolDescriptions = tools.map(t => {
        const schema = (t as any).schema
        const shape = schema?.shape || {}
        const params = Object.keys(shape).join(', ')
        return `- ${t.name}${params ? `(${params})` : ''}: ${t.description}`
      }).join('\n')
      finalInput = `${finalInput}

[SYSTEM DIRECTIVE:
You have a specific set of tools and skills available.
You MUST prioritize your actions in the following order:
1. SPECIFIC TOOLS: If there is a specific tool for the task, you MUST invoke it directly by its name.DO NOT use execute_command if a specific tool exists.
   - If the user asks to find/search, install, list, or update skills, you MUST invoke the corresponding skills tools directly (e.g. output exactly: search_skills("your query")).
   - If the user asks to remember or store information, use store_memory.
   - If the user asks to recall information and the answer is explicitly in the Background Context, DO NOT use a tool. Just respond directly. Otherwise use search_memory.
   - If the user asks to run commands in the background or list background tasks, use run_in_background or list_background_tasks.
2. SKILLS: If the user asks for something that matches an available skill, follow the skill instructions.
3. EXECUTE COMMAND: ONLY use execute_command as a last resort when no specific tool or skill can fulfill the user's request.

Available Tools:
${toolDescriptions}`

      if (skillsMap) {
        finalInput = `
${finalInput}

Available Skills:
<skills>
${skillsMap}
</skills>
If you need to use a skill, you MUST read its instructions using the read_skill_instructions tool.`
      }

      finalInput += ']'

      const baseMessages: BaseMessage[] = []
      const systemPrompt = this.llm.getSystemPrompt()
      if (systemPrompt) {
        baseMessages.push(new SystemMessage(systemPrompt))
      }
      baseMessages.push(new HumanMessage(finalInput))
      let messages = [...baseMessages]

      const toolsByName = Object.fromEntries(tools.map((t) => [t.name, t]))
      const modelWithTools = this.llm.getDelegate().bindTools(tools)

      let totalTokensIn = 0
      let totalTokensOut = 0
      const startTime = Date.now()

      // Loop to allow model to call tools, receive output, and continue
      for (; ;) {
        if (process.env.DEBUG) {
          console.log(chalk.green('--- DEBUG: Sending Messages to LLM ---'))
          messages.forEach((m, i) => {
            console.log(chalk.green(`[Message ${i} - ${m.constructor.name}]:`))
            console.log(chalk.gray(typeof m.content === 'string' ? m.content : JSON.stringify(m.content, null, 2)))
            if (m.name) console.log(chalk.blue(`Name: ${m.name}`))
            /* eslint-disable @typescript-eslint/no-explicit-any */
            if ((m as any).tool_calls) console.log(chalk.gray(`Tool Calls: ${JSON.stringify((m as any).tool_calls)}`))
            /* eslint-enable @typescript-eslint/no-explicit-any */
          })
          console.log(chalk.green('--------------------------------------'))
        }
        let streamChunkResponse = ''
        const stream = await modelWithTools.stream(messages)

        // We need to parse the stream while yielding content and handling tool calls
        const parsedStream = this.parseLLMStream(stream, { showThinking: this.showThinking })
        const toolCallsToExecute: ParsedResponse[] = []

        for await (const response of parsedStream) {
          if (response.type === 'tool_call') {
            toolCallsToExecute.push(response)
          } else if (response.type === 'stats') {
            totalTokensIn += response.tokensIn
            totalTokensOut += response.tokensOut
          } else if (response.type === 'content') {
            streamChunkResponse += response.value
            yield response
          } else {
            yield response
          }
        }

        if (toolCallsToExecute.length > 0) {
          // Model made tool calls
          const latestTurnMessages: any[] = []
          /* eslint-disable @typescript-eslint/no-explicit-any */
          const assistantMessage = {
            role: 'assistant' as any,
            content: streamChunkResponse,
            tool_calls: toolCallsToExecute.map(tc => {
              if (tc.type !== 'tool_call') return null
              let args = tc.args
              if (typeof args === 'string') {
                args = JSON.parse(args) 
              }
              return { name: tc.name, args, id: tc.id || uuidv4() }
            }).filter(Boolean) as any
          } as any
          
          latestTurnMessages.push(assistantMessage)
          /* eslint-enable @typescript-eslint/no-explicit-any */

          const terminalCommandsToYield = []
          for (const toolCall of toolCallsToExecute) {
            if (toolCall.type !== 'tool_call') continue

            let parsedArgs: Record<string, unknown> = {}
            if (typeof toolCall.args === 'string') {
              parsedArgs = JSON.parse(toolCall.args) 
            } else {
              parsedArgs = toolCall.args as unknown as Record<string, unknown>
            }

            const selectedTool = toolsByName[toolCall.name]
            const callId = toolCall.id || uuidv4()

            if (selectedTool) {
              // Special case: if it's execute_command, we yield it back to the shell and don't continue the LLM loop
              if (toolCall.name === 'execute_command') {
                let cmd = typeof parsedArgs.command === 'string' ? parsedArgs.command : JSON.stringify(parsedArgs)
                if (!cmd && typeof parsedArgs === 'string') cmd = parsedArgs
                terminalCommandsToYield.push(cmd)
                const tm = new ToolMessage({ content: `Command yielded to user shell: ${cmd}`, tool_call_id: callId })
                latestTurnMessages.push(tm)
              } else {
                // Execute other background/memory tools without blocking
                try {
                  const result = await selectedTool.invoke(parsedArgs)
                  const tm = new ToolMessage({
                    content: typeof result === 'string' ? result : JSON.stringify(result),
                    tool_call_id: callId
                  })
                  latestTurnMessages.push(tm)
                  // If the tool produces content for the UI directly (like list_background_tasks):
                  if (selectedTool?.metadata?.directUIOutput) {
                    yield { type: 'content', value: `\n> ${result}\n` }
                  }
                } catch (e: unknown) {
                  const errorMessage = e instanceof Error ? e.message : String(e)
                  const tm = new ToolMessage({ content: `Error: ${errorMessage}`, tool_call_id: callId })
                  latestTurnMessages.push(tm)
                }
              }
            } else {
              const tm = new ToolMessage({
                content: `Tool ${toolCall.name} not found`,
                tool_call_id: callId
              })
              latestTurnMessages.push(tm)
            }
          }

          // Yield the terminal commands separately
          for (const cmd of terminalCommandsToYield) {
            yield { type: 'command', value: cmd }
          }

          // If the only tools called were execute_command or tools that break, we can break as the
          // shell will evaluate and run it, or the UI has already printed the exact output.
          if (toolCallsToExecute.every(tc => {
            if (tc.type !== 'tool_call') return false
            if (tc.name === 'execute_command') return true
            const tool = toolsByName[tc.name]
            return tool?.metadata?.breaksLoop
          })) {
            break
          }
          
          // Reset messages to only keep base messages and the latest turn's messages
          messages = latestTurnMessages //[...baseMessages, ...latestTurnMessages]

        } else {
          // No tool calls, finish
          break
        }
      }

      if (totalTokensIn > 0 || totalTokensOut > 0) {
        yield { type: 'stats', tokensIn: totalTokensIn, tokensOut: totalTokensOut, timeMs: Date.now() - startTime }
      }

    } catch (error) {
      const err = error as Error
      yield { type: 'error', value: err.message }
    }
  }

  @Measure()
  private async *parseLLMStream(
    stream: AsyncIterableIterator<BaseMessageChunk>,
    options: ParseOptions
  ): AsyncGenerator<ParsedResponse> {
    let buffer = ''
    let isExecution = false
    let isStreaming = false
    const toolCalls: Record<number, { name: string; args: string }> = {}

    let isThinking = false
    let streamBuffer = ''
    let tokensIn = 0
    let tokensOut = 0

    for await (const chunk of stream) {
      if (chunk.usage_metadata) {
        tokensIn += chunk.usage_metadata.input_tokens || 0
        tokensOut += chunk.usage_metadata.output_tokens || 0
      }

      if (chunk.tool_call_chunks && chunk.tool_call_chunks.length > 0) {
        isExecution = true
        isStreaming = false
        for (const tc of chunk.tool_call_chunks) {
          const index = tc.index || 0
          if (!toolCalls[index]) {
            toolCalls[index] = { name: '', args: '' }
          }
          if (tc.name) toolCalls[index].name += tc.name
          if (tc.args) toolCalls[index].args += tc.args
        }
        continue
      }

      const content = typeof chunk.content === 'string' ? chunk.content : (chunk.text || '')

      if (isStreaming) {
        if (!content) continue

        const text = content as string
        streamBuffer += text

        if (options.showThinking) {
          yield { type: 'content', value: text }
          continue
        }

        while (streamBuffer.length > 0) {
          if (isThinking) {
            const endIdx = streamBuffer.indexOf('</think>')
            if (endIdx !== -1) {
              isThinking = false
              streamBuffer = streamBuffer.substring(endIdx + '</think>'.length)
            } else {
              const possibleMatch = streamBuffer.lastIndexOf('<')
              if (possibleMatch !== -1 && '</think>'.startsWith(streamBuffer.substring(possibleMatch))) {
                break
              }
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
              // const yieldText = streamBuffer.substring(0, startIdx)
              // Still yield conversational text before a think block if we aren't showing thinking? 
              isThinking = true
              streamBuffer = streamBuffer.substring(startIdx + '<think>'.length)
            } else {
              // Check for potential start of think block
              const possibleMatch = streamBuffer.lastIndexOf('<')
              if (possibleMatch !== -1 && '<think>'.startsWith(streamBuffer.substring(possibleMatch))) {
                break
              }
              // We are NOT showing thinking, so we buffer the text to check for tool calls at the end.
              // If we want to support streaming conversational text, we'd need to be more complex.
              // For now, let's buffer the whole thing to make the fallback reliable.
              break
            }
          }
        }
        continue
      }

      buffer += content as string
      if (buffer) {
        if (options.showThinking) {
          yield { type: 'content', value: buffer }
        } else {
          streamBuffer += buffer
        }
        buffer = ''
      }
      isStreaming = true
    }

    if (isExecution) {
      if (!isStreaming && buffer.length > 0) {
        yield { type: 'content', value: buffer }
      } else if (streamBuffer.length > 0) {
        yield { type: 'content', value: streamBuffer }
      }
      for (const idx of Object.keys(toolCalls)) {
        const tc = toolCalls[parseInt(idx, 10)]
        yield { type: 'tool_call', name: tc.name, args: tc.args }
      }
    } else {
      if (!isStreaming && buffer.length > 0) {
        yield { type: 'content', value: buffer }
      }

      const finalContent = streamBuffer
      if (!options.showThinking && finalContent.length > 0 && !isThinking) {
        // Fallback: check for markdown block
        const markdownMatch = finalContent.match(/```(?:bash|sh|shell)\s*\n([\s\S]*?)\n```/)
        if (markdownMatch) {
          const command = markdownMatch[1].trim().replace(/^\$\s+/gm, '')
          yield {
            type: 'tool_call',
            name: 'execute_command',
            args: JSON.stringify({ command })
          }
          return
        }

        // Fallback: Check if the content is a raw JSON tool call
        const jsonMatch = finalContent.match(/\{[\s\S]*\}/)
        if (jsonMatch) {
          try {
            const contentCandidate = jsonMatch[0]
            const parsed = JSON.parse(contentCandidate)

            // If the JSON contains name, use it (args can be optional for some tools like list_skills)
            if (parsed.name) {
              yield {
                type: 'tool_call',
                name: parsed.name,
                args: JSON.stringify(parsed.args || parsed.arguments || {})
              }
              return
            }

            // Otherwise, check if the text before the JSON looks like a tool name
            const textBeforeJson = finalContent.substring(0, jsonMatch.index).trim()
            if (textBeforeJson) {
              const possibleToolNameMatch = textBeforeJson.match(/([a-zA-Z0-9_-]+)[^a-zA-Z0-9_-]*$/)
              const possibleToolName = possibleToolNameMatch ? possibleToolNameMatch[1] : null
              if (possibleToolName) {
                yield {
                  type: 'tool_call',
                  name: possibleToolName,
                  args: JSON.stringify(parsed)
                }
                return
              }
            }
          } catch {
            // Not valid JSON or doesn't match tool call schema, treat as content
          }
        }
        const toolArgKeys: Record<string, string | null> = {
          'search_skills': 'query',
          'install_skill': 'skill',
          'list_skills': 'query',
          'update_skills': 'skill',
          'execute_command': 'command',
          'run_in_background': 'command',
          'search_memory': 'query',
          'store_memory': 'fact',
          'search_command_history': 'query',
          'list_background_tasks': null,
        }

        let matchedToolName = ''
        let matchedArgs = ''

        for (const toolName of Object.keys(toolArgKeys)) {
          // 1. Matches: toolName("arg") or toolName(arg) or toolName()
          const parenRegex = new RegExp(`(?:\\*\\*|\`|)?${toolName}(?:\\*\\*|\`|)?\\s*\\((.*?)\\)`)
          const parenMatch = finalContent.match(parenRegex)
          if (parenMatch) {
            matchedToolName = toolName
            matchedArgs = parenMatch[1].trim().replace(/^["']|["']$/g, '')
            break
          }

          // 2. Matches: toolName "arg" or toolName 'arg'
          const quoteRegex = new RegExp(`(?:\\*\\*|\`|)?${toolName}(?:\\*\\*|\`|)?\\s+(["'])(.*?)\\1`)
          const quoteMatch = finalContent.match(quoteRegex)
          if (quoteMatch) {
            matchedToolName = toolName
            matchedArgs = quoteMatch[2].trim()
            break
          }

          // 3. Matches: toolName (if it is by itself on a line)
          const bareRegex = new RegExp(`^\\s*(?:\\*\\*|\`|)?${toolName}(?:\\*\\*|\`|)?\\s*$`, 'm')
          const bareMatch = finalContent.match(bareRegex)
          if (bareMatch) {
            matchedToolName = toolName
            matchedArgs = ''
            break
          }
        }

        if (matchedToolName) {
          const argsObj: Record<string, any> = {}
          const key = toolArgKeys[matchedToolName]
          if (key && matchedArgs) {
            argsObj[key] = matchedArgs
          }
          yield {
            type: 'tool_call',
            name: matchedToolName,
            args: JSON.stringify(argsObj)
          }
          return
        }

        yield { type: 'content', value: finalContent }
      }
    }

    if (tokensIn > 0 || tokensOut > 0) {
      yield { type: 'stats', tokensIn, tokensOut, timeMs: 0 }
    }
  }
}
