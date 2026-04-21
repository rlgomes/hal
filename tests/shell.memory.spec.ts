import { test, expect } from 'vitest'

import * as pty from 'node-pty'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

import { jarvis } from './util'

test('jarvis can remember and recall information using config between sessions', async () => {
  const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-test-memory-'))

  const remember =await jarvis({
    args: ['--config', tmpConfigDir, 'remember my name is foobar'],
  })
  console.log(`remember output: ${remember.output}`)

  const remembered = await jarvis({
    args: ['--config', tmpConfigDir, 'what is my name?'],
  })
  console.log(`remembered output: ${remembered.output}`)

  expect(remembered.output).toMatch(/.*foobar.*/i)
  fs.rmSync(tmpConfigDir, { recursive: true, force: true })
}, 60000)

test.skip('jarvis can remember and recall information using config within the same session', async () => {
  return new Promise<void>((resolve, reject) => {
    let output = ''
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-memory-test'))

    const timeout = setTimeout(() => {
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      reject(new Error('Test timed out'))
    }, 45000)

    const proc = pty.spawn('jarvis', ['--config', tmpConfigDir], {
      name: 'xterm-color', 
      env: { ...process.env, SHELL: 'bash' },
      cwd: process.cwd()
    })

    let prompted = false

    proc.onData(data => {
      output += data

      if (!prompted && output.includes('[MemoryManager] store called with')) {
        prompted = true
        proc.write('jarvis what is my name?\r')
      }

      if (output.toLowerCase().includes('your name is foobar')) {
        clearTimeout(timeout)
        proc.write('\x04')
        fs.rmSync(tmpConfigDir, { recursive: true, force: true })
        resolve()
      }
    })

    proc.write('jarvis remember my name is Foobar\r')
  })
}, 60000)
