import { test, expect } from '@jest/globals'
import { askLLM } from '../src/llm.js'

test('llm.askLLM should return a stream from local Ollama', async () => {
  const stream = await askLLM(
    'What is 2 + 2 ? Respond with just the number.', {
      provider: 'ollama',
      model: 'qwen3:1.7b'
    })

  let fullResponse = ""
  for await (const chunk of stream) {
    if (typeof chunk === 'string') {
      fullResponse += chunk
    } else if (chunk.content) {
      fullResponse += chunk.content
    }
  }

  expect(fullResponse.length).toBeGreaterThan(0)
  expect(fullResponse).toMatch(/4/)
}, 30000)
