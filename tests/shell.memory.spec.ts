import { test, expect } from 'vitest'

import * as pty from 'node-pty'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

import { jarvis, TEST_TIMEOUT } from './util'

test('jarvis can remember and recall information using config between sessions', async () => {
  const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-test-memory-'))
  await jarvis({
    args: ['--config', tmpConfigDir, 'remember my name is foobar'],
  })

  const remembered = await jarvis({
    args: ['--config', tmpConfigDir, 'what is my name?'],
  })

  expect(remembered.output).toMatch(/.*foobar.*/i)
  fs.rmSync(tmpConfigDir, { recursive: true, force: true })
}, TEST_TIMEOUT)

test('jarvis can remember and recall information using config within the same session', async () => {
  return new Promise<void>((resolve, reject) => {
    let output = ''
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-memory-test'))

    const timeout = setTimeout(() => {
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      console.error('Test Output at Timeout:\n', output)
      reject(new Error('Test timed out'))
    }, TEST_TIMEOUT)

    const proc = pty.spawn('jarvis', ['--config', tmpConfigDir], {
      name: 'xterm-color',
      env: { ...process.env, SHELL: 'bash' },
      cwd: process.cwd()
    })

    let initialized = false
    let prompted = false
    proc.onData(data => {
      output += data

      if (!initialized && (output.includes('Starting Jarvis Shell') || output.includes('Idle'))) {
        initialized = true
        setTimeout(() => {
          proc.write('jarvis remember my name is foobar\r')
        }, 100)
      }

      if (initialized && !prompted && output.includes('Memory updated')) {
        prompted = true
        setTimeout(() => {
          proc.write('jarvis what is my name\r')
        }, 100)
      }

      const secondQueryIdx = output.indexOf('what is my name')
      if (secondQueryIdx !== -1 && /foobar/i.test(output.slice(secondQueryIdx + 'what is my name'.length))) {
        clearTimeout(timeout)
        proc.write('\x04')
        fs.rmSync(tmpConfigDir, { recursive: true, force: true })
        resolve()
      }
    })
  })
}, TEST_TIMEOUT)
