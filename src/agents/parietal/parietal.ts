import { Agent, AgentContext, type IterableAIStream } from '../base'
import { LLM } from '../../llm'

export class ParietalLobe extends Agent {
  constructor(llm: LLM) {
    super('parietal', llm)
  }

  async process(input: string, context: AgentContext = {}): Promise<IterableAIStream> {
    return this.llm.chat(input, context)
  }
}
