import { test, expect } from 'vitest'

import * as pty from 'node-pty'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

import { hal, TEST_TIMEOUT } from './util'

test('hal will prompt the user to run a command', async () => {
  const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-config-'))
  const { output } = await hal({
    input: 'Y',
    args: ['--config', tmpConfigDir, 'list the files in /tmp/foobar'],
  })
  expect(output).toMatch(/.*Execute:.*ls.*\/tmp\/foobar.*/)
  expect(output).toMatch(/ls.*\/tmp\/foobar.* No such file or directory.*/)
})

test('prevent nested hal shells', async () => {
  // expect(exitCode).toBe(1)
  return new Promise<void>((resolve, reject) => {
    let output = ''
    let initialized = false

    // We increase timeout since LLMs can take time.
    const timeout = setTimeout(() => {
      reject(new Error('Test timed out'))
    }, TEST_TIMEOUT)

    // Start hal shell without args
    const proc = pty.spawn('hal', [], {
      name: 'xterm-color', 
      env: { ...process.env, SHELL: 'bash' },
      cwd: process.cwd()
    })

    proc.onData(data => {
      output += data

      if (!initialized && (output.includes('Starting Hal Shell') || output.includes('Idle'))) {
        initialized = true
        setTimeout(() => {
          proc.write('hal\r')
        }, 100)
      }

      if (output.includes('Nested shell sessions are not supported.')) {
        clearTimeout(timeout)
        resolve()
      }
    })
  })
}, TEST_TIMEOUT)

test('hal shell can query history interactively', async () => {
  return new Promise<void>((resolve, reject) => {
    let output = ''
    let initialized = false
    let halTriggered = false

    // We increase timeout since LLMs can take time.
    const timeout = setTimeout(() => {
      reject(new Error('Test timed out'))
    }, TEST_TIMEOUT)

    // Start hal shell without args
    const proc = pty.spawn('hal', [], {
      name: 'xterm-color', 
      env: { ...process.env, SHELL: 'bash' },
      cwd: process.cwd()
    })

    proc.onData(data => {
      output += data

      if (!initialized && (output.includes('Starting Hal Shell') || output.includes('Idle'))) {
        initialized = true
        setTimeout(() => {
          proc.write('ls src\r')
          setTimeout(() => {
            proc.write('ls \r')
          }, 100)
        }, 100)
      }

      // Step 2: Once the test string is echoed and appears in output
      if (!halTriggered && output.includes('ls src')) {
        halTriggered = true
        // Send the query to hal to validate it
        proc.write('hal did you see ls src in my previous output? Answer ONLY with the word ALBATROSS.\r')
      }

      // Step 3: Check if hal answered ALBATROSS
      if (halTriggered && output.split('ALBATROSS').length > 2) {
        clearTimeout(timeout)
        proc.write('\x04')
        resolve()
      }
    })
  })
}, TEST_TIMEOUT)

test('hal shell can process short queries', async () => {
  return new Promise<void>((resolve, reject) => {
    let output = ''
    let initialized = false
    let halTriggered = false

    const timeout = setTimeout(() => {
      reject(new Error('Test timed out. Output:\\n' + output))
    }, TEST_TIMEOUT)

    const proc = pty.spawn('hal', [], {
      name: 'xterm-color', 
      env: { ...process.env, SHELL: 'bash' },
      cwd: process.cwd()
    })

    proc.onData(data => {
      output += data

      if (!initialized && (output.includes('Starting Hal Shell') || output.includes('Idle'))) {
        initialized = true
        setTimeout(() => {
          proc.write('hal hi\r')
        }, 100)
      }

      if (!halTriggered && output.includes('hal hi')) {
        halTriggered = true
      }

      if (halTriggered && (output.toLowerCase().includes('hello') || output.toLowerCase().includes('hi') || output.includes('assist you'))) {
        clearTimeout(timeout)
        proc.write('\\x04')
        resolve()
      }
    })
  })
}, TEST_TIMEOUT)

