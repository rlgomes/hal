import { LLM } from '../llm'

export interface AgentContext {
  history?: string;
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

  abstract process(input: any, context?: AgentContext): Promise<any>
}
