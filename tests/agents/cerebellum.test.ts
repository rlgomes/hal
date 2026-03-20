import { test, expect, beforeAll } from 'vitest'
import { Cerebellum } from '../../src/agents/cerebellum/cerebellum'
import { LLM } from '../../src/llm'
import { findToolCommands } from './util'

const llm = new LLM({
  agentName: 'cerebellum'
})

beforeAll(async () => {
  await llm.preload()
}, 120000)

test('Cerebellum returns execute_command tool when prompted correctly', async () => {
  const cerebellum = new Cerebellum(llm)
  const stream = await cerebellum.process('list the files in /tmp')
  const tools = await findToolCommands(stream) 

  expect(tools.length).toBe(1)
  expect(tools[0].name).toBe('execute_command')
  expect(tools[0].args?.command).toMatch(/.*ls\b.*\/tmp\b/)
}, 30000)

