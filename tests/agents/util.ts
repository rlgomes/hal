import { ToolCall } from '@langchain/core/messages'

import { type IterableAIStream } from '../../src/agents/base'

export async function findToolCommands(stream: IterableAIStream): Promise<ToolCall[]> {
  const tools = []

  for await (const chunk of stream) {
    if (chunk.tool_calls) {
      for (const call of chunk.tool_calls) {
        tools.push(call)
      }
    }
  }

  return tools
}
