import { test, expect } from 'vitest'
import * as pty from 'node-pty'

async function jarvis({
  args = [],
  input = '',
  env = process.env
}): Promise<{ output: string, exitCode: number }> {
  return new Promise((resolve) => {
    const proc = pty.spawn('jarvis', args, { name: 'xterm-color', env })

    proc.write(input)

    let output = ''
    proc.onData((data) => {
      output += data
    })

    proc.onExit(({ exitCode }) => {
      resolve({ output, exitCode })
    })
  })
}

test('jarvis outputs raw command when prompted within a shell', async () => {
  const { output } = await jarvis({
    args: ['list all files in /tmp'],
    input: 'Y'
  })
  console.log(output)
  expect(output).toMatch(/.*ls.*/)
})

test.skip('prevent nested jarvis shells', async () => {
  const { output, exitCode } = await jarvis({})
  expect(output).toEqual('Error: Nested Jarvis shell sessions are not supported.\n')
  expect(exitCode).toBe(1)
})
