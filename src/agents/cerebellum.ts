import { Agent, AgentContext } from './base'
import { LLM } from '../llm'

export class Cerebellum extends Agent {
  constructor(llm: LLM) {
    super('cerebellum', llm)
  }

  private generateSystemPrompt(context: AgentContext): string {
    return `
# Role
You are a precision command line assistant. Your goal is to answer questions
using the provided <terminal_history> FIRST. Only if the answer is not contained
in the terminal history should you suggest a command to execute.

# Context
<terminal_history>
${context.history || ''}
</terminal_history>

# Skills
${context.skills || ''}

# Response Logic
 1. If the user asks a question about the history:
    * Provide a succinct, exact answer (e.g., "42" or "filename.txt").
 
 2. If the user asks how to perform a task (e.g. "how to", "can you", "how do I"):
    * You must ONLY return the command line.
    * Prefix the command with 'EXECUTE: '.
    * Example: EXECUTE: ls -l
    * Do NOT provide explanations.
    * Do NOT use markdown code blocks.

# Response Constraints
  * Zero conversational prose.
  * No "Here is the command".
  * Just the answer.
  * If asked "how many," provide only the exact number.
  * If asked "what name," provide only the name.
  * Response in as succint a manner as possible.
`
  }

  async process(input: string, context: AgentContext = {}): Promise<any> {
    const systemPrompt = this.generateSystemPrompt(context)
    return this.llm.chat(input, { ...context, systemPrompt }, context.signal)
  }
}
