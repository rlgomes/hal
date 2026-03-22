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
    // EOF to close the stdin
    proc.write('\x04')

    let output = ''
    proc.onData((data) => {
      output += data
    })

    proc.onExit(({ exitCode }) => {
      resolve({ output, exitCode })
    })
  })
}

test('jarvis will prompt the user to run a command', async () => {
  const { output } = await jarvis({
    input: 'Y',
    args: ['list the files in /tmp/foobar'],
  })
  expect(output).toMatch(/.*Execute:.*ls.*\/tmp\/foobar.*/)
  expect(output).toMatch(/ls: cannot access '\/tmp\/foobar': No such file or directory/)
})

test.skip('prevent nested jarvis shells', async () => {
  const { output, exitCode } = await jarvis({})
  expect(output).toEqual('Error: Nested Jarvis shell sessions are not supported.\n')
  expect(exitCode).toBe(1)
})
