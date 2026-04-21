import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import * as fs from 'fs'
import * as path from 'path'
import * as yaml from 'yaml'
import { getJarvisDir } from '../config'
import { MemoryManager } from '../memory'

export function getMemoryTools(context: { memoryManager: MemoryManager }) {
  const storeMemoryTool = tool(
    async ({ fact }) => {
      const factStr = typeof fact === 'string' ? fact : JSON.stringify(fact)
      return context.memoryManager ? context.memoryManager.store(factStr) : 'Memory manager not available.'
    },
    {
      name: 'store_memory',
      description: 'Store a fact in long-term memory.',
      schema: z.object({
        fact: z.string().describe(
          'The string containing the exact fact or information to remember ' +
          `Examples:\n* The user is allergic to peantus\n* The users name is Foobar`
        )
      })
    }
  )

  const searchMemoryTool = tool(
    async ({ query }) => {
      if (!context.memoryManager) return 'Memory manager not available.'
      const queryStr = typeof query === 'string' ? query : JSON.stringify(query)
      const results = context.memoryManager.search(queryStr)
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
      if (!fs.existsSync(historyPath)) return 'No command history found.'
      try {
        const content = fs.readFileSync(historyPath, 'utf8')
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
        query: z.string().optional().default('').describe('The search query (command or output) to find in history.'),
        limit: z.number().optional().describe('Maximum number of results to return (default: 10)')
      })
    }
  )

  return [
    storeMemoryTool,
    searchMemoryTool,
    searchCommandHistoryTool
  ]
}
