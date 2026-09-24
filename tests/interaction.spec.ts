import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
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

  it('tests ConsoleInteractionHandler direct methods without mocks', () => {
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
