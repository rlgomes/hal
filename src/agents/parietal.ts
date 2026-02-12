import { Agent, AgentContext } from './base'
import { LLM } from '../llm'

export class ParietalLobe extends Agent {
  constructor(llm: LLM) {
    super('ParietalLobe', llm)
  }

  async process(input: any, context: AgentContext = {}): Promise<any> {
    // Gathers additional context from the environment
    return {
      cwd: process.cwd(),
      env: process.env,
      // potential file system reading here
    }
  }
}
