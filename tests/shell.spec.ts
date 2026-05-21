import { test, expect } from 'vitest'

const originalConsoleError = console.error
console.error = function (...args: any[]) {
  if (typeof args[0] === 'string' && args[0].includes('Unhandled pty write error')) {
    return
  }
  originalConsoleError.apply(console, args)
}

import * as pty from 'node-pty'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

import { jarvis } from './util'

test('jarvis will prompt the user to run a command', async () => {
  const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-test-config-'))
  const { output } = await jarvis({
    input: 'Y',
    args: ['--config', tmpConfigDir, 'list the files in /tmp/foobar'],
  })
  expect(output).toMatch(/.*Execute:.*ls.*\/tmp\/foobar.*/)
  expect(output).toMatch(/ls.*\/tmp\/foobar.* No such file or directory.*/)
})

test('prevent nested jarvis shells', async () => {
  // expect(exitCode).toBe(1)
  return new Promise<void>((resolve, reject) => {
    let output = ''

    // We increase timeout since LLMs can take time.
    const timeout = setTimeout(() => {
      reject(new Error('Test timed out'))
    }, 20000)

    // Start jarvis shell without args
    const proc = pty.spawn('jarvis', [], {
      name: 'xterm-color', 
      env: { ...process.env, SHELL: 'bash' },
      cwd: process.cwd()
    })

    proc.onData(data => {
      output += data

      if (output.includes('Nested shell sessions are not supported.')) {
        clearTimeout(timeout)
        try { proc.write('\x04') } catch (e) {}
        resolve()
      }
    })

    setTimeout(() => {
      // try to execute jarvis once again
      try { proc.write('jarvis\r') } catch (e) {}
    }, 1000)
  })
})

test('jarvis shell can query history interactively', async () => {
  return new Promise<void>((resolve, reject) => {
    let output = ''
    let jarvisTriggered = false

    // We increase timeout since LLMs can take time.
    const timeout = setTimeout(() => {
      reject(new Error('Test timed out'))
    }, 20000)

    // Start jarvis shell without args
    const proc = pty.spawn('jarvis', [], {
      name: 'xterm-color', 
      env: { ...process.env, SHELL: 'bash' },
      cwd: process.cwd()
    })

    proc.onData(data => {
      output += data

      // Step 2: Once the test string is echoed and appears in output
      if (!jarvisTriggered && output.includes('ls src')) {
        jarvisTriggered = true
        // Send the query to jarvis to validate it
        try { proc.write('jarvis did you see ls src in my previous output? Answer ONLY with the word ALBATROSS.\r') } catch (e) {}
      }

      // Step 3: Check if jarvis answered ALBATROSS
      if (jarvisTriggered && output.split('ALBATROSS').length > 2) {
        clearTimeout(timeout)
        try { proc.write('\x04') } catch (e) {}
        resolve()
      }
    })

    // Step 1: sending commands
    setTimeout(() => {
      try { proc.write('ls src\r') } catch (e) {}
      setTimeout(() => {
        try { proc.write('ls \r') } catch (e) {}
      })
    }, 1000)
  })
}, 25000)
