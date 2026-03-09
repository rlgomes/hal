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
  const stream = await brainstem.process('execute the command `sleep 3` using the execute_background_command tool', {})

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
  const argStr = typeof commandArg === 'string' ? commandArg : JSON.stringify(commandArg)
  if (!argStr.includes('description')) {
    expect(argStr).toMatch(/sleep 3/)
  }
}, 30000)

test('Brainstem lists active background tasks', async () => {
  const brainstem = new Brainstem(llm)

  await brainstem.executeBackground('sleep 5')
  const stream = await brainstem.process('call the list_background_tasks tool to see what is running', {})

  let hasListBackgroundTasksCommand = false

  for await (const chunk of stream) {
    if (chunk.tool_calls && chunk.tool_calls.length > 0) {
      for (const call of chunk.tool_calls) {
        if (call.name === 'list_background_tasks') {
          hasListBackgroundTasksCommand = true
        }
      }
    }
  }

  expect(hasListBackgroundTasksCommand).toBe(true)
}, 30000)
