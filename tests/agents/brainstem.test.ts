import { test, expect, beforeAll } from 'vitest'
import { Brainstem } from '../../src/agents/brainstem/brainstem'
import { LLM } from '../../src/llm'
import { findToolCommands } from './util'

const llm = new LLM({
  agentName: 'brainstem'
})

beforeAll(async () => {
  await llm.preload()
}, 120000)

test('Brainstem handles background tasks correctly', async () => {
  const brainstem = new Brainstem(llm)
  const stream = await brainstem.process('execute the command `sleep 3` using the execute_background_command tool', {})
  const tools = await findToolCommands(stream)

  expect(tools.length).toBe(1)
  expect(tools[0].name).toBe('execute_background_command')
  expect(tools[0].args?.command).toMatch('sleep 3')
}, 30000)

test('Brainstem lists active background tasks', async () => {
  const brainstem = new Brainstem(llm)

  await brainstem.executeBackground('sleep 5')
  const stream = await brainstem.process('call the list_background_tasks tool to see what is running', {})
  const tools = await findToolCommands(stream)

  expect(tools.length).toBe(1)
  expect(tools[0].name).toBe('list_background_tasks')
}, 30000)

test('Brainstem can generate a task with interval information', async () => {
  const brainstem = new Brainstem(llm)
  const stream = await brainstem.process(`
    - write the current date to the file /tmp/current_date.log every 30s
  `, {})
  const tools = await findToolCommands(stream)

  expect(tools.length).toBe(1)
  expect(tools[0].name).toBe('execute_background_command')
  expect(tools[0].args?.command).toMatch('echo $(date) > /tmp/current_date.log')
}, 30000)

test('Brainstem can generate multiple tasks with interval information', async () => {
  const brainstem = new Brainstem(llm)
  const stream = await brainstem.process(`
    - write the current date to the file /tmp/current_date.log every 30s
    - list running processes to /tmp/top_processes.log every 5 minutes
  `, {})
  const tools = await findToolCommands(stream)

  console.log(JSON.stringify(tools))

  expect(tools.length).toBe(2)
  const commands = tools.map((t: any) => t.args?.command)
  expect(commands.some((c: string) => c.includes('/tmp/current_date.log'))).toBe(true)
  expect(commands.some((c: string) => c.includes('/tmp/top_processes.log'))).toBe(true)
}, 30000)

