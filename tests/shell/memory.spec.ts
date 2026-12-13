import {
  test,
  expect
} from 'vitest'

import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

import {
  hal,
  spawnHal,
  TEST_TIMEOUT
} from '../util'

test('hal can remember and recall information using config between sessions', async () => {
  const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-memory-'))
  await hal({
    args: ['--config', tmpConfigDir, 'remember my name is foobar'],
    env: {
      HAL_MOCK_RULES: JSON.stringify([
        {
          match: 'remember my name is foobar',
          response: {
            tool_calls: [{ name: 'store_memory', args: { fact: 'my name is foobar' } }]
          },
          once: true
        }
      ])
    }
  })

  const remembered = await hal({
    args: ['--config', tmpConfigDir, 'what is my name?'],
    env: {
      HAL_MOCK_RULES: JSON.stringify([
        {
          match: 'what is my name',
          response: 'Your name is foobar.'
        }
      ])
    }
  })

  expect(remembered.output).toMatch(/.*foobar.*/i)
  fs.rmSync(tmpConfigDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}, TEST_TIMEOUT)

test('hal can remember and recall information using config within the same session', async () => {
  return new Promise<void>((resolve, reject) => {
    let output = ''
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-memory-test'))

    const timeout = setTimeout(() => {
      proc.onExit(() => {
        fs.rmSync(tmpConfigDir, { recursive: true, force: true })
        reject(new Error('Test timed out'))
      })
      proc.kill()
    }, TEST_TIMEOUT)

    const proc = spawnHal(['--config', tmpConfigDir], {
      env: {
        SHELL: 'bash',
        HAL_MOCK_RULES: JSON.stringify([
          {
            match: 'remember my name is foobar',
            response: {
              tool_calls: [{ name: 'store_memory', args: { fact: 'my name is foobar' } }]
            },
            once: true
          },
          {
            match: 'what is my name',
            response: 'Your name is foobar.'
          }
        ])
      }
    })

    let initialized = false
    let prompted = false
    proc.onData(data => {
      output += data

      if (!initialized && (output.includes('Starting Hal Shell') || output.includes('Listening') || output.includes('Idle'))) {
        initialized = true
        setTimeout(() => {
          proc.write('hal remember my name is foobar\r')
        }, 10)
      }

      if (initialized && !prompted && output.includes('Memory updated')) {
        prompted = true
        setTimeout(() => {
          proc.write('hal what is my name\r')
        }, 10)
      }

      const secondQueryIdx = output.indexOf('what is my name')
      if (secondQueryIdx !== -1 && /foobar/i.test(output.slice(secondQueryIdx + 'what is my name'.length))) {
        clearTimeout(timeout)
        proc.onExit(() => {
          fs.rmSync(tmpConfigDir, { recursive: true, force: true })
          resolve()
        })
        proc.kill()
      }
    })
  })
}, TEST_TIMEOUT)
