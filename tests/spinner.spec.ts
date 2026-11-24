import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach
} from 'vitest'
import stripAnsi from 'strip-ansi'
import { Spinner } from '../src/spinner'

describe('spinner', () => {
  let stdoutWriteSpy: ReturnType<typeof vi.spyOn>
  let writtenChunks: string[] = []

  beforeEach(() => {
    writtenChunks = []
    stdoutWriteSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      writtenChunks.push(String(chunk))
      return true
    })
  })

  afterEach(() => {
    stdoutWriteSpy.mockRestore()
  })

  const getLastRenderedBar = (): string => {
    if (writtenChunks.length === 0) return ''
    const last = writtenChunks[writtenChunks.length - 1]
    return stripAnsi(last)
  }

  it('initializes in idle state and renders glowing green HAL eye on idle()', () => {
    const spinner = new Spinner()
    expect(spinner.isActive()).toBe(false)

    spinner.idle(true)
    const output = getLastRenderedBar()
    expect(output).toContain('Idle')
    expect(output).toContain('⦿')
  })

  it('sets orange HAL eye when start() is called with default and custom messages', () => {
    const spinner = new Spinner()
    spinner.start()
    expect(spinner.isActive()).toBe(true)
    let output = getLastRenderedBar()
    expect(output).toContain('Thinking')
    expect(output).toContain('⦿')

    // Calling start() again while busy should be a no-op
    writtenChunks = []
    spinner.start('Different message')
    expect(writtenChunks.length).toBe(0)

    // Stop and restart with custom message
    spinner.stop()
    spinner.start('Analyzing codebase')
    output = getLastRenderedBar()
    expect(output).toContain('Analyzing codebase')
    expect(output).toContain('⦿')
  })

  it('sets orange HAL eye and formats command when running() is called', () => {
    const spinner = new Spinner()
    spinner.running('git status', true)
    expect(spinner.isActive()).toBe(true)
    let output = getLastRenderedBar()
    expect(output).toContain("Running 'git status'")
    expect(output).toContain('⦿')

    // Truncates commands longer than 20 chars
    spinner.stop()
    spinner.running('docker-compose up -d --build --remove-orphans', true)
    output = getLastRenderedBar()
    expect(output).toContain("Running 'docker-compose up...'")
    expect(output).toContain('⦿')

    // Handles empty or whitespace-only command
    spinner.stop()
    spinner.running('   ', true)
    output = getLastRenderedBar()
    expect(output).toContain('Running')
    expect(output).toContain('⦿')
  })

  it('does not transition running() or idle() when busy or done unless forced', () => {
    const spinner = new Spinner()
    spinner.start()

    // Cannot idle while busy without force
    writtenChunks = []
    spinner.idle(false)
    expect(writtenChunks.length).toBe(0)

    // Cannot running while busy without force
    spinner.running('echo 1', false)
    expect(writtenChunks.length).toBe(0)

    // Stop spinner (state -> done)
    spinner.stop()

    // Cannot idle or running when done without force
    writtenChunks = []
    spinner.idle(false)
    expect(writtenChunks.length).toBe(0)

    spinner.running('echo 2', false)
    expect(writtenChunks.length).toBe(0)

    // Can idle when forced
    spinner.idle(true)
    expect(writtenChunks.length).toBeGreaterThan(0)
  })

  it('renders red HAL eye when error() is called', () => {
    const spinner = new Spinner()
    spinner.start()
    spinner.error('Task failed')
    expect(spinner.isActive()).toBe(false)
    const output = getLastRenderedBar()
    expect(output).toContain('Task failed')
    expect(output).toContain('⦿')
  })

  it('sets orange HAL eye when fix() is called with fix message', () => {
    const spinner = new Spinner()
    spinner.fix('Fix: mkdir -p /tmp/foo • Ctrl+Enter to run')
    expect(spinner.isActive()).toBe(false)
    const output = getLastRenderedBar()
    expect(output).toContain('Fix: mkdir -p /tmp/foo • Ctrl+Enter to run')
    expect(output).toContain('⦿')
  })

  it('renders red HAL eye when stop() is called with red color or default Error message', () => {
    const spinner = new Spinner()
    spinner.start()
    spinner.stop(undefined, 'red')
    expect(spinner.isActive()).toBe(false)
    let output = getLastRenderedBar()
    expect(output).toContain('Error')
    expect(output).toContain('⦿')

    // Calling stop when not busy is a no-op
    writtenChunks = []
    spinner.stop()
    expect(writtenChunks.length).toBe(0)

    // Stop with custom yellow/orange color
    spinner.start()
    spinner.stop(undefined, 'yellow', 'Warning')
    output = getLastRenderedBar()
    expect(output).toContain('Warning')
    expect(output).toContain('⦿')
  })

  it('hides bottom bar, resets scroll region, and resets state to idle on hide()', () => {
    const origRows = process.stdout.rows
    const spinner = new Spinner()

    try {
      Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true })
      spinner.start()
      spinner.hide()
      expect(spinner.isActive()).toBe(false)
      const last = writtenChunks[writtenChunks.length - 1]
      expect(last).toContain('\x1b[24;1H')
      expect(last).toContain('\x1b[2K')
      expect(last).toContain('\x1b[r')
    } finally {
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true })
    }
  })

  it('renders left-aligned status on the reserved bottom row and manages scroll region', () => {
    const origColumns = process.stdout.columns
    const origRows = process.stdout.rows
    const spinner = new Spinner()

    try {
      Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: 30, configurable: true })

      spinner.setupScrollRegion()
      const setupChunk = writtenChunks[writtenChunks.length - 1]
      expect(setupChunk).toContain('\n\x1b[1A')
      expect(setupChunk).toContain('\x1b[1;29r')

      spinner.idle(true)
      const idleChunk = writtenChunks[writtenChunks.length - 1]
      expect(idleChunk).toContain('\x1b[30;1H')
      expect(idleChunk).toContain('\x1b[2K')
      expect(stripAnsi(idleChunk)).toBe('⦿ Idle')

      spinner.running('git status', true)
      const runningChunk = writtenChunks[writtenChunks.length - 1]
      expect(runningChunk).toContain('\x1b[30;1H')
      expect(stripAnsi(runningChunk)).toBe("⦿ Running 'git status'")

      // Pauses during alternate screen and resumes with scroll region + refresh
      writtenChunks = []
      spinner.pause()
      spinner.refresh()
      expect(writtenChunks.length).toBe(0)

      spinner.resume()
      expect(writtenChunks.length).toBe(2)
      expect(writtenChunks[0]).toContain('\x1b[1;29r')
      expect(writtenChunks[1]).toContain('\x1b[30;1H')
      expect(stripAnsi(writtenChunks[1])).toBe("⦿ Running 'git status'")
    } finally {
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true })
    }
  })

  it('truncates long status messages so the bottom row never wraps', () => {
    const origColumns = process.stdout.columns
    const origRows = process.stdout.rows
    const spinner = new Spinner()

    try {
      Object.defineProperty(process.stdout, 'columns', { value: 20, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true })

      spinner.fix('Fix: a very long command suggestion that exceeds 20 columns')
      const rendered = getLastRenderedBar()
      expect(rendered.startsWith('⦿ ')).toBe(true)
      expect(rendered.endsWith('...')).toBe(true)
      expect(rendered.length).toBeLessThanOrEqual(19)
    } finally {
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true })
    }
  })

  it('handles refresh with custom characters, colors, and columns fallback', () => {
    const spinner = new Spinner()

    // Custom glyph and green
    spinner.refresh('◉', 'green', 'Custom green')
    let output = getLastRenderedBar()
    expect(output).toContain('Custom green')
    expect(output).toContain('◉')

    // Orange color
    spinner.refresh(undefined, 'orange', 'Custom orange')
    output = getLastRenderedBar()
    expect(output).toContain('Custom orange')
    expect(output).toContain('⦿')

    // Red color
    spinner.refresh(undefined, 'red', 'Custom red')
    output = getLastRenderedBar()
    expect(output).toContain('Custom red')
    expect(output).toContain('⦿')

    // Default message fallbacks when message is omitted
    spinner.refresh(undefined, 'red', '')
    output = getLastRenderedBar()
    expect(output).toContain('Error')

    spinner.refresh(undefined, 'orange', '')
    output = getLastRenderedBar()
    expect(output).toContain('Thinking')

    // Test columns fallback when process.stdout.columns is 0 or undefined
    const origColumns = process.stdout.columns
    try {
      Object.defineProperty(process.stdout, 'columns', { value: undefined, configurable: true })
      spinner.refresh()
      expect(getLastRenderedBar().length).toBeGreaterThan(0)
    } finally {
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
    }
  })
})
