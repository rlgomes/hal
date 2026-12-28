import {
  describe,
  it,
  expect,
  vi
} from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { PassThrough } from 'stream'
import { TEST_TIMEOUT } from './util'
import { setHalDir } from '../src/config'
import { runRoutineCreatorInteractive } from '../src/routines/creator'
import {
  ConsoleInteractionHandler,
  NoopInteractionHandler
} from '../src/interaction'

it('cancels routine creation when user inputs "cancel" in interactive session', async () => {
  const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-interaction-cancel-'))
  const prevHal = process.env.HAL_CONFIG
  process.env.HAL_CONFIG = tmpConfigDir
  setHalDir(tmpConfigDir)

  const input = new PassThrough()
  const output = new PassThrough()
  let outText = ''
  output.on('data', chunk => {
    outText += chunk.toString()
  })
  const handler = new ConsoleInteractionHandler({ input, output })
  let sent = false
  output.on('data', chunk => {
    const text = chunk.toString()
    outText += text
    if (!sent && outText.includes('> ')) {
      sent = true
      setImmediate(() => input.write('cancel\n'))
    }
  })

  try {
    const saved = await runRoutineCreatorInteractive('hel lets create a task to echo "hello world" every 5 minutes', {
      interaction: handler
    })
    expect(saved).toBe(false)
    expect(outText).toMatch(/cancel/i)
  } finally {
    handler.close()
    if (prevHal === undefined) delete process.env.HAL_CONFIG
    else process.env.HAL_CONFIG = prevHal
    fs.rmSync(tmpConfigDir, { recursive: true, force: true })
  }
}, TEST_TIMEOUT)

it('handles EOF / session termination gracefully during ask()', async () => {
  const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-interaction-eof-'))
  const prevHal = process.env.HAL_CONFIG
  process.env.HAL_CONFIG = tmpConfigDir
  setHalDir(tmpConfigDir)

  const input = new PassThrough()
  const output = new PassThrough()
  let outText = ''
  let ended = false
  output.on('data', chunk => {
    outText += chunk.toString()
    if (!ended && outText.includes('> ')) {
      ended = true
      setImmediate(() => input.end())
    }
  })
  const handler = new ConsoleInteractionHandler({ input, output })

  try {
    const saved = await runRoutineCreatorInteractive('lets create a routine', {
      interaction: handler
    })
    expect(saved).toBe(false)
  } finally {
    handler.close()
    if (prevHal === undefined) delete process.env.HAL_CONFIG
    else process.env.HAL_CONFIG = prevHal
    fs.rmSync(tmpConfigDir, { recursive: true, force: true })
  }
}, TEST_TIMEOUT)

describe('ConsoleInteractionHandler stream', () => {
  it('asks for user input and resolves line response', async () => {
    const input = new PassThrough()
    const output = new PassThrough()
    let outputData = ''
    output.on('data', chunk => {
      outputData += chunk.toString()
    })

    const handler = new ConsoleInteractionHandler({ input, output })
    const answerPromise = handler.ask('Enter task name: ')

    input.write('Build Pipeline\n')
    const answer = await answerPromise

    expect(answer).toBe('Build Pipeline')
    expect(outputData).toContain('Enter task name: ')
    handler.close()
  })

  it('resolves null when input stream is closed before input', async () => {
    const input = new PassThrough()
    const output = new PassThrough()

    const handler = new ConsoleInteractionHandler({ input, output })
    const answerPromise = handler.ask('Enter task name: ')

    input.end()
    const answer = await answerPromise

    expect(answer).toBeNull()
    handler.close()
  })

  it('handles confirm with various affirmative, negative, and default responses', async () => {
    // 1. Default Yes with empty input
    const input1 = new PassThrough()
    const output1 = new PassThrough()
    const handler1 = new ConsoleInteractionHandler({ input: input1, output: output1 })
    const confirm1Promise = handler1.confirm('Proceed?')
    input1.write('\n')
    expect(await confirm1Promise).toBe(true)
    handler1.close()

    // 2. Default No with empty input
    const input2 = new PassThrough()
    const output2 = new PassThrough()
    const handler2 = new ConsoleInteractionHandler({ input: input2, output: output2 })
    const confirm2Promise = handler2.confirm('Overwrite?', false)
    input2.write('\n')
    expect(await confirm2Promise).toBe(false)
    handler2.close()

    // 3. Explicit yes
    const input3 = new PassThrough()
    const output3 = new PassThrough()
    const handler3 = new ConsoleInteractionHandler({ input: input3, output: output3 })
    const confirm3Promise = handler3.confirm('Save?')
    input3.write('yes\n')
    expect(await confirm3Promise).toBe(true)
    handler3.close()

    // 4. Explicit no
    const input4 = new PassThrough()
    const output4 = new PassThrough()
    const handler4 = new ConsoleInteractionHandler({ input: input4, output: output4 })
    const confirm4Promise = handler4.confirm('Save?')
    input4.write('no\n')
    expect(await confirm4Promise).toBe(false)
    handler4.close()

    // 5. EOF / closed stream returns false
    const input5 = new PassThrough()
    const output5 = new PassThrough()
    const handler5 = new ConsoleInteractionHandler({ input: input5, output: output5 })
    const confirm5Promise = handler5.confirm('Save?')
    input5.end()
    expect(await confirm5Promise).toBe(false)
    handler5.close()
  })

  it('writes text and lines to custom output stream and handles progress', () => {
    const output = new PassThrough()
    let collected = ''
    output.on('data', chunk => {
      collected += chunk.toString()
    })

    const handler = new ConsoleInteractionHandler({ output })
    handler.write('Hello ')
    handler.writeLine('World')
    handler.startProgress?.('In progress...')
    handler.stopProgress?.()
    handler.close()
    handler.close()

    expect(collected).toBe('Hello World\n')
  })
})

it('tests ConsoleInteractionHandler default stream fallback without error', () => {
  const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  const handler = new ConsoleInteractionHandler()
  expect(() => handler.write('')).not.toThrow()
  expect(() => handler.writeLine('')).not.toThrow()
  expect(() => handler.startProgress?.('Testing')).not.toThrow()
  expect(() => handler.stopProgress?.()).not.toThrow()
  expect(() => handler.close()).not.toThrow()
  expect(() => handler.close()).not.toThrow()
  writeSpy.mockRestore()
})

it('tests NoopInteractionHandler methods directly without mocks', async () => {
  const noop = new NoopInteractionHandler()
  expect(await noop.ask()).toBeNull()
  expect(await noop.confirm()).toBe(false)
  expect(() => noop.write()).not.toThrow()
  expect(() => noop.writeLine()).not.toThrow()
  expect(() => noop.startProgress?.()).not.toThrow()
  expect(() => noop.stopProgress?.()).not.toThrow()
  expect(() => noop.close?.()).not.toThrow()
})
