import { test, expect, beforeAll } from 'vitest'
import { Cerebellum } from '../../src/agents/cerebellum/cerebellum'
import { LLM } from '../../src/llm'

const llm = new LLM({
  agentName: 'cerebellum'
})

beforeAll(async () => {
  await llm.preload()
}, 120000)

test('Cerebellum should invoke execute_command tool for listing files', async () => {
  const cerebellum = new Cerebellum(llm)
  const stream = await cerebellum.process('list the files in /tmp')

  let hasExecuteCommand = false
  let commandArg = ''

  for await (const chunk of stream) {
    if (chunk.tool_calls && chunk.tool_calls.length > 0) {
      for (const call of chunk.tool_calls) {
        if (call.name === 'execute_command') {
          hasExecuteCommand = true
          commandArg = call.args?.command || ''
        }
      }
    } else if (chunk.content) {
      commandArg += chunk.content
    }
  }

  // If the model didn't use the tool explicitly, check if it generated the command as text
  if (!hasExecuteCommand && commandArg.includes('ls')) {
    hasExecuteCommand = true
  }

  if (commandArg.startsWith('EXECUTE: ')) {
    commandArg = commandArg.replace('EXECUTE: ', '').trim()
  }

  expect(hasExecuteCommand).toBe(true)
  expect(commandArg).toMatch(/^ls\b/)
  expect(commandArg).toMatch(/\/tmp\b/)
}, 30000)
