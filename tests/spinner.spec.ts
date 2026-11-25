import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach
} from 'vitest'
import stripAnsi from 'strip-ansi'
import chalk from 'chalk'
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

  it('initializes in idle state and renders glowing green HAL eye on idle() with Watching status', () => {
    const spinner = new Spinner()
    expect(spinner.isActive()).toBe(false)

    spinner.idle(true)
    const output = getLastRenderedBar()
    expect(output).toContain('Watching')
    expect(output).toContain('⦿')
    expect(output.endsWith('Watching ⦿')).toBe(true)
  })

  it('sets orange HAL eye when start() is called with default Thinking status and custom messages', () => {
    const spinner = new Spinner()
    spinner.start()
    expect(spinner.isActive()).toBe(true)
    let output = getLastRenderedBar()
    expect(output).toContain('Thinking')
    expect(output).toContain('⦿')
    expect(output.endsWith('Thinking ⦿')).toBe(true)

    // Calling start() again while busy should be a no-op
    writtenChunks = []
    spinner.start('Different message')
    expect(writtenChunks.length).toBe(0)

    // Stop and restart with custom message
    spinner.stop()
    spinner.start('Analyzing codebase')
    output = getLastRenderedBar()
    expect(output).toContain('Analyzing codebase')
    expect(output.startsWith('Analyzing codebase')).toBe(true)
    expect(output.endsWith('Thinking ⦿')).toBe(true)
  })

  it('sets orange HAL eye and formats command when running() is called with dynamic width allocation', () => {
    const origColumns = process.stdout.columns
    const spinner = new Spinner()

    try {
      Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true })
      spinner.running('git status', true)
      expect(spinner.isActive()).toBe(true)
      let output = getLastRenderedBar()
      expect(output).toContain("Running 'git status'")
      expect(output.startsWith("Running 'git status'")).toBe(true)
      expect(output.endsWith('Working ⦿')).toBe(true)

      // Uses up to half the available width (40 chars on 80 cols)
      spinner.stop()
      spinner.running('docker-compose up -d --build --remove-orphans', true)
      output = getLastRenderedBar()
      expect(output).toContain("Running 'docker-compose up -d --build --remove...'")
      expect(output.startsWith("Running 'docker-compose up -d --build --remove...'")).toBe(true)
      expect(output.endsWith('Working ⦿')).toBe(true)

      // On wider terminals (e.g. 120 cols), does not truncate commands that fit in half width
      Object.defineProperty(process.stdout, 'columns', { value: 120, configurable: true })
      spinner.stop()
      spinner.running('docker-compose up -d --build --remove-orphans', true)
      output = getLastRenderedBar()
      expect(output).toContain("Running 'docker-compose up -d --build --remove-orphans'")
      expect(output.startsWith("Running 'docker-compose up -d --build --remove-orphans'")).toBe(true)

      // On narrower terminals (e.g. 50 cols), truncates to half width (25 chars)
      Object.defineProperty(process.stdout, 'columns', { value: 50, configurable: true })
      spinner.stop()
      spinner.running('docker-compose up -d --build --remove-orphans', true)
      output = getLastRenderedBar()
      expect(output).toContain("Running 'docker-compose up -d -...'")

      // Handles empty or whitespace-only command
      spinner.stop()
      spinner.running('   ', true)
      output = getLastRenderedBar()
      expect(output.endsWith('Working ⦿')).toBe(true)
    } finally {
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
    }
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
    expect(output.startsWith('Task failed')).toBe(true)
    expect(output.endsWith('Failed ⦿')).toBe(true)
  })

  it('sets orange HAL eye when fix() is called with fix message and Waiting status', () => {
    const spinner = new Spinner()
    spinner.fix('Fix: mkdir -p /tmp/foo • Ctrl+Enter to run')
    expect(spinner.isActive()).toBe(false)
    const output = getLastRenderedBar()
    expect(output).toContain('Fix: mkdir -p /tmp/foo • Ctrl+Enter to run')
    expect(output.startsWith('Fix: mkdir -p /tmp/foo • Ctrl+Enter to run')).toBe(true)
    expect(output.endsWith('Waiting ⦿')).toBe(true)
  })

  it('renders red HAL eye when stop() is called with red color or default Error message', () => {
    const spinner = new Spinner()
    spinner.start()
    spinner.stop(undefined, 'red')
    expect(spinner.isActive()).toBe(false)
    let output = getLastRenderedBar()
    expect(output).toContain('Failed')
    expect(output.endsWith('Failed ⦿')).toBe(true)

    // Calling stop when not busy is a no-op
    writtenChunks = []
    spinner.stop()
    expect(writtenChunks.length).toBe(0)

    // Stop with custom yellow/orange color
    spinner.start()
    spinner.stop(undefined, 'yellow', 'Warning')
    output = getLastRenderedBar()
    expect(output).toContain('Warning')
    expect(output.startsWith('Warning')).toBe(true)
    expect(output.endsWith('Waiting ⦿')).toBe(true)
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

  it('renders left-aligned status and right-aligned status indication on the reserved bottom row', () => {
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
      expect(idleChunk).toContain('\x1b[K')
      expect(stripAnsi(idleChunk).endsWith('Watching ⦿')).toBe(true)

      spinner.running('git status', true)
      const runningChunk = writtenChunks[writtenChunks.length - 1]
      expect(runningChunk).toContain('\x1b[30;1H')
      expect(stripAnsi(runningChunk).startsWith("Running 'git status'")).toBe(true)
      expect(stripAnsi(runningChunk).endsWith('Working ⦿')).toBe(true)

      // Pauses during alternate screen and resumes with scroll region + refresh
      writtenChunks = []
      spinner.pause()
      spinner.refresh()
      expect(writtenChunks.length).toBe(0)

      spinner.resume()
      expect(writtenChunks.length).toBe(2)
      expect(writtenChunks[0]).toContain('\x1b[1;29r')
      expect(writtenChunks[1]).toContain('\x1b[30;1H')
      expect(stripAnsi(writtenChunks[1]).startsWith("Running 'git status'")).toBe(true)
      expect(stripAnsi(writtenChunks[1]).endsWith('Working ⦿')).toBe(true)
    } finally {
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true })
    }
  })

  it('truncates long status messages on the left so the bottom row never wraps', () => {
    const origColumns = process.stdout.columns
    const origRows = process.stdout.rows
    const spinner = new Spinner()

    try {
      Object.defineProperty(process.stdout, 'columns', { value: 20, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true })

      spinner.fix('Fix: a very long command suggestion that exceeds 20 columns')
      const rendered = getLastRenderedBar()
      expect(rendered.startsWith('Fix: ')).toBe(true)
      expect(rendered.endsWith('Waiting ⦿')).toBe(true)
      expect(rendered.length).toBeLessThanOrEqual(19)
    } finally {
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true })
    }
  })

  it('supports listening(), watching(), and thinking() convenience aliases', () => {
    const spinner = new Spinner()
    spinner.thinking('Processing query', true)
    let output = getLastRenderedBar()
    expect(output).toContain('Processing query')
    expect(output.endsWith('Thinking ⦿')).toBe(true)

    spinner.watching(true)
    output = getLastRenderedBar()
    expect(output.endsWith('Watching ⦿')).toBe(true)

    spinner.listening(true)
    output = getLastRenderedBar()
    expect(output.endsWith('Watching ⦿')).toBe(true)
  })

  it('handles refresh with custom characters, colors, and columns fallback', () => {
    const spinner = new Spinner()

    // Custom glyph and green
    spinner.refresh('◉', 'green', 'Custom green')
    let output = getLastRenderedBar()
    expect(output).toContain('Custom green')
    expect(output).toContain('◉')
    expect(output.startsWith('Custom green')).toBe(true)
    expect(output.endsWith('Watching ◉')).toBe(true)

    // Orange color
    spinner.refresh(undefined, 'orange', 'Custom orange')
    output = getLastRenderedBar()
    expect(output).toContain('Custom orange')
    expect(output.endsWith('Thinking ⦿')).toBe(true)

    // Red color
    spinner.refresh(undefined, 'red', 'Custom red')
    output = getLastRenderedBar()
    expect(output).toContain('Custom red')
    expect(output.endsWith('Failed ⦿')).toBe(true)

    // Default message fallbacks when message is omitted
    spinner.refresh(undefined, 'red', '')
    output = getLastRenderedBar()
    expect(output).toContain('Failed')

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

  it('renders status bar with subtle dark gray background styling when color support is enabled', () => {
    const origLevel = (chalk as { level?: number }).level
    try {
      Object.defineProperty(chalk, 'level', { value: 3, configurable: true })
      const spinner = new Spinner()
      spinner.thinking('Analyzing command', true)
      const lastRawChunk = writtenChunks[writtenChunks.length - 1]
      expect(lastRawChunk).toContain('\x1b[48;2;48;48;48m')
    } finally {
      Object.defineProperty(chalk, 'level', { value: origLevel, configurable: true })
    }
  })

  it('renders interactive prompt mode in the status bar with cursor positioning', () => {
    const origColumns = process.stdout.columns
    const origRows = process.stdout.rows
    const spinner = new Spinner()

    try {
      Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true })

      spinner.prompt('list docker containers', 4)
      expect(spinner.isPrompting()).toBe(true)
      expect(spinner.getPromptText()).toBe('list docker containers')
      expect(spinner.getPromptCursor()).toBe(4)

      const lastChunk = writtenChunks[writtenChunks.length - 1]
      expect(lastChunk).toContain('> ')
      expect(lastChunk).toContain('list docker containers')
      expect(lastChunk).toContain('Ask')
      // Row 24, column = 1 + 2 (prefix length) + 4 (cursor) = 7
      expect(lastChunk).toContain('\x1b[24;7H')
      expect(lastChunk).toContain('\x1b[?25h')

      // Cursor bounds and scrolling for long input
      spinner.prompt('a'.repeat(100), 95)
      expect(spinner.getPromptCursor()).toBe(95)
      const longChunk = writtenChunks[writtenChunks.length - 1]
      expect(longChunk).toContain('> ')
      expect(longChunk).toContain('Ask')

      // End prompt resets prompting state
      spinner.endPrompt()
      expect(spinner.isPrompting()).toBe(false)
      expect(spinner.getPromptText()).toBe('')
      expect(spinner.getPromptCursor()).toBe(0)

      // State transitions reset prompt mode
      spinner.prompt('query')
      expect(spinner.isPrompting()).toBe(true)
      spinner.idle(true)
      expect(spinner.isPrompting()).toBe(false)
    } finally {
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true })
    }
  })

  it('renders multi-line responses in the status bar and collapses back to a single line', () => {
    const origColumns = process.stdout.columns
    const origRows = process.stdout.rows
    const spinner = new Spinner()

    try {
      Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true })

      // Single line response
      spinner.showResponse('Single line response from Hal')
      expect(spinner.isShowingResponse()).toBe(true)
      expect(spinner.getBarHeight()).toBe(1)
      let lastChunk = writtenChunks[writtenChunks.length - 1]
      expect(lastChunk).toContain('Single line response from Hal')
      expect(lastChunk).toContain('Response')

      // Multi-line response expands status bar
      const multiLine = 'First line of explanation\nSecond line with more details\nThird line concluding response'
      spinner.showResponse(multiLine)
      expect(spinner.isShowingResponse()).toBe(true)
      expect(spinner.getBarHeight()).toBe(3)
      lastChunk = writtenChunks[writtenChunks.length - 1]
      expect(lastChunk).toContain('First line of explanation')
      expect(lastChunk).toContain('Second line with more details')
      expect(lastChunk).toContain('Third line concluding response')
      expect(lastChunk).toContain('\x1b[22;1H')
      expect(lastChunk).toContain('\x1b[23;1H')
      expect(lastChunk).toContain('\x1b[24;1H')

      // Multi-line response with action command
      spinner.showResponse('Command explanation', 'Run: git status • Tab to accept • Alt+Enter to run')
      expect(spinner.isShowingResponse()).toBe(true)
      expect(spinner.getBarHeight()).toBe(2)
      lastChunk = writtenChunks[writtenChunks.length - 1]
      expect(lastChunk).toContain('Command explanation')
      expect(lastChunk).toContain('Run: git status')

      // Collapse response resets height and clears extra rows
      spinner.collapseResponse()
      expect(spinner.isShowingResponse()).toBe(false)
      expect(spinner.getBarHeight()).toBe(1)
      lastChunk = writtenChunks[writtenChunks.length - 1]
      expect(lastChunk).toContain('Watching')
    } finally {
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true })
    }
  })
})
