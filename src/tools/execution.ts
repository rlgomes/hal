import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import { BackgroundTaskManager } from '../background'

export function getExecutionTools(context: { backgroundTaskMgr: BackgroundTaskManager }) {
  const executeCommandTool = tool(
    async ({ command }) => {
      return command
    },
    {
      name: "execute_command",
      description: "Executes a one-off synchronous command line in the FOREGROUND. Use this for tasks where the user needs to see the output immediately and might need to interact with the command.",
      schema: z.object({
        command: z.string().describe("The exact command line string to execute"),
      }),
    }
  )

  const runInBackgroundTool = tool(
    async ({ commands }) => {
      for (const cmdObj of commands) {
        if (cmdObj.command) {
          context.backgroundTaskMgr.executeBackground(cmdObj.command, cmdObj.intervalMs)
        }
      }
      return `Started ${commands.length} background tasks.`
    },
    {
      name: 'run_in_background',
      description: 'Executes a list of command lines in the BACKGROUND asynchronously. Use this when the user mentions background, periodic, or interval-based execution. Results are logged to a file and not shown in the primary terminal.',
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
    runInBackgroundTool,
    listBackgroundTasksTool,
    executeScheduledBackgroundTaskTool
  ]
}
