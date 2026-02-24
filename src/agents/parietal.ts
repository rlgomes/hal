import { Agent, AgentContext } from './base'
import { LLM } from '../llm'

export class ParietalLobe extends Agent {
  constructor(llm: LLM) {
    super('parietal', llm)
  }

  async process(input: any, context: AgentContext = {}): Promise<any> {
    const systemPrompt = "You are the Parietal Lobe, responsible for sensory input and context gathering. Answer the user's request based on the provided context."
    return this.llm.chat(input, { ...context, systemPrompt }, context.signal)
  }
}
