import { tool } from '@langchain/core/tools'
import { z } from 'zod'

export function getExecutionTools() {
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
    }
  )

  return [
    executeCommandTool
  ]
}
