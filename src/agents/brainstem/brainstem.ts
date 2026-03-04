import { Agent, AgentContext } from '../base'
import { LLM } from '../../llm'

export class BrainStem extends Agent {
  constructor(llm: LLM) {
    super('brainstem', llm)
  }

  async process(input: string, context: AgentContext = {}): Promise<any> {
    return this.llm.chat(input, context, context.signal)
  }
}
