import { Agent, AgentContext } from '../base'
import { LLM } from '../../llm'

export class Cerebellum extends Agent {
  constructor(llm: LLM) {
    super('cerebellum', llm)
  }

  async process(input: string, context: AgentContext = {}): Promise<any> {
    const historicalContext = `
    <skills>
    ${context.skills || ''}
    </skills>`
    return this.llm.chat(historicalContext + input, context, context.signal)
  }
}
