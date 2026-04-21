import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import * as fs from 'fs'
import * as path from 'path'
import * as yaml from 'yaml'
import { getJarvisDir } from './config'
import { MemoryManager } from './memory'
import { BackgroundTaskManager } from './background'

export function getTools(context: { memoryManager: MemoryManager; backgroundTaskMgr: BackgroundTaskManager }) {
  const executeCommandTool = tool(
    async ({ command }) => {
      return command
    },
    {
      name: "execute_command",
      description: "Executes a one-off synchronous command line based on the user request and available skills.",
      schema: z.object({
        command: z.string().describe("The exact command line string to execute"),
      }),
    }
  )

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

  const executeBackgroundCommandTool = tool(
    async ({ commands }) => {
      for (const cmdObj of commands) {
        if (cmdObj.command) {
          context.backgroundTaskMgr.executeBackground(cmdObj.command, cmdObj.intervalMs)
        }
      }
      return `Started ${commands.length} background tasks.`
    },
    {
      name: 'execute_background_commands',
      description: 'Executes a list of command lines in the background.',
      schema: z.object({
        commands: z.array(
          z.object({
            command: z.string().describe('The exact command line to execute.'),
            intervalMs: z.number().optional().describe('Interval in milliseconds, if specified')
          })
        ).describe('A list of commands to execute')
      }),
    }
  )

  const listBackgroundTasksTool = tool(
    async () => {
      return context.backgroundTaskMgr.listBackgroundTasks()
    },
    {
      name: "list_background_tasks",
      description: "Returns a list of running background tasks, including their command and log file path.",
      schema: z.object({ dummy: z.string().optional() }),
    }
  )

  const executeScheduledBackgroundTaskTool = tool(
    async ({ taskDescription }) => {
      context.backgroundTaskMgr.addScheduledTask(taskDescription)
      return `Scheduled background task added: ${taskDescription}`
    },
    {
      name: "execute_scheduled_background_task",
      description: "Schedules a task to run later or periodically in the background.",
      schema: z.object({
        taskDescription: z.string().describe("Description of the scheduled task")
      }),
    }
  )

  return [
    executeCommandTool,
    storeMemoryTool,
    searchMemoryTool,
    searchCommandHistoryTool,
    executeBackgroundCommandTool,
    listBackgroundTasksTool,
    executeScheduledBackgroundTaskTool
  ]
}
