import { Agent, AgentContext } from './base'
import { LLM } from '../llm'

export class Brainstem extends Agent {
  constructor(llm: LLM) {
    super('brainstem', llm)
  }

  async process(input: any, context: AgentContext = {}): Promise<any> {
    // Handles background tasks, health checks
    return {
      status: 'online',
      uptime: process.uptime()
    }
  }
}
