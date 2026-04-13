import { Agent, type IterableAIStream } from '../base'
import { type ChatContext } from '../../llm'
import { LLM } from '../../llm'
import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import { existsSync, mkdirSync, appendFileSync, readFileSync } from 'fs'
import * as os from 'os'
import * as path from 'path'
import * as yaml from 'yaml'
import { HumanMessage, ToolMessage, SystemMessage } from '@langchain/core/messages'
import { getJarvisDir } from '../../config'

export class Temporal extends Agent {
  constructor(llm: LLM) {
    super('temporal', llm)
  }

  static logCommandHistory(entry: { timestamp: string; input: string; output: string }) {
    const jarvisDir = getJarvisDir()
    if (!existsSync(jarvisDir)) mkdirSync(jarvisDir, { recursive: true })
    const historyPath = path.join(jarvisDir, 'shell_history.yaml')

    const yamlStr = yaml.stringify([entry])
    appendFileSync(historyPath, yamlStr)
  }

  async process(input: string, context: ChatContext = {}): Promise<IterableAIStream> {
    const memoryManager = context.memoryManager

    const storeMemoryTool = tool(
      async ({ fact }) => {
        const factStr = typeof fact === 'string' ? fact : JSON.stringify(fact)
        return memoryManager ? memoryManager.store(factStr) : 'Memory manager not available.'
      },
      {
        name: 'store_memory',
        description: 'Store a fact in long-term memory.',
        schema: z.object({
          fact: z.string().describe(
            'The string containing the exact fact or information to remember ' +
            `Examples:
              * The user is allergic to peantus
              * The users name is Foobar
            `)
        })
      }
    )

    const searchMemoryTool = tool(
      async ({ query }) => {
        if (!memoryManager) return 'Memory manager not available.'
        const queryStr = typeof query === 'string' ? query : JSON.stringify(query)
        const results = memoryManager.search(queryStr)
        if (results.length === 0) return 'No memories found.'
        return results.map((r: any) => r.fact).join('\n')
      },
      {
        name: 'search_memory',
        description: 'Search long-term memory for a topic or fact.',
        schema: z.object({
          query: z.string().describe('The search query string (e.g. "name", "where is")')
        })
      }
    )

    const searchCommandHistoryTool = tool(
      async ({ query, limit }) => {
        const historyPath = path.join(getJarvisDir(), 'shell_history.yaml')
        if (!existsSync(historyPath)) return 'No command history found.'
        try {
          const content = readFileSync(historyPath, 'utf8')
          const parsed = yaml.parse(content) as Array<{ timestamp: string, input: string, output: string }>
          if (!parsed || !Array.isArray(parsed)) return 'Failed to parse history.'

          const l = limit || 10
          let matches = parsed
          if (query && query.trim() !== '') {
            matches = parsed.filter(entry =>
              entry.input.includes(query) || entry.output.includes(query))
          }
          return JSON.stringify(matches.slice(-l))
        } catch (e: any) {
          return 'Error reading history: ' + e.message
        }
      },
      {
        name: 'search_command_history',
        description: 'Search the user shell command history for a specific query. Use an empty query to get the most recent unfiltered history.',
        schema: z.object({
          query: z.string().optional().default('').describe('The search query (command or output) to find in history. Leave empty or omit if user wants general history.'),
          limit: z.number().optional().describe('Maximum number of results to return (default: 10)')
        })
      }
    )

    const tools = [storeMemoryTool, searchMemoryTool, searchCommandHistoryTool]

    // Custom tool execution loop
    const toolsByName = Object.fromEntries(tools.map((t) => [t.name, t]))
    const messages: any[] = []
    let systemPrompt = this.llm.getSystemPrompt()
    if (systemPrompt) {
      messages.push(new SystemMessage(systemPrompt))
    }
    
    // Explicitly inject tool definitions into the user prompt to help smaller models
    const toolDescriptions = tools.map(t => `- ${t.name}: ${t.description}`).join('\n')
    const finalInput = `${input}\n\n[SYSTEM DIRECTIVE: You have the following tools available. If the user asks to remember a fact, you MUST invoke the 'store_memory' tool. If the user asks a question about their past or facts, you MUST invoke the 'search_memory' tool. Options:\n${toolDescriptions}]`
    
    messages.push(new HumanMessage(finalInput))

    // Create an async generator to yield the chunks
    async function* generateResponse(llm: LLM) {
      for (let i = 0; i < 5; i++) {
        const modelWithTools = llm.getDelegate().bindTools(tools)
        const response = await modelWithTools.invoke(messages, { signal: context.signal })
        messages.push(response)

        if (response.tool_calls && response.tool_calls.length > 0) {
          for (const toolCall of response.tool_calls) {
            const selectedTool = toolsByName[toolCall.name]
            if (selectedTool) {
              const toolMessage = await (selectedTool as any).invoke(toolCall)
              messages.push(toolMessage)
            } else {
              messages.push(new ToolMessage({
                content: `Tool ${toolCall.name} not found`,
                tool_call_id: toolCall.id
              }))
            }
          }
        } else {
          // Yield the final content
          const content = response.content || ''
          // Return character by character to mimic streaming if needed,
          // or just one chunk
          yield { text: content.toString() }
          break
        }
      }
    }

    return generateResponse(this.llm)
  }
}

