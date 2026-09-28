import { test, expect } from 'vitest'

import * as pty from 'node-pty'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

import { hal, TEST_TIMEOUT } from './util'

test('hal can remember and recall information using config between sessions', async () => {
  const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-memory-'))
  await hal({
    args: ['--config', tmpConfigDir, 'remember my name is foobar'],
  })

  const remembered = await hal({
    args: ['--config', tmpConfigDir, 'what is my name?'],
  })

  expect(remembered.output).toMatch(/.*foobar.*/i)
  fs.rmSync(tmpConfigDir, { recursive: true, force: true })
}, TEST_TIMEOUT)

test('hal can remember and recall information using config within the same session', async () => {
  return new Promise<void>((resolve, reject) => {
    let output = ''
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-memory-test'))

    const timeout = setTimeout(() => {
      proc.kill()
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      reject(new Error('Test timed out'))
    }, TEST_TIMEOUT)

    const proc = pty.spawn('hal', ['--config', tmpConfigDir], {
      name: 'xterm-color',
      env: { ...process.env, SHELL: 'bash' },
      cwd: process.cwd()
    })

    let initialized = false
    let prompted = false
    proc.onData(data => {
      output += data

      if (!initialized && (output.includes('Starting Hal Shell') || output.includes('Idle'))) {
        initialized = true
        setTimeout(() => {
          proc.write('hal remember my name is foobar\r')
        }, 100)
      }

      if (initialized && !prompted && output.includes('Memory updated')) {
        prompted = true
        setTimeout(() => {
          proc.write('hal what is my name\r')
        }, 100)
      }

      const secondQueryIdx = output.indexOf('what is my name')
      if (secondQueryIdx !== -1 && /foobar/i.test(output.slice(secondQueryIdx + 'what is my name'.length))) {
        clearTimeout(timeout)
        proc.kill()
        setTimeout(() => {
          fs.rmSync(tmpConfigDir, { recursive: true, force: true })
          resolve()
        }, 100)
      }
    })
  })
}, TEST_TIMEOUT)
