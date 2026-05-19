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
      description: 'Executes a synchronous shell command in the FOREGROUND (use this to run standard unix tools like ls, grep, etc.)',
      schema: z.object({
        command: z.string().describe('The exact command line string to execute'),
      }),
    }
  )

  const runInBackgroundTool = tool(
    async (args) => {
      const commands: { command: string; intervalMs?: number }[] = []
      
      if (args.commands && Array.isArray(args.commands)) {
        commands.push(...args.commands)
      }
      
      if (args.command) {
        commands.push({ command: args.command, intervalMs: args.intervalMs })
      }

      if (commands.length === 0) {
        return "No commands provided to run in background."
      }

      for (const cmdObj of commands) {
        if (cmdObj.command) {
          context.backgroundTaskMgr.executeBackground(cmdObj.command, cmdObj.intervalMs)
        }
      }
      return `Started ${commands.length} background tasks.`
    },
    {
      name: 'run_in_background',
      description: 'Executes command(s) in the BACKGROUND asynchronously. Can take a single "command" string or a list of "commands" objects.',
      schema: z.object({
        commands: z.array(
          z.object({
            command: z.string().describe('The exact command line to execute.'),
            intervalMs: z.number().optional().describe('Interval in milliseconds, if specified')
          })
        ).optional().describe('A list of commands to execute'),
        command: z.string().optional().describe('The exact command line to execute (for a single command).'),
        intervalMs: z.number().optional().describe('Interval in milliseconds, if specified (for a single command)')
      }),
    }
  )

  const listBackgroundTasksTool = tool(
    async () => {
      return context.backgroundTaskMgr.listBackgroundTasks()
    },
    {
      name: 'list_background_tasks',
      description: 'Returns a list of running background tasks.',
      schema: z.object({ format: z.string().optional().describe('Output format') }),
    }
  )

  const executeScheduledBackgroundTaskTool = tool(
    async (args) => {
      const task = args.taskDescription || args.command
      if (!task) return 'No task description or command provided.'
      context.backgroundTaskMgr.addScheduledTask(task)
      return `Scheduled background task added: ${task}`
    },
    {
      name: 'execute_scheduled_background_task',
      description: 'Schedules a task or command to run later or periodically in the background. Use "command" or "taskDescription".',
      schema: z.object({
        taskDescription: z.string().optional().describe('Description of the scheduled task'),
        command: z.string().optional().describe('The command or task to schedule')
      }),
    }
  )

  return [
    executeCommandTool,
    runInBackgroundTool,
    listBackgroundTasksTool,
    executeScheduledBackgroundTaskTool
  ]
}
