import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import { BackgroundTaskManager } from '../background'

export function getExecutionTools(context: { backgroundTaskMgr: BackgroundTaskManager }) {
  const executeCommandTool = tool(
    async ({ command }) => {
      return command
    },
    {
      name: 'execute_command',
      description: 'Executes a synchronous shell command in the FOREGROUND. Use this to run standard unix tools (like ls, grep, find, cat, etc.) including listing files, viewing files, searching.',
      schema: z.object({
        command: z.string().describe('The exact command line string to execute'),
      }),
      metadata: { standard: true }
    }
  )

  const runInBackgroundTool = tool(
    async ({ command, intervalMs }) => {
      if (!command) {
        return "No command provided to run in background."
      }
      context.backgroundTaskMgr.executeBackground(command, intervalMs)
      return `Started background task: ${command}`
    },
    {
      name: 'execute_background_command',
      description: 'Executes a command in the BACKGROUND asynchronously.',
      schema: z.object({
        command: z.string().describe('The exact command line string to execute in the background (e.g., "sleep 10")'),
        intervalMs: z.coerce.number().optional().describe('Interval in milliseconds, if specified to run the command periodically')
      }),
      metadata: { directUIOutput: true, standard: true }
    }
  )

  const listBackgroundTasksTool = tool(
    async () => {
      return context.backgroundTaskMgr.listBackgroundTasks()
    },
    {
      name: 'list_background_tasks',
      description: 'Returns a list of running background tasks. Use this specifically when the user asks to "list background tasks". Do NOT use this to list files or directories.',
      schema: z.object({ format: z.string().optional().describe('Output format') }),
      metadata: { directUIOutput: true }
    }
  )

  const executeScheduledBackgroundTaskTool = tool(
    async ({ task }) => {
      if (!task) return 'No task or command provided.'
      context.backgroundTaskMgr.addScheduledTask(task)
      return `Scheduled background task added: ${task}`
    },
    {
      name: 'execute_scheduled_background_task',
      description: 'Schedules a task or command to run later or periodically in the background.',
      schema: z.object({
        task: z.string().describe('Description of the scheduled task or command (e.g. "backup files hourly")')
      }),
      metadata: { directUIOutput: true }
    }
  )

  return [
    executeCommandTool,
    runInBackgroundTool,
    listBackgroundTasksTool,
    executeScheduledBackgroundTaskTool
  ]
}
