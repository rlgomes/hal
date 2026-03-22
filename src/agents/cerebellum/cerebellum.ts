import { Agent, type IterableAIStream } from '../base'
import { LLM, type ChatContext } from '../../llm'
import { Measure } from '../../perf'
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

  @Measure()
  async process(input: string, context: ChatContext = {}): Promise<IterableAIStream> {
    const prompt = `
    <skills>
    ${context.skills || ''}
    </skills>

    user input: ${input}`
    return this.llm.chat(prompt, {
      ...context,
      tools: [executeCommandTool],
      signal: context.signal
    })
  }
}

