import { BrainResponse } from './brain'

export interface ParseOptions {
  showThinking: boolean
}

export type ParsedResponse = BrainResponse | { type: 'tool_call', name: string, args: string }

export async function* parseLLMStream(
  stream: AsyncIterableIterator<any>,
  options: ParseOptions
): AsyncGenerator<ParsedResponse> {
  let buffer = ''
  let isExecution = false
  let isStreaming = false
  const toolCalls: Record<number, { name: string; args: string }> = {}

  let isThinking = false
  let streamBuffer = ''

  for await (const chunk of stream) {
    if (chunk.tool_call_chunks && chunk.tool_call_chunks.length > 0) {
      isExecution = true
      isStreaming = false
      for (const tc of chunk.tool_call_chunks) {
        const index = tc.index || 0
        if (!toolCalls[index]) {
          toolCalls[index] = { name: '', args: '' }
        }
        if (tc.name) toolCalls[index].name += tc.name
        if (tc.args) toolCalls[index].args += tc.args
      }
      continue
    }

    const content = typeof chunk.content === 'string' ? chunk.content : (chunk.text || '')

    if (isStreaming) {
      if (!content) continue

      const text = content as string
      if (options.showThinking) {
        yield { type: 'content', value: text }
        continue
      }

      streamBuffer += text
      while (streamBuffer.length > 0) {
        if (isThinking) {
          const endIdx = streamBuffer.indexOf('</think>')
          if (endIdx !== -1) {
            isThinking = false
            streamBuffer = streamBuffer.substring(endIdx + '</think>'.length)
          } else {
            const possibleMatch = streamBuffer.lastIndexOf('<')
            if (possibleMatch !== -1 && '</think>'.startsWith(streamBuffer.substring(possibleMatch))) {
              break
            }
            if (possibleMatch !== -1) {
              streamBuffer = streamBuffer.substring(possibleMatch)
            } else {
              streamBuffer = ''
            }
            break
          }
        } else {
          const startIdx = streamBuffer.indexOf('<think>')
          if (startIdx !== -1) {
            const yieldText = streamBuffer.substring(0, startIdx)
            if (yieldText) yield { type: 'content', value: yieldText }
            isThinking = true
            streamBuffer = streamBuffer.substring(startIdx + '<think>'.length)
          } else {
            const possibleMatch = streamBuffer.lastIndexOf('<')
            if (possibleMatch !== -1 && '<think>'.startsWith(streamBuffer.substring(possibleMatch))) {
              const yieldText = streamBuffer.substring(0, possibleMatch)
              if (yieldText) yield { type: 'content', value: yieldText }
              streamBuffer = streamBuffer.substring(possibleMatch)
              break
            }
            yield { type: 'content', value: streamBuffer }
            streamBuffer = ''
            break
          }
        }
      }
      continue
    }

    buffer += content as string
    if (buffer) {
      yield { type: 'content', value: buffer }
      buffer = ''
    }
    isStreaming = true
  }

  if (isExecution) {
    for (const idx of Object.keys(toolCalls)) {
      const tc = toolCalls[parseInt(idx, 10)]
      yield { type: 'tool_call', name: tc.name, args: tc.args }
    }
  } else {
    if (!isStreaming && buffer.length > 0) {
      yield { type: 'content', value: buffer }
    }
    if (!options.showThinking && streamBuffer.length > 0 && !isThinking) {
      yield { type: 'content', value: streamBuffer }
    }
  }
}
