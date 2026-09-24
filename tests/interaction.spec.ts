import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { PassThrough } from 'stream'
import * as pty from 'node-pty'
import stripAnsi from 'strip-ansi'
import {
  ConsoleInteractionHandler,
  NoopInteractionHandler
} from '../src/interaction'

describe('Interaction Handlers (actual Hal process & integration)', () => {
  it('cancels routine creation when user inputs "cancel" in interactive session', async () => {
    return new Promise<void>((resolve, reject) => {
      const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-interaction-cancel-'))
      const initialPrompt = 'hel lets create a task'

      let rawOutput = ''
      const proc = pty.spawn('node', ['./dist/index.js', '--config', tmpConfigDir, initialPrompt], {
        name: 'xterm-color',
        env: { ...process.env, NODE_V8_COVERAGE: './coverage/tmp' }
      })

      const timeout = setTimeout(() => {
        proc.kill()
        fs.rmSync(tmpConfigDir, { recursive: true, force: true })
        reject(new Error(`Test timed out. Output received:\n${stripAnsi(rawOutput)}`))
      }, 35000)

      let cancelled = false
      proc.onData((data) => {
        rawOutput += data
        const clean = stripAnsi(rawOutput)

        if (!cancelled && clean.includes('Hal Recurring Routine Creator') && clean.includes('> ')) {
          cancelled = true
          setTimeout(() => {
            proc.write('cancel\r')
          }, 150)
        }

        if (clean.includes('Routine creation cancelled') || clean.includes('Routine creation was cancelled')) {
          clearTimeout(timeout)
          setTimeout(() => {
            proc.kill()
            fs.rmSync(tmpConfigDir, { recursive: true, force: true })
            resolve()
          }, 200)
        }
      })
    })
  }, 40000)

  it('exits routine creation when user inputs "exit" in interactive session', async () => {
    return new Promise<void>((resolve, reject) => {
      const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-interaction-exit-'))
      const initialPrompt = 'lets create a routine'

      let rawOutput = ''
      const proc = pty.spawn('node', ['./dist/index.js', '--config', tmpConfigDir, initialPrompt], {
        name: 'xterm-color',
        env: { ...process.env, NODE_V8_COVERAGE: './coverage/tmp' }
      })

      const timeout = setTimeout(() => {
        proc.kill()
        fs.rmSync(tmpConfigDir, { recursive: true, force: true })
        reject(new Error(`Test timed out. Output received:\n${stripAnsi(rawOutput)}`))
      }, 35000)

      let sentExit = false
      proc.onData((data) => {
        rawOutput += data
        const clean = stripAnsi(rawOutput)

        if (!sentExit && clean.includes('Hal Recurring Routine Creator') && clean.includes('> ')) {
          sentExit = true
          setTimeout(() => {
            proc.write('exit\r')
          }, 150)
        }

        if (clean.includes('Routine creation cancelled') || clean.includes('Routine creation was cancelled')) {
          clearTimeout(timeout)
          setTimeout(() => {
            proc.kill()
            fs.rmSync(tmpConfigDir, { recursive: true, force: true })
            resolve()
          }, 200)
        }
      })
    })
  }, 40000)

  it('handles EOF / session termination gracefully during ask()', async () => {
    return new Promise<void>((resolve, reject) => {
      const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-interaction-eof-'))
      const initialPrompt = 'lets create a routine'

      let rawOutput = ''
      const proc = pty.spawn('node', ['./dist/index.js', '--config', tmpConfigDir, initialPrompt], {
        name: 'xterm-color',
        env: { ...process.env, NODE_V8_COVERAGE: './coverage/tmp' }
      })

      const timeout = setTimeout(() => {
        proc.kill()
        fs.rmSync(tmpConfigDir, { recursive: true, force: true })
        reject(new Error(`Test timed out. Output received:\n${stripAnsi(rawOutput)}`))
      }, 35000)

      let sentEof = false
      proc.onData((data) => {
        rawOutput += data
        const clean = stripAnsi(rawOutput)

        if (!sentEof && clean.includes('Hal Recurring Routine Creator') && clean.includes('> ')) {
          sentEof = true
          setTimeout(() => {
            proc.write('\x04')
          }, 150)
        }

        if (clean.includes('Session closed')) {
          clearTimeout(timeout)
          setTimeout(() => {
            proc.kill()
            fs.rmSync(tmpConfigDir, { recursive: true, force: true })
            resolve()
          }, 200)
        }
      })
    })
  }, 40000)

  describe('ConsoleInteractionHandler stream integration', () => {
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
    const handler = new ConsoleInteractionHandler()
    expect(() => handler.write('')).not.toThrow()
    expect(() => handler.writeLine('')).not.toThrow()
    expect(() => handler.startProgress?.('Testing')).not.toThrow()
    expect(() => handler.stopProgress?.()).not.toThrow()
    expect(() => handler.close()).not.toThrow()
    expect(() => handler.close()).not.toThrow()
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
})
