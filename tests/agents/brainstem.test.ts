import { test, expect, beforeAll } from 'vitest'
import { Brainstem } from '../../src/agents/brainstem/brainstem'
import { LLM } from '../../src/llm'

const llm = new LLM({
  agentName: 'brainstem'
})

beforeAll(async () => {
  await llm.preload()
}, 120000)

test('Brainstem handles background tasks correctly', async () => {
  const brainstem = new Brainstem(llm)
  const stream = await brainstem.process('run sleep 3 in the background')

  let hasExecuteBackgroundCommand = false
  let commandArg = ''

  for await (const chunk of stream) {
    if (chunk.tool_calls && chunk.tool_calls.length > 0) {
      for (const call of chunk.tool_calls) {
        if (call.name === 'execute_background_command') {
          hasExecuteBackgroundCommand = true
          commandArg = call.args?.command || ''
        }
      }
    }
  }

  expect(hasExecuteBackgroundCommand).toBe(true)
  expect(commandArg).toMatch(/sleep 3/)
}, 30000)
