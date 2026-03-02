import { Agent, AgentContext } from '../base'
import { LLM } from '../../llm'

export class OccipitalLobe extends Agent {
  constructor(llm: LLM) {
    super('occipital', llm)
  }

  async process(input: any, context: AgentContext = {}): Promise<any> {
    // This agent will handle image inputs.
    // For now, it just passes through, but structure is here for multi-modal logic.
    throw new Error('Visual processing not yet fully implemented.')
  }
}
