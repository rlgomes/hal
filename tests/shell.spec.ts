import { test, expect } from 'vitest'

import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

import { hal, spawnHal, TEST_TIMEOUT } from './util'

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
    const proc = spawnHal([], {
      env: { SHELL: 'bash' }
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
    const proc = spawnHal([], {
      env: { SHELL: 'bash' }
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

test('hal shell can process short queries and records them in shell history', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-short-'))
    let output = ''
    let initialized = false
    let halTriggered = false
    let historyChecked = false

    const timeout = setTimeout(() => {
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      reject(new Error('Test timed out. Output:\\n' + output))
    }, TEST_TIMEOUT)

    const proc = spawnHal(['--config', tmpConfigDir], {
      env: { SHELL: 'bash' }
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

      const afterHalHi = halTriggered ? output.slice(output.indexOf('hal hi') + 'hal hi'.length) : ''
      if (halTriggered && !historyChecked && /\bhello\b|\bhi\b|assist|help/i.test(afterHalHi)) {
        historyChecked = true
        setTimeout(() => {
          proc.write('history | tail -n 5 && echo "SHELL_HISTORY_""DONE"\r')
        }, 100)
      }

      if (historyChecked && output.includes('SHELL_HISTORY_DONE')) {
        clearTimeout(timeout)
        proc.write('\x04')
        try {
          const afterCheck = output.slice(output.indexOf('history | tail -n 5'))
          expect(afterCheck).toContain('hal hi')

          const dateStr = new Date().toISOString().split('T')[0]
          const historyFile = path.join(tmpConfigDir, 'history', dateStr, 'history.json')
          expect(fs.existsSync(historyFile)).toBe(true)
          const historyContent = fs.readFileSync(historyFile, 'utf8')
          expect(historyContent).toContain('hal hi')

          fs.rmSync(tmpConfigDir, { recursive: true, force: true })
          resolve()
        } catch (err) {
          fs.rmSync(tmpConfigDir, { recursive: true, force: true })
          reject(err)
        }
      }
    })
  })
}, TEST_TIMEOUT)


