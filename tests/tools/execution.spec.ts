import {
  describe,
  it,
  expect,
  vi,
  beforeEach
} from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'

const { mockSpawnSync } = vi.hoisted(() => ({
  mockSpawnSync: vi.fn()
}))

vi.mock('child_process', async (importOriginal) => {
  const mod = await importOriginal<typeof import('child_process')>()
  return {
    ...mod,
    spawnSync: mockSpawnSync
  }
})

import { getExecutionTools } from '../../src/tools/execution'
import { executeBrainStream } from '../../src/executor'
import { BrainResponse } from '../../src/brain'

describe('Execution Tools', () => {
  beforeEach(() => {
    mockSpawnSync.mockClear()
  })

  it('returns execute_command tool which echoes the command to be executed', async () => {
    const tools = getExecutionTools()
    expect(tools.length).toBe(1)
    const execTool = tools[0]
    expect(execTool.name).toBe('execute_command')

    const result = await execTool.invoke({ command: 'echo "hello"' })
    expect(result).toBe('echo "hello"')
  })

  it('automatically executes allowed commands without prompting for confirmation', async () => {
    const originalIsTTY = process.stdin.isTTY
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true })

    try {
      async function* mockStream(): AsyncGenerator<BrainResponse> {
        yield { type: 'command', value: 'whoami' }
      }

      const success = await executeBrainStream(mockStream(), {
        interactive: true,
        permissions: { auto_run: ['whoami'] }
      })

      expect(success).toBe(true)
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('> Auto-executing:'))
      expect(mockSpawnSync).toHaveBeenCalledWith('whoami', { shell: true, stdio: 'inherit' })
    } finally {
      logSpy.mockRestore()
      stdoutSpy.mockRestore()
      Object.defineProperty(process.stdin, 'isTTY', { value: originalIsTTY, configurable: true })
    }
  })

  it('automatically executes safe read-only pipelines like "ls /tmp | wc -l" without prompt', async () => {
    const originalIsTTY = process.stdin.isTTY
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true })

    try {
      async function* mockStream(): AsyncGenerator<BrainResponse> {
        yield { type: 'command', value: 'ls /tmp | wc -l' }
      }

      const success = await executeBrainStream(mockStream(), {
        interactive: true
      })

      expect(success).toBe(true)
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('> Auto-executing:'))
      expect(mockSpawnSync).toHaveBeenCalledWith('ls /tmp | wc -l', { shell: true, stdio: 'inherit' })
    } finally {
      logSpy.mockRestore()
      stdoutSpy.mockRestore()
      Object.defineProperty(process.stdin, 'isTTY', { value: originalIsTTY, configurable: true })
    }
  })

  it('supports always allowing (a) a command at the execution prompt', async () => {
    const originalIsTTY = process.stdin.isTTY
    const originalSetRawMode = process.stdin.setRawMode
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true })
    process.stdin.setRawMode = vi.fn()

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-exec-test-'))
    const tempConfig = path.join(tempDir, 'settings.yaml')
    process.env.HAL_CONFIG_FILE = tempConfig

    try {
      async function* mockStream(): AsyncGenerator<BrainResponse> {
        yield { type: 'command', value: 'touch ' + path.join(tempDir, 'test.txt') }
      }

      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
      const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)

      const onceSpy = vi.spyOn(process.stdin, 'once').mockImplementation((event, listener) => {
        if (event === 'data') {
          setTimeout(() => (listener as (d: Buffer) => void)(Buffer.from('a')), 10)
        }
        return process.stdin
      })

      const success = await executeBrainStream(mockStream(), { interactive: true })
      expect(success).toBe(true)
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Added "touch'))
      const { listAllowedCommands } = await import('../../src/config')
      expect(listAllowedCommands(tempConfig).configured).toContain('touch ' + path.join(tempDir, 'test.txt'))

      logSpy.mockRestore()
      stdoutSpy.mockRestore()
      onceSpy.mockRestore()
    } finally {
      delete process.env.HAL_CONFIG_FILE
      Object.defineProperty(process.stdin, 'isTTY', { value: originalIsTTY, configurable: true })
      process.stdin.setRawMode = originalSetRawMode
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('supports blocking (b) a command at the execution prompt', async () => {
    const originalIsTTY = process.stdin.isTTY
    const originalSetRawMode = process.stdin.setRawMode
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true })
    process.stdin.setRawMode = vi.fn()

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-exec-test-'))
    const tempConfig = path.join(tempDir, 'settings.yaml')
    process.env.HAL_CONFIG_FILE = tempConfig

    try {
      async function* mockStream(): AsyncGenerator<BrainResponse> {
        yield { type: 'command', value: 'touch ' + path.join(tempDir, 'blocked.txt') }
      }

      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
      const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)

      const onceSpy = vi.spyOn(process.stdin, 'once').mockImplementation((event, listener) => {
        if (event === 'data') {
          setTimeout(() => (listener as (d: Buffer) => void)(Buffer.from('b')), 10)
        }
        return process.stdin
      })

      const success = await executeBrainStream(mockStream(), { interactive: true })
      expect(success).toBe(true)
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Added "touch'))
      const { listBlockedCommands } = await import('../../src/config')
      expect(listBlockedCommands(tempConfig)).toContain('touch ' + path.join(tempDir, 'blocked.txt'))

      logSpy.mockRestore()
      stdoutSpy.mockRestore()
      onceSpy.mockRestore()
    } finally {
      delete process.env.HAL_CONFIG_FILE
      Object.defineProperty(process.stdin, 'isTTY', { value: originalIsTTY, configurable: true })
      process.stdin.setRawMode = originalSetRawMode
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })
})
