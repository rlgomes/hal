import { Agent, AgentContext } from './base'
import { LLM } from '../llm'
import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import { SystemMessage, HumanMessage, ToolMessage } from '@langchain/core/messages'

export class TemporalLobe extends Agent {
  constructor(llm: LLM) {
    super('temporal', llm)
  }

  async process(input: string, context: AgentContext = {}): Promise<any> {
    const memoryManager = context.memoryManager
    const historyManager = context.historyManager

    const storeMemoryTool = tool(
      async ({ fact }) => {
        return memoryManager ? memoryManager.store(fact) : 'Memory manager not available.'
      },
      {
        name: 'store_memory',
        description: 'Store a fact in long-term memory.',
        schema: z.object({
          fact: z.string().describe('The fact to remember')
        })
      }
    )

    const searchMemoryTool = tool(
      async ({ query }) => {
        if (!memoryManager) return 'Memory manager not available.'
        const results = memoryManager.search(query)
        if (results.length === 0) return 'No memories found.'
        return results.map((r: any) => r.fact).join('\n')
      },
      {
        name: 'search_memory',
        description: 'Search long-term memory for a topic or fact.',
        schema: z.object({
          query: z.string().describe('The search query')
        })
      }
    )

    const searchHistoryTool = tool(
      async ({ query }) => {
        if (!historyManager) return 'History manager not available.'
        const results = historyManager.search(query)
        if (results.length === 0) return 'No history found.'
        return results.map((r: any) => `Command: ${r.command}\nOutput: ${r.output}`).join('\n---\n')
      },
      {
        name: 'search_history',
        description: 'Search past terminal commands and their outputs.',
        schema: z.object({
          query: z.string().describe('The search query')
        })
      }
    )

    const systemPrompt = `
You are the Temporal Lobe agent, responsible for conversational interactions and memory.
You can store explicitly stated facts into long-term memory using the store_memory tool.
You can retrieve past facts or terminal history using the search_memory and search_history tools.
If the user asks you to remember something, store it and acknowledge it.
If the user asks a question about the past, search history or memory and provide the answer.
If the user is just chatting, respond conversationally.`

    const tools = [storeMemoryTool, searchMemoryTool, searchHistoryTool]

    // Custom tool execution loop
    const toolsByName = Object.fromEntries(tools.map((t) => [t.name, t]))
    const messages: any[] = [
      new SystemMessage(systemPrompt),
      new HumanMessage(input)
    ]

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

