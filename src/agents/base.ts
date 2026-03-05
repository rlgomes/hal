import { AIMessageChunk } from '@langchain/core/messages'
import { IterableReadableStream } from '@langchain/core/utils/stream'

import { LLM, type ChatContext } from '../llm'

export interface AgentInput {
  role: string;
  content: string;
}

export type IterableAIStream= IterableReadableStream<AIMessageChunk>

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

  abstract process(input: string, context?: ChatContext): Promise<IterableAIStream>
}
