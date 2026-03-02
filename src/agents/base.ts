import { LLM } from '../llm'

export interface AgentContext {
  [key: string]: any;
}

export interface AgentInput {
  role: string;
  content: string;
}

export abstract class Agent {
  protected llm: LLM
  public name: string

  constructor(name: string, llm: LLM) {
    this.name = name
    this.llm = llm
  }

  async preload(): Promise<void> {
    await this.llm.preload()
  }

  abstract process(input: any, context?: AgentContext): Promise<any>
}
