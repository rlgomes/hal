import { Agent, AgentContext, type IterableAIStream } from '../base'
import { LLM } from '../../llm'
import { tool } from '@langchain/core/tools'
import { z } from 'zod'

const executeCommandTool = tool(
  async ({ command }) => {
    return command
  },
  {
    name: "execute_command",
    description: "Executes a command line based on the user request and available skills.",
    schema: z.object({
      command: z.string().describe("The exact command line string to execute"),
    }),
  }
)

const executeBackgroundCommandTool = tool(
  async ({ command }) => {
    return command
  },
  {
    name: "execute_background_command",
    description: "Executes a command line in the background based on the user request. Best for long-running tasks.",
    schema: z.object({
      command: z.string().describe("The exact command line string to execute in the background"),
    }),
  }
)

export class Cerebellum extends Agent {
  constructor(llm: LLM) {
    super('cerebellum', llm)
  }

  async process(input: string, context: AgentContext = {}): Promise<IterableAIStream> {
    const historicalContext = `
    <skills>
    ${context.skills || ''}
    </skills>`
    return this.llm.chat(historicalContext + input, {
      ...context,
      tools: [executeCommandTool, executeBackgroundCommandTool],
      signal: context.signal
    })
  }
}

