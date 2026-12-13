import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import {
  MemoryManager,
  MemoryEntry
} from '../brain/memory'
import { ShellHistory } from '../shell/history'

export function getMemoryTools(context: { memoryManager: MemoryManager, shellHistory: ShellHistory }) {
  const storeMemoryTool = tool(
    async ({ fact }) => {
      let factStr = typeof fact === 'string' ? fact : JSON.stringify(fact)
      if (typeof fact === 'object' && fact !== null && 'fact' in fact) {
        factStr = typeof (fact as Record<string, unknown>).fact === 'string' ? (fact as Record<string, unknown>).fact as string : JSON.stringify((fact as Record<string, unknown>).fact)
      }
      let returnStr
      try {
        if (context.memoryManager) {
          returnStr = context.memoryManager.store(factStr)
          console.log('Memory updated')
          if (process.env.DEBUG) console.error('[DEBUG] Memory successfully stored:', factStr)
        } else {
          returnStr = 'Memory manager not available.'
          if (process.env.DEBUG) console.error('[DEBUG] Memory manager not available')
        }
      } catch (e) {
        returnStr = `Error storing memory: ${String(e)}`
        console.error('[DEBUG] Error storing memory:', e)
      }
      return returnStr
    },
    {
      name: 'store_memory',
      description:
        'Store a fact in memory. The fact to store should be the statement or fact to remember, ' +
        'example: "User\'s name is foobar" or "My name is foobar"',
      schema: z.object({
        fact: z.any().describe('The statement or fact to remember.')
      })
    }
  )

  const searchMemoryTool = tool(
    async ({ query }) => {
      if (!context.memoryManager) return 'Memory manager not available.'
      let queryStr = typeof query === 'string' ? query : JSON.stringify(query)
      if (typeof query === 'object' && query !== null && 'query' in query) {
        queryStr = typeof (query as Record<string, unknown>).query === 'string' ? (query as Record<string, unknown>).query as string : JSON.stringify((query as Record<string, unknown>).query)
      }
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
        'Search memory for any information the user asked you to remember',
      schema: z.object({
        query: z.any().describe('The search query string (e.g. "what is <fact>", "where is <fact>")')
      }),
      metadata: { directUIOutput: true }
    }
  )

  const searchCommandHistoryTool = tool(
    async ({ query, limit, date }) => {
      const matches = context.shellHistory.searchHistory(query, limit, date)
      if (matches.length === 0) return 'No command history found matching query.'
      return JSON.stringify(matches)
    },
    {
      name: 'search_command_history',
      description: 'Search the user shell command history for a specific query. Defaults to searching today\'s history unless a specific date is provided.',
      schema: z.object({
        query: z.string().optional().default('').describe('The search query (command or output) to find in history.'),
        limit: z.number().optional().describe('Maximum number of results to return (default: 10)'),
        date: z.string().optional().describe('The date to search history for, in YYYY-MM-DD format (e.g. 2026-08-30). If omitted, defaults to today.')
      }),
      metadata: { directUIOutput: true }
    }
  )

  const clearCommandHistoryTool = tool(
    async ({ all, olderThanDays, beforeDate }) => {
      const days = olderThanDays !== undefined && !isNaN(Number(olderThanDays)) ? Number(olderThanDays) : undefined
      const isAll = all === true || (all !== false && days === undefined && !beforeDate)
      const result = context.shellHistory.clearHistory({
        all: isAll,
        olderThanDays: days,
        beforeDate
      })

      if (result.deletedFolders.length === 0) {
        return 'No command history files found matching the criteria to delete.'
      }

      const plural = result.deletedFolders.length === 1 ? 'day' : 'days'
      const entryPlural = result.deletedEntriesCount === 1 ? 'entry' : 'entries'
      return `Successfully cleared command history for ${result.deletedFolders.length} ${plural} (${result.deletedEntriesCount} ${entryPlural} removed): ${result.deletedFolders.join(', ')}`
    },
    {
      name: 'clear_command_history',
      description: 'Clear or delete shell command history files. Use this tool when the user asks to delete, clear, or remove command history (for example: "delete all previous history", "delete all history", "delete history older than a week", or "clear history before <date>").',
      schema: z.object({
        all: z.boolean().optional().describe('Set to true to delete all command history files completely.'),
        olderThanDays: z.union([z.number(), z.string()]).optional().describe('Delete command history older than this number of days (e.g. 7 for older than a week, 1 for previous days before today, 30 for older than a month).'),
        beforeDate: z.string().optional().describe('Delete command history before this date in YYYY-MM-DD format.')
      }),
      metadata: { directUIOutput: true }
    }
  )

  return [
    storeMemoryTool,
    searchMemoryTool,
    searchCommandHistoryTool,
    clearCommandHistoryTool
  ]
}
