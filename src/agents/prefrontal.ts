import { Agent, AgentContext } from './base'
import { LLM } from '../llm'
import { Cerebellum } from './cerebellum'

export class PrefrontalCortex extends Agent {
  constructor(llm: LLM) {
    super('PrefrontalCortex', llm)
  }

  async process(input: string, context: AgentContext = {}): Promise<any> {
    // 1. Analyze intent - simple heuristic for now, can be LLM-based later
    // If input looks like a direct command request or technical question, route to Cerebellum
    // For now, we'll use the Cerebellum for everything as it replaces the old main loop

    // In a full implementation, this would use an LLM call to classify the intent:
    // const intent = await this.classifyIntent(input);

    // For now, direct everything to Cerebellum but keep the architecture ready
    const cerebellum = new Cerebellum(this.llm)
    return cerebellum.process(input, context)
  }
}
