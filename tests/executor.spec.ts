import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach
} from 'vitest'
import { BrainResponse } from '../src/brain'

const { mockSpawnSync, mockCreateConnection } = vi.hoisted(() => ({
  mockSpawnSync: vi.fn(),
  mockCreateConnection: vi.fn()
}))

vi.mock('child_process', async (importOriginal) => {
  const mod = await importOriginal<typeof import('child_process')>()
  return {
    ...mod,
    spawnSync: mockSpawnSync
  }
})

vi.mock('net', async (importOriginal) => {
  const mod = await importOriginal<typeof import('net')>()
  return {
    ...mod,
    createConnection: mockCreateConnection
  }
})

import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { executeBrainStream } from '../src/executor'

describe('executor', () => {
  const originalIsTTY = process.stdin.isTTY
  const originalHalConfig = process.env.HAL_CONFIG
  const testHalDir = path.join(os.tmpdir(), `hal-executor-test-${Date.now()}`)
  let stdoutChunks: string[] = []
  let stderrChunks: string[] = []
  let stdoutSpy: ReturnType<typeof vi.spyOn>
  let stderrSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    fs.mkdirSync(testHalDir, { recursive: true })
    process.env.HAL_CONFIG = testHalDir
    stdoutChunks = []
    stderrChunks = []
    mockSpawnSync.mockReset()
    mockCreateConnection.mockReset()
    stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      stdoutChunks.push(String(chunk))
      return true
    })
    stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderrChunks.push(String(chunk))
      return true
    })
  })

  afterEach(() => {
    stdoutSpy.mockRestore()
    stderrSpy.mockRestore()
    Object.defineProperty(process.stdin, 'isTTY', { value: originalIsTTY, configurable: true })
    vi.restoreAllMocks()
    delete process.env.DEBUG
    delete process.env.HAL_SHELL_SOCKET
    delete process.env.HAL_SHELL_TOKEN
    if (originalHalConfig !== undefined) {
      process.env.HAL_CONFIG = originalHalConfig
    } else {
      delete process.env.HAL_CONFIG
    }
    if (fs.existsSync(testHalDir)) {
      fs.rmSync(testHalDir, { recursive: true, force: true })
    }
  })

  it('handles content and output events in interactive and non-interactive modes', async () => {
    async function* stream(): AsyncGenerator<BrainResponse> {
      yield { type: 'content', value: 'hello ' }
      yield { type: 'output', value: 'world' }
    }

    const interactiveRes = await executeBrainStream(stream(), { interactive: true })
    expect(interactiveRes).toBe(true)
    expect(stdoutChunks.join('')).toContain('hello world\n')

    stdoutChunks = []
    const nonInteractiveRes = await executeBrainStream(stream(), { interactive: false })
    expect(nonInteractiveRes).toBe(true)
    expect(stdoutChunks.length).toBe(0)
  })

  it('handles error events and marks execution as failure', async () => {
    async function* stream(): AsyncGenerator<BrainResponse> {
      yield { type: 'error', value: 'something went wrong' }
    }

    const errLogSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const interactiveRes = await executeBrainStream(stream(), { interactive: true })
    expect(interactiveRes).toBe(false)
    expect(stderrChunks.join('')).toContain('something went wrong')

    const nonInteractiveRes = await executeBrainStream(stream(), { interactive: false })
    expect(nonInteractiveRes).toBe(false)
    expect(errLogSpy).toHaveBeenCalledWith('[Hal Background] Error: something went wrong')
  })

  it('handles stats events when DEBUG is enabled or disabled', async () => {
    async function* stream(): AsyncGenerator<BrainResponse> {
      yield { type: 'stats', tokensIn: 10, tokensOut: 20, timeMs: 1500 }
    }

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    process.env.DEBUG = '1'
    await executeBrainStream(stream(), { interactive: true })
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('10 tokens in, 20 tokens out'))

    logSpy.mockClear()
    delete process.env.DEBUG
    await executeBrainStream(stream(), { interactive: true })
    expect(logSpy).not.toHaveBeenCalled()
  })

  it('handles command events in non-interactive or non-TTY mode', async () => {
    async function* stream(): AsyncGenerator<BrainResponse> {
      yield { type: 'command', value: 'echo hi' }
    }

    Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true })

    // Interactive but not TTY
    await executeBrainStream(stream(), { interactive: true })
    expect(stdoutChunks.join('')).toContain('echo hi')

    // Non-interactive
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    await executeBrainStream(stream(), { interactive: false })
    expect(logSpy).toHaveBeenCalledWith('[Hal Background] Command requested: echo hi')
  })

  it('prompts user and executes command when confirmed with y', async () => {
    async function* stream(): AsyncGenerator<BrainResponse> {
      yield { type: 'command', value: 'echo confirmed' }
    }

    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true })

    process.stdin.setRawMode = vi.fn().mockReturnValue(process.stdin)
    vi.spyOn(process.stdin, 'resume').mockReturnValue(process.stdin)
    vi.spyOn(process.stdin, 'pause').mockReturnValue(process.stdin)

    setTimeout(() => {
      process.stdin.emit('data', Buffer.from('y'))
    }, 20)

    const success = await executeBrainStream(stream(), {
      interactive: true,
      permissions: { auto_run: [] }
    })

    expect(success).toBe(true)
    expect(mockSpawnSync).toHaveBeenCalledWith('echo confirmed', { shell: true, stdio: 'inherit' })
  })

  it('prompts user and cancels command when rejected with n', async () => {
    async function* stream(): AsyncGenerator<BrainResponse> {
      yield { type: 'command', value: 'echo rejected' }
    }

    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true })

    process.stdin.setRawMode = vi.fn().mockReturnValue(process.stdin)
    vi.spyOn(process.stdin, 'resume').mockReturnValue(process.stdin)
    vi.spyOn(process.stdin, 'pause').mockReturnValue(process.stdin)

    setTimeout(() => {
      process.stdin.emit('data', Buffer.from('n'))
    }, 20)

    const success = await executeBrainStream(stream(), {
      interactive: true,
      permissions: { auto_run: [] }
    })

    expect(success).toBe(true)
    expect(mockSpawnSync).not.toHaveBeenCalled()
  })

  it('exits process when user enters Ctrl+C during prompt', async () => {
    async function* stream(): AsyncGenerator<BrainResponse> {
      yield { type: 'command', value: 'echo abort' }
    }

    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true })
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as never)

    process.stdin.setRawMode = vi.fn().mockReturnValue(process.stdin)
    vi.spyOn(process.stdin, 'resume').mockReturnValue(process.stdin)
    vi.spyOn(process.stdin, 'pause').mockReturnValue(process.stdin)

    setTimeout(() => {
      process.stdin.emit('data', Buffer.from('\u0003'))
    }, 20)

    const success = await executeBrainStream(stream(), {
      interactive: true,
      permissions: { auto_run: [] }
    })

    expect(success).toBe(true)
    expect(exitSpy).toHaveBeenCalledWith(0)
  })

  it('delegates confirmed command via IPC socket if socketPath is present', async () => {
    async function* stream(): AsyncGenerator<BrainResponse> {
      yield { type: 'command', value: 'echo socket' }
    }

    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true })

    const mockSocket = {
      write: vi.fn(),
      end: vi.fn(),
      on: vi.fn((event: string, handler: () => void) => {
        if (event === 'close') {
          setTimeout(handler, 10)
        }
        return mockSocket
      })
    }

    mockCreateConnection.mockImplementation(((path: unknown, cb?: () => void) => {
      if (typeof cb === 'function') setTimeout(cb, 5)
      return mockSocket
    }) as never)

    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as never)

    const success = await executeBrainStream(stream(), {
      interactive: true,
      socketPath: '/tmp/test.sock',
      permissions: { auto_run: ['echo socket'] }
    })

    expect(success).toBe(true)
    expect(mockSocket.write).toHaveBeenCalledWith(JSON.stringify({ type: 'command', command: 'echo socket' }))
    expect(exitSpy).toHaveBeenCalledWith(0)
  })

  it('falls back to spawnSync if socket connection fails with error', async () => {
    async function* stream(): AsyncGenerator<BrainResponse> {
      yield { type: 'command', value: 'echo fallback' }
    }

    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true })

    const mockSocket = {
      write: vi.fn(),
      end: vi.fn(),
      on: vi.fn((event: string, handler: (err?: Error) => void) => {
        if (event === 'error') {
          setTimeout(() => handler(new Error('Connection refused')), 5)
        }
        if (event === 'close') {
          setTimeout(handler, 15)
        }
        return mockSocket
      })
    }

    mockCreateConnection.mockImplementation(((path: unknown, cb?: () => void) => {
      if (typeof cb === 'function') setTimeout(cb, 2)
      return mockSocket
    }) as never)

    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as never)

    const success = await executeBrainStream(stream(), {
      interactive: true,
      socketPath: '/tmp/error.sock',
      permissions: { auto_run: ['echo fallback'] }
    })

    expect(success).toBe(true)
    expect(mockSpawnSync).toHaveBeenCalledWith('echo fallback', { shell: true, stdio: 'inherit' })
    expect(exitSpy).toHaveBeenCalledWith(0)
  })
})
