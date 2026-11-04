import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach
} from 'vitest'
import {
  logPerf,
  Measure
} from '../src/perf'
import { performance } from 'perf_hooks'

describe('logPerf', () => {
  const originalEnv = process.env
  let consoleSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    process.env = { ...originalEnv }
    consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    process.env = originalEnv
    vi.restoreAllMocks()
  })

  it('does not log if DEBUG is not set', () => {
    delete process.env.DEBUG
    logPerf('test', 10)
    expect(consoleSpy).not.toHaveBeenCalled()
  })

  it('pads text to 60 characters if shorter', () => {
    process.env.DEBUG = '1'
    logPerf('short', 15.5)
    expect(consoleSpy).toHaveBeenCalledTimes(1)
    const logOutput = consoleSpy.mock.calls[0][0] as string
    expect(logOutput).toContain('short                                                       ')
    expect(logOutput).toContain('15.50ms')
  })

  it('truncates text if longer than 60 characters', () => {
    process.env.DEBUG = '1'
    const longText = 'a'.repeat(70)
    logPerf(longText, 15.5)
    expect(consoleSpy).toHaveBeenCalledTimes(1)
    const logOutput = consoleSpy.mock.calls[0][0] as string
    expect(logOutput).toContain('a'.repeat(57) + '...')
  })
})

class TestClass {
  syncMethod() { return 'sync' }
  async promiseMethod() { return 'promise' }
  async *asyncGeneratorMethod() { yield 'gen1'; yield 'gen2' }
}

const measureSync = Measure()
const syncDesc = Object.getOwnPropertyDescriptor(TestClass.prototype, 'syncMethod')
Object.defineProperty(TestClass.prototype, 'syncMethod', measureSync(TestClass.prototype, 'syncMethod', syncDesc!)!)

const measurePromise = Measure('CustomName')
const promiseDesc = Object.getOwnPropertyDescriptor(TestClass.prototype, 'promiseMethod')
Object.defineProperty(TestClass.prototype, 'promiseMethod', measurePromise(TestClass.prototype, 'promiseMethod', promiseDesc!)!)

const measureGen = Measure()
const genDesc = Object.getOwnPropertyDescriptor(TestClass.prototype, 'asyncGeneratorMethod')
Object.defineProperty(TestClass.prototype, 'asyncGeneratorMethod', measureGen(TestClass.prototype, 'asyncGeneratorMethod', genDesc!)!)

describe('Measure', () => {
  const originalEnv = process.env
  let consoleSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    process.env = { ...originalEnv }
    process.env.DEBUG = '1'
    consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(performance, 'now').mockReturnValue(100).mockReturnValueOnce(50)
  })

  afterEach(() => {
    process.env = originalEnv
    vi.restoreAllMocks()
  })

  it('does not measure if DEBUG is not set', async () => {
    delete process.env.DEBUG
    const instance = new TestClass()
    
    expect(instance.syncMethod()).toBe('sync')
    expect(await instance.promiseMethod()).toBe('promise')
    const gen = instance.asyncGeneratorMethod()
    await gen.next()
    await gen.next()
    await gen.next()

    expect(consoleSpy).not.toHaveBeenCalled()
  })

  it('measures synchronous methods', () => {
    const instance = new TestClass()
    expect(instance.syncMethod()).toBe('sync')
    
    expect(consoleSpy).toHaveBeenCalledTimes(1)
    expect(consoleSpy.mock.calls[0][0]).toContain('--- PERF: [TestClass.syncMethod]')
    expect(consoleSpy.mock.calls[0][0]).toContain('50.00ms')
  })

  it('measures promise methods and uses custom name', async () => {
    const instance = new TestClass()
    expect(await instance.promiseMethod()).toBe('promise')
    
    expect(consoleSpy).toHaveBeenCalledTimes(1)
    expect(consoleSpy.mock.calls[0][0]).toContain('--- PERF: [TestClass.CustomName]')
  })

  it('measures async generator methods', async () => {
    const instance = new TestClass()
    const gen = instance.asyncGeneratorMethod()
    
    expect((await gen.next()).value).toBe('gen1')
    expect(consoleSpy).not.toHaveBeenCalled()
    
    expect((await gen.next()).value).toBe('gen2')
    expect(consoleSpy).not.toHaveBeenCalled()
    
    expect((await gen.next()).done).toBe(true)
    expect(consoleSpy).toHaveBeenCalledTimes(1)
    expect(consoleSpy.mock.calls[0][0]).toContain('--- PERF: [TestClass.asyncGeneratorMethod]')
  })
})
