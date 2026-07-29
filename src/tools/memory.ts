import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import { MemoryManager, MemoryEntry } from '../memory'
import { ShellHistory } from '../history'

export function getMemoryTools(context: { memoryManager: MemoryManager, shellHistory: ShellHistory }) {
  const storeMemoryTool = tool(
    async ({ fact }) => {
      const factStr = typeof fact === 'string' ? fact : JSON.stringify(fact)
      let returnStr
      if (context.memoryManager) {
        returnStr = context.memoryManager.store(factStr)
        console.log('Memory updated') 
      } else {
        returnStr = 'Memory manager not available.'
      }
      return returnStr
    },
    {
      name: 'store_memory',
      description:
        'Store a fact in memory. The fact to store should be the exact statement from ' + 
        'the user, example: "remember <fact to remember>"',
      schema: z.object({
        fact: z.string().describe('The string containing the EXACT statement the user asked to remember.')
      })
    }
  )

  const searchMemoryTool = tool(
    async ({ query }) => {
      if (!context.memoryManager) return 'Memory manager not available.'
      const queryStr = typeof query === 'string' ? query : JSON.stringify(query)
      const results = context.memoryManager.search(queryStr)
      if (process.env.DEBUG) {
        console.log(`[DEBUG] search_memory query="${queryStr}" returned ${results.length} results:`, results)
      }
      if (results.length === 0) return ''
      return results.map((r: MemoryEntry) => r.fact).join('\n')
    },
    {
      name: 'search_memory',
      description:
        'Search memory for any information the user asked you to remember.',
      schema: z.object({
        query: z.string().describe('The search query string (e.g. "what is <fact>", "where is <fact>")')
      }),
      metadata: { directUIOutput: true }
    }
  )

  const searchCommandHistoryTool = tool(
    async ({ query, limit }) => {
      const matches = context.shellHistory.searchHistory(query, limit)
      if (matches.length === 0) return 'No command history found matching query.'
      return JSON.stringify(matches)
    },
    {
      name: 'search_command_history',
      description: 'Search the user shell command history for a specific query. Use an empty query to get the most recent unfiltered history.',
      schema: z.object({
        query: z.string().optional().default('').describe('The search query (command or output) to find in history.'),
        limit: z.number().optional().describe('Maximum number of results to return (default: 10)')
      }),
      metadata: { directUIOutput: true }
    }
  )

  return [
    storeMemoryTool,
    searchMemoryTool,
    searchCommandHistoryTool
  ]
}
