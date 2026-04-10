import { Agent, type IterableAIStream } from '../base'
import { type ChatContext } from '../../llm'
import { LLM } from '../../llm'

export class Parietal extends Agent {
  constructor(llm: LLM) {
    super('parietal', llm)
  }

  async process(input: string, context: ChatContext = {}): Promise<IterableAIStream> {
    return this.llm.chat(input, context)
  }
}
