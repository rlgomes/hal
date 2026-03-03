import { Agent, AgentContext } from '../base'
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

export class Cerebellum extends Agent {
  constructor(llm: LLM) {
    super('cerebellum', llm)
  }

  async process(input: string, context: AgentContext = {}): Promise<any> {
    const historicalContext = `
    <skills>
    ${context.skills || ''}
    </skills>`
    return this.llm.chat(historicalContext + input, {
      ...context,
      tools: [executeCommandTool]
    }, context.signal)
  }
}
