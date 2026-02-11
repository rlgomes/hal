import { test, expect } from 'vitest'
import { spawnSync } from 'child_process'

test('jarvis outputs raw command when prompted within a shell', async () => {
  const processResult = spawnSync('jarvis', ['list all files in /tmp'], {
    env: { ...process.env, JARVIS_SHELL: 'true' },
    stdio: ['pipe', 'pipe', 'pipe']
  })
  const stdout = processResult.stdout.toString()
  expect(stdout).toEqual('ls /tmp\n')
}, 60000)

test('prevent nested jarvis shells', async () => {
  const processResult = spawnSync('jarvis', [], {
    env: { ...process.env, JARVIS_SHELL: 'true' },
    stdio: ['pipe', 'pipe', 'pipe']
  })
  const stderr = processResult.stderr.toString()
  expect(stderr).toEqual('Error: Nested Jarvis shell sessions are not supported.\n')
  expect(processResult.status).toBe(1)
}, 10000)
