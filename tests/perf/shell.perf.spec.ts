import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest'
import { EventEmitter } from 'events'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { performance } from 'perf_hooks'

const {
  execSyncSpy,
  execFileSyncSpy,
  spawnSyncSpy
} = vi.hoisted(() => ({
  execSyncSpy: vi.fn(),
  execFileSyncSpy: vi.fn(),
  spawnSyncSpy: vi.fn()
}))

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>()
  return {
    ...actual,
    execSync: (...args: Parameters<typeof actual.execSync>) => {
      execSyncSpy(...args)
      return actual.execSync(...args)
    },
    execFileSync: (...args: Parameters<typeof actual.execFileSync>) => {
      execFileSyncSpy(...args)
      return actual.execFileSync(...args)
    },
    spawnSync: (...args: Parameters<typeof actual.spawnSync>) => {
      spawnSyncSpy(...args)
      return actual.spawnSync(...args)
    }
  }
})

vi.mock('node-pty', () => ({
  spawn: () => {
    const emitter = new EventEmitter()
    return {
      pid: process.pid,
      write: vi.fn(),
      resize: vi.fn(),
      kill: vi.fn(),
      onData: vi.fn((cb: (d: string) => void) => {
        emitter.on('data', cb)
        return { dispose: () => emitter.off('data', cb) }
      }),
      onExit: vi.fn((cb: (e: { exitCode: number }) => void) => {
        emitter.on('exit', cb)
        return { dispose: () => emitter.off('exit', cb) }
      })
    }
  },
  default: {
    spawn: () => {
      const emitter = new EventEmitter()
      return {
        pid: process.pid,
        write: vi.fn(),
        resize: vi.fn(),
        kill: vi.fn(),
        onData: vi.fn((cb: (d: string) => void) => {
          emitter.on('data', cb)
          return { dispose: () => emitter.off('data', cb) }
        }),
        onExit: vi.fn((cb: (e: { exitCode: number }) => void) => {
          emitter.on('exit', cb)
          return { dispose: () => emitter.off('exit', cb) }
        })
      }
    }
  }
}))

import { execFile } from 'child_process'
import { promisify } from 'util'
import { TabManager } from '../../src/shell/tabs'
import { ShellSession } from '../../src/shell'

const execFileAsync = promisify(execFile)
const CI_FACTOR = process.env.CI ? 2 : 1

describe('shell performance budgets', () => {
  let tmpDir: string
  let origHalConfig: string | undefined
  let origHalSessionsDir: string | undefined
  let origMockLlm: string | undefined
  let stdoutWriteSpy: ReturnType<typeof vi.spyOn>
  let startSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-perf-'))
    origHalConfig = process.env.HAL_CONFIG
    origHalSessionsDir = process.env.HAL_SESSIONS_DIR
    origMockLlm = process.env.MOCK_LLM
    process.env.HAL_CONFIG = tmpDir
    process.env.HAL_SESSIONS_DIR = path.join(tmpDir, 'sessions')
    process.env.MOCK_LLM = 'true'
    stdoutWriteSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    startSpy = vi.spyOn(ShellSession.prototype, 'start').mockResolvedValue(undefined)
    execSyncSpy.mockClear()
    execFileSyncSpy.mockClear()
    spawnSyncSpy.mockClear()
  })

  afterEach(() => {
    stdoutWriteSpy.mockRestore()
    startSpy.mockRestore()
    if (origHalConfig === undefined) delete process.env.HAL_CONFIG
    else process.env.HAL_CONFIG = origHalConfig
    if (origHalSessionsDir === undefined) delete process.env.HAL_SESSIONS_DIR
    else process.env.HAL_SESSIONS_DIR = origHalSessionsDir
    if (origMockLlm === undefined) delete process.env.MOCK_LLM
    else process.env.MOCK_LLM = origMockLlm
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('creates new tabs within 250ms budget', async () => {
    const manager = new TabManager({
      persistentSession: { id: 'hal-perf01', isRestored: false }
    })

    const timings: number[] = []
    for (let i = 0; i < 5; i++) {
      const start = performance.now()
      await manager.createTab()
      timings.push(performance.now() - start)
    }

    const maxMs = Math.max(...timings)
    expect(maxMs).toBeLessThan(250 * CI_FACTOR)
    manager.cleanup()
  })

  it('switches tabs within 250ms budget with zero blocking subprocess spawns', async () => {
    const manager = new TabManager({
      persistentSession: { id: 'hal-perf02', isRestored: false }
    })
    for (let i = 0; i < 5; i++) {
      await manager.createTab()
    }

    // Clear any setup calls and simulate non-mock darwin platform to ensure
    // live tab switching never calls synchronous lsof/pgrep/ps.
    execSyncSpy.mockClear()
    execFileSyncSpy.mockClear()
    spawnSyncSpy.mockClear()
    const origPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    process.env.MOCK_LLM = 'false'

    try {
      const timings: number[] = []
      for (let i = 0; i < 10; i++) {
        const start = performance.now()
        manager.nextTab()
        timings.push(performance.now() - start)
      }
      for (let i = 0; i < 5; i++) {
        const start = performance.now()
        manager.prevTab()
        timings.push(performance.now() - start)
      }

      expect(execSyncSpy).not.toHaveBeenCalled()
      expect(execFileSyncSpy).not.toHaveBeenCalled()
      expect(spawnSyncSpy).not.toHaveBeenCalled()
      expect(Math.max(...timings)).toBeLessThan(250 * CI_FACTOR)
    } finally {
      process.env.MOCK_LLM = 'true'
      if (origPlatform) Object.defineProperty(process, 'platform', origPlatform)
      manager.cleanup()
    }
  })

  it('cold-starts built CLI (--version) within 250ms budget', async () => {
    const distEntry = path.resolve(process.cwd(), 'dist/index.js')
    if (!fs.existsSync(distEntry)) return

    const start = performance.now()
    const { stdout } = await execFileAsync(process.execPath, [distEntry, '--version'])
    const elapsedMs = performance.now() - start

    expect(stdout.trim()).toMatch(/^\d+\.\d+\.\d+/)
    expect(elapsedMs).toBeLessThan(250 * CI_FACTOR)
  })
})
