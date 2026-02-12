import { Agent, AgentContext } from './base'
import { LLM } from '../llm'

export class TemporalLobe extends Agent {
  constructor(llm: LLM) {
    super('TemporalLobe', llm)
  }

  async process(input: string, context: AgentContext = {}): Promise<any> {
    // For now, this agent acts as a retriever.
    // In the future, it will handle vector database lookups for long-term memory.

    // Returns the context enriched with memory-related information
    return {
      history: context.history,
      skills: context.skills
    }
  }
}
