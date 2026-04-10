import { Agent, type IterableAIStream } from '../base'
import { type ChatContext } from '../../llm'
import { LLM } from '../../llm'

export class Occipital extends Agent {
  constructor(llm: LLM) {
    super('occipital', llm)
  }

  async process(input: string, context: ChatContext = {}): Promise<IterableAIStream> {
    // This agent will handle image inputs.
    // For now, it just passes through, but structure is here for multi-modal logic.
    throw new Error('Visual processing not yet fully implemented.')
  }
}
