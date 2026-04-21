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
      streamBuffer += text

      if (options.showThinking) {
        yield { type: 'content', value: text }
        continue
      }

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
            // Still yield conversational text before a think block if we aren't showing thinking? 
            // Actually, if we want to support tool call fallbacks, we should probably buffer everything.
            // But let's at least handle the think block exclusion.
            isThinking = true
            streamBuffer = streamBuffer.substring(startIdx + '<think>'.length)
          } else {
            // Check for potential start of think block
            const possibleMatch = streamBuffer.lastIndexOf('<')
            if (possibleMatch !== -1 && '<think>'.startsWith(streamBuffer.substring(possibleMatch))) {
              break
            }
            // We are NOT showing thinking, so we buffer the text to check for tool calls at the end.
            // If we want to support streaming conversational text, we'd need to be more complex.
            // For now, let's buffer the whole thing to make the fallback reliable.
            break 
          }
        }
      }
      continue
    }

    buffer += content as string
    if (buffer) {
      if (options.showThinking) {
        yield { type: 'content', value: buffer }
      } else {
        streamBuffer += buffer
      }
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
    
    let finalContent = streamBuffer
    if (!options.showThinking && finalContent.length > 0 && !isThinking) {
      // Fallback: Check if the content is a raw JSON tool call
      const jsonMatch = finalContent.match(/\{[\s\S]*\}/)
      if (jsonMatch) {
        try {
          const contentCandidate = jsonMatch[0]
          const parsed = JSON.parse(contentCandidate)
          if (parsed.name && (parsed.args || parsed.arguments)) {
            yield { 
               type: 'tool_call', 
               name: parsed.name, 
               args: JSON.stringify(parsed.args || parsed.arguments) 
            }
            return
          }
        } catch {
          // Not valid JSON or doesn't match tool call schema, treat as content
        }
      }
      yield { type: 'content', value: finalContent }
    }
  }
}
