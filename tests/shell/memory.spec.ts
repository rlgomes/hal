import {
  test,
  expect
} from 'vitest'

import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

import {
  spawnHal,
  TEST_TIMEOUT
} from '../util'
import { setHalDir } from '../../src/config'
import { Brain } from '../../src/brain'
import { executeBrainStream } from '../../src/executor'

test('hal can remember and recall information using config between sessions', async () => {
  const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-memory-'))
  const prevHal = process.env.HAL_CONFIG
  const prevRules = process.env.HAL_MOCK_RULES
  process.env.HAL_CONFIG = tmpConfigDir
  setHalDir(tmpConfigDir)

  try {
    process.env.HAL_MOCK_RULES = JSON.stringify([
      {
        match: 'remember my name is foobar',
        response: {
          tool_calls: [{ name: 'store_memory', args: { fact: 'my name is foobar' } }]
        },
        once: true
      }
    ])
    const brain1 = new Brain()
    try {
      await executeBrainStream(brain1.think('remember my name is foobar'), { interactive: false })
    } finally {
      brain1.close()
    }

    let captured = ''
    const origWrite = process.stdout.write.bind(process.stdout)
    process.stdout.write = ((chunk: string | Uint8Array) => {
      captured += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
      return true
    }) as typeof process.stdout.write

    process.env.HAL_MOCK_RULES = JSON.stringify([
      {
        match: 'what is my name',
        response: 'Your name is foobar.'
      }
    ])
    const brain2 = new Brain()
    try {
      await executeBrainStream(brain2.think('what is my name?'), { interactive: true })
    } finally {
      brain2.close()
      process.stdout.write = origWrite
    }

    expect(captured).toMatch(/.*foobar.*/i)
  } finally {
    if (prevHal === undefined) delete process.env.HAL_CONFIG
    else process.env.HAL_CONFIG = prevHal
    if (prevRules === undefined) delete process.env.HAL_MOCK_RULES
    else process.env.HAL_MOCK_RULES = prevRules
    fs.rmSync(tmpConfigDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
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
          proc.write('\x00')
          setTimeout(() => {
            proc.write('remember my name is foobar\r')
          }, 80)
        }, 10)
      }

      if (initialized && !prompted && output.includes('Memory updated')) {
        prompted = true
        setTimeout(() => {
          proc.write('what is my name\r')
        }, 50)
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
