import { test, expect, beforeAll } from 'vitest'
import { Brainstem } from '../../src/agents/brainstem/brainstem'
import { LLM } from '../../src/llm'
import { findToolCommands } from './util'

const llm = new LLM({
  agentName: 'brainstem'
})

import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'

beforeAll(async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-brainstem-'))
  process.env.JARVIS_CONFIG = tmpDir
  await llm.preload()
}, 120000)

test('Brainstem handles tasks correctly', async () => {
  const brainstem = new Brainstem(llm)
  const stream = await brainstem.process('execute the command `sleep 3`', {})
  const tools = await findToolCommands(stream)

  expect(tools.length).toBe(1)
  expect(tools[0].name).toBe('execute_background_commands')
  expect(tools[0].args?.commands[0].command).toMatch('sleep 3')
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
  expect(tools[0].name).toBe('execute_background_commands')
  // XXX: could use a better validation
  expect(tools[0].args?.commands[0].command).toContain('/tmp/current_date.log')
}, 30000)

test('Brainstem can generate multiple tasks with interval information', async () => {
  const brainstem = new Brainstem(llm)
  const stream = await brainstem.process(`
    - write the current date to the file /tmp/current_date.log every 30s
    - list running processes to /tmp/top_processes.log every 5 minutes
  `, {})
  const tools = await findToolCommands(stream)

  expect(tools[0].name).toBe('execute_background_commands')
  expect(tools[0].args.commands[0].command).toContain('/tmp/current_date.log')
  expect(tools[0].args.commands[0].intervalMs).toBe(30000)
  expect(tools[1].args.commands[0].command).toContain('/tmp/top_processes.log')
  expect(tools[1].args.commands[0].intervalMs).toBe(300000)
}, 30000)

