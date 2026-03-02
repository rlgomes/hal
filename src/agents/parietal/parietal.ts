import { Agent, AgentContext } from '../base'
import { LLM } from '../../llm'

export class ParietalLobe extends Agent {
  constructor(llm: LLM) {
    super('parietal', llm)
  }

  async process(input: any, context: AgentContext = {}): Promise<any> {
    return this.llm.chat(input, context, context.signal)
  }
}
