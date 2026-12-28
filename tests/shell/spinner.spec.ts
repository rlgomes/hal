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
import {
  Spinner,
  detectThemeFromColorFgBg,
  parseOsc11Theme
} from '../../src/shell/spinner'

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

  const getLastRenderedHeader = (): string => {
    if (writtenChunks.length === 0) return ''
    const last = writtenChunks[writtenChunks.length - 1]
    const clean = stripAnsi(last)
    const match = clean.match(/(┏.*┓)/)
    return match ? match[1] : clean
  }

  const getLastRenderedBar = (): string => {
    if (writtenChunks.length === 0) return ''
    const last = writtenChunks[writtenChunks.length - 1]
    const clean = stripAnsi(last)
    const match = clean.match(/^ (.*) $/)
    return match ? match[1] : clean
  }

  it('initializes in idle state and renders glowing green HAL eye on a 3-row inverted bottom bar', () => {
    const spinner = new Spinner()
    expect(spinner.isActive()).toBe(false)
    expect(spinner.getBarHeight()).toBe(3)

    spinner.idle(true)
    const header = getLastRenderedHeader()
    const rawClean = stripAnsi(writtenChunks[writtenChunks.length - 1])
    expect(header).toContain('Watching ⦿')
    expect(header).not.toContain('hal')
    expect(header).toContain('Watching')
    expect(header).toContain('⦿')
    expect(rawClean).not.toContain('┃')
    expect(rawClean).not.toContain('┃ >')
  })

  it('sets orange HAL eye when start() is called with default Thinking status and custom messages', () => {
    const spinner = new Spinner()
    spinner.start()
    expect(spinner.isActive()).toBe(true)
    let header = getLastRenderedHeader()
    expect(header).toContain('Thinking')
    expect(header).toContain('⦿')
    expect(header).toContain('<Ctrl + Space> to chat • Thinking ⦿')

    // Calling start() again while busy should be a no-op
    writtenChunks = []
    spinner.start('Different message')
    expect(writtenChunks.length).toBe(0)

    // Stop and restart with custom message
    spinner.stop()
    spinner.start('Analyzing codebase')
    header = getLastRenderedHeader()
    expect(header).toContain('Analyzing codebase • Thinking ⦿')
  })

  it('sets orange HAL eye and formats command when running() is called with dynamic width allocation', () => {
    const origColumns = process.stdout.columns
    const spinner = new Spinner()

    try {
      Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true })
      spinner.running('git status', true)
      expect(spinner.isActive()).toBe(true)
      let header = getLastRenderedHeader()
      expect(header).toContain("Running 'git status' • Working ⦿")

      // Uses up to half the available width (40 chars on 80 cols)
      spinner.stop()
      spinner.running('docker-compose up -d --build --remove-orphans', true)
      header = getLastRenderedHeader()
      expect(header).toContain("Running 'docker-compose up -d --build --remove...' • Working ⦿")

      // On wider terminals (e.g. 120 cols), does not truncate commands that fit in half width
      Object.defineProperty(process.stdout, 'columns', { value: 120, configurable: true })
      spinner.stop()
      spinner.running('docker-compose up -d --build --remove-orphans', true)
      header = getLastRenderedHeader()
      expect(header).toContain("Running 'docker-compose up -d --build --remove-orphans' • Working ⦿")

      // On narrower terminals (e.g. 50 cols), truncates cleanly to fit single line without wrapping
      Object.defineProperty(process.stdout, 'columns', { value: 50, configurable: true })
      spinner.stop()
      spinner.running('docker-compose up -d --build --remove-orphans', true)
      header = getLastRenderedHeader()
      expect(header).toContain("Running 'docker-compose up -d")
      expect(header).toContain('Working ⦿')

      // Handles empty or whitespace-only command
      spinner.stop()
      spinner.running('   ', true)
      header = getLastRenderedHeader()
      expect(header).toContain('Working ⦿')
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
    const header = getLastRenderedHeader()
    expect(header).toContain('Task failed • Failed ⦿')
  })

  it('sets orange HAL eye when fix() is called with fix message and Waiting status', () => {
    const spinner = new Spinner()
    spinner.fix('Fix: mkdir -p /tmp/foo • Ctrl+Enter to run')
    expect(spinner.isActive()).toBe(false)
    const header = getLastRenderedHeader()
    expect(header).toContain('Fix: mkdir -p /tmp/foo • Ctrl+Enter to run • Waiting ⦿')
  })

  it('renders red HAL eye when stop() is called with red color or default Error message', () => {
    const spinner = new Spinner()
    spinner.start()
    spinner.stop(undefined, 'red')
    expect(spinner.isActive()).toBe(false)
    let header = getLastRenderedHeader()
    expect(header).toContain('Failed')
    expect(header).toContain('Failed ⦿')

    // Calling stop when not busy is a no-op
    writtenChunks = []
    spinner.stop()
    expect(writtenChunks.length).toBe(0)

    // Stop with custom yellow/orange color
    spinner.start()
    spinner.stop(undefined, 'yellow', 'Warning')
    header = getLastRenderedHeader()
    expect(header).toContain('Warning • Waiting ⦿')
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

  it('renders left-aligned status on the single reserved bottom row', () => {
    const origColumns = process.stdout.columns
    const origRows = process.stdout.rows
    const spinner = new Spinner()

    try {
      Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: 30, configurable: true })

      spinner.setupScrollRegion()
      const setupChunk = writtenChunks[writtenChunks.length - 1]
      expect(setupChunk).toContain('\n\x1b[1A')
      expect(setupChunk).toContain('\x1b[1;27r')

      spinner.idle(true)
      const idleChunk = writtenChunks[writtenChunks.length - 1]
      expect(idleChunk).toContain('\x1b[28;1H')
      expect(idleChunk).toContain('\x1b[29;1H')
      expect(idleChunk).toContain('\x1b[30;1H')
      expect(idleChunk).toContain('\x1b[K')
      expect(stripAnsi(idleChunk)).toContain('Watching ⦿')
      expect(getLastRenderedHeader()).toContain('Watching ⦿')

      spinner.running('git status', true)
      const runningChunk = writtenChunks[writtenChunks.length - 1]
      expect(runningChunk).toContain('\x1b[28;1H')
      expect(runningChunk).toContain('\x1b[30;1H')
      expect(stripAnsi(runningChunk)).toContain("Running 'git status' • Working ⦿")

      // Pauses during alternate screen and resumes with scroll region + refresh
      writtenChunks = []
      spinner.pause()
      spinner.refresh()
      expect(writtenChunks.length).toBe(0)

      spinner.resume()
      expect(writtenChunks.length).toBe(2)
      expect(writtenChunks[0]).toContain('\x1b[1;27r')
      expect(writtenChunks[1]).toContain('\x1b[28;1H')
      expect(stripAnsi(writtenChunks[1])).toContain("Running 'git status' • Working ⦿")
    } finally {
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true })
    }
  })

  it('truncates long status messages so the single bottom row never wraps', () => {
    const origColumns = process.stdout.columns
    const origRows = process.stdout.rows
    const spinner = new Spinner()

    try {
      Object.defineProperty(process.stdout, 'columns', { value: 24, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true })

      spinner.fix('Fix: a very long command suggestion that exceeds 24 columns')
      const header = getLastRenderedHeader()
      expect(header).toContain('Fix')
      expect(header).toContain('Waiting ⦿')
    } finally {
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true })
    }
  })

  it('supports listening(), watching(), and thinking() convenience aliases', () => {
    const spinner = new Spinner()
    spinner.thinking('Processing query', true)
    let header = getLastRenderedHeader()
    expect(header).toContain('Processing query • Thinking ⦿')

    spinner.watching(true)
    header = getLastRenderedHeader()
    expect(header).toContain('Watching ⦿')

    spinner.listening(true)
    header = getLastRenderedHeader()
    expect(header).toContain('Watching ⦿')
  })

  it('handles refresh with custom characters, colors, and columns fallback', () => {
    const spinner = new Spinner()

    // Custom glyph and green
    spinner.refresh('◉', 'green', 'Custom green')
    let header = getLastRenderedHeader()
    expect(header).toContain('Custom green • Watching ◉')

    // Orange color
    spinner.refresh(undefined, 'orange', 'Custom orange')
    header = getLastRenderedHeader()
    expect(header).toContain('Custom orange • Thinking ⦿')

    // Red color
    spinner.refresh(undefined, 'red', 'Custom red')
    header = getLastRenderedHeader()
    expect(header).toContain('Custom red • Failed ⦿')

    // Default message fallbacks when message is omitted
    spinner.refresh(undefined, 'red', '')
    header = getLastRenderedHeader()
    expect(header).toContain('Failed')

    spinner.refresh(undefined, 'orange', '')
    header = getLastRenderedHeader()
    expect(header).toContain('Thinking')

    // Test columns fallback when process.stdout.columns is 0 or undefined
    const origColumns = process.stdout.columns
    try {
      Object.defineProperty(process.stdout, 'columns', { value: undefined, configurable: true })
      spinner.refresh()
      expect(getLastRenderedHeader().length).toBeGreaterThan(0)
    } finally {
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
    }
  })

  it('renders status bar with light gray background styling when color support is enabled', () => {
    const origLevel = (chalk as { level?: number }).level
    try {
      Object.defineProperty(chalk, 'level', { value: 3, configurable: true })
      const spinner = new Spinner()
      spinner.thinking('Analyzing command', true)
      const lastRawChunk = writtenChunks[writtenChunks.length - 1]
      expect(lastRawChunk).toContain('\x1b[48;2;228;228;228m')

      // Diagnosing failure uses orange/amber foreground (#d97706 -> 217, 119, 6)
      spinner.start('Diagnosing failure', true)
      const diagRaw = writtenChunks[writtenChunks.length - 1]
      expect(diagRaw).toContain('\x1b[38;2;217;119;6m')
      expect(stripAnsi(diagRaw)).toContain('Diagnosing failure')

      // Fix: keyword uses green foreground (#1b7f37 -> 27, 127, 55)
      spinner.fix('Fix: mkdir -p /tmp/foo • Tab to accept')
      const fixRaw = writtenChunks[writtenChunks.length - 1]
      expect(fixRaw).toContain('\x1b[38;2;27;127;55mFix:')
      expect(stripAnsi(fixRaw)).toContain('Fix: mkdir -p /tmp/foo')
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
      // Row 21 (above pinned 3-row bottom tab bar at 22..24), column = 3 (border + space) + 2 (prefix length) + 4 (cursor) = 9
      expect(lastChunk).toContain('\x1b[21;9H')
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

      // State transitions reset prompt mode and return barHeight to 3
      spinner.prompt('query')
      expect(spinner.isPrompting()).toBe(true)
      expect(spinner.getBarHeight()).toBe(5)
      spinner.idle(true)
      expect(spinner.isPrompting()).toBe(false)
      expect(spinner.getBarHeight()).toBe(3)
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
      expect(spinner.getBarHeight()).toBe(3)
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
      spinner.showResponse('Command explanation', 'Run: git status • Tab to accept • Ctrl+Enter to run')
      expect(spinner.isShowingResponse()).toBe(true)
      expect(spinner.getBarHeight()).toBe(3)
      lastChunk = writtenChunks[writtenChunks.length - 1]
      expect(lastChunk).toContain('Command explanation')
      expect(lastChunk).toContain('Run: git status')

      // Collapse response resets height and clears extra rows
      spinner.collapseResponse()
      expect(spinner.isShowingResponse()).toBe(false)
      expect(spinner.getBarHeight()).toBe(3)
      lastChunk = writtenChunks[writtenChunks.length - 1]
      expect(lastChunk).toContain('Watching')

      // Calling collapseResponse when already collapsed is a no-op
      writtenChunks = []
      spinner.collapseResponse()
      expect(writtenChunks.length).toBe(0)
    } finally {
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true })
    }
  })

  it('handles word wrapping, empty input, and truncation in showResponse', () => {
    const origColumns = process.stdout.columns
    const origRows = process.stdout.rows
    const spinner = new Spinner()

    try {
      Object.defineProperty(process.stdout, 'columns', { value: 60, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: 20, configurable: true })

      // Empty text shows Done
      spinner.showResponse('')
      expect(spinner.getResponseLines()).toEqual(['Done'])

      // Paragraphs with blank lines and long text wrapping into words
      const textWithGaps = 'First short line\n\n\nSecond very long line that will definitely exceed the maximum allowed width on a sixty column terminal and wrap nicely across multiple lines'
      spinner.showResponse(textWithGaps)
      const lines = spinner.getResponseLines()
      expect(lines.length).toBeGreaterThan(1)
      expect(lines[0]).toBe('First short line')

      // Increases in height up to 10 lines
      const line46 = 'a'.repeat(46)
      const linesWith6 = Array.from({ length: 6 }, () => line46).join('\n')
      spinner.showResponse(linesWith6)
      expect(spinner.getResponseLines().length).toBe(6)
      expect(spinner.getBarHeight()).toBe(6)
      expect(spinner.isResponseScrollable()).toBe(false)

      // When exceeding 10 lines, caps at 10 lines and becomes scrollable
      const linesWith15 = Array.from({ length: 15 }, (_, i) => `Line ${i + 1}`).join('\n')
      spinner.showResponse(linesWith15)
      expect(spinner.getResponseLines().length).toBe(10)
      expect(spinner.getBarHeight()).toBe(10)
      expect(spinner.isResponseScrollable()).toBe(true)
      expect(spinner.canScrollUp()).toBe(false)
      expect(spinner.canScrollDown()).toBe(true)
      expect(spinner.getResponseLines()[0]).toBe('Line 1')
      expect(spinner.getResponseLines()[9]).toBe('Line 10')

      // Scroll down
      spinner.scrollDown()
      expect(spinner.getScrollOffset()).toBe(1)
      expect(spinner.getResponseLines()[0]).toBe('Line 2')
      expect(spinner.getResponseLines()[9]).toBe('Line 11')
      expect(spinner.canScrollUp()).toBe(true)

      // Scroll up
      spinner.scrollUp()
      expect(spinner.getScrollOffset()).toBe(0)
      expect(spinner.getResponseLines()[0]).toBe('Line 1')

      // With actionMsg: strips code blocks and appends action line
      const codeWithText = 'Analysis output:\n```bash\necho "do not include code"\n```\nExtra line 1\nExtra line 2\nExtra line 3\nExtra line 4'
      spinner.showResponse(codeWithText, 'Run: ls • Tab to accept')
      const actionLines = spinner.getResponseLines()
      expect(actionLines[actionLines.length - 1]).toBe('Run: ls • Tab to accept')
      expect(actionLines.some(l => l.includes('do not include code'))).toBe(false)

      // Shrinking response height clears extra rows
      spinner.showResponse('One\nTwo\nThree\nFour\nFive')
      expect(spinner.getBarHeight()).toBe(5)
      spinner.showResponse('Short single line')
      expect(spinner.getBarHeight()).toBe(3)
    } finally {
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true })
    }
  })

  it('covers state transitions and guards with multi-line height and terminal edge cases', () => {
    const origColumns = process.stdout.columns
    const origRows = process.stdout.rows
    const spinner = new Spinner()

    try {
      Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true })

      // Calling refresh while in response mode delegates to renderResponse
      spinner.showResponse('Persisted response')
      writtenChunks = []
      spinner.refresh()
      expect(writtenChunks.length).toBeGreaterThan(0)
      expect(writtenChunks[writtenChunks.length - 1]).toContain('Persisted response')

      // Paused spinner suppresses refresh
      spinner.pause()
      writtenChunks = []
      spinner.refresh()
      expect(writtenChunks.length).toBe(0)
      spinner.resume()

      // Guards for idle() when in promptMode without force
      spinner.prompt('query in progress')
      spinner.idle(false)
      expect(spinner.isPrompting()).toBe(true)
      spinner.idle(true)
      expect(spinner.isPrompting()).toBe(false)

      // Guards for waiting() when busy without force
      spinner.start('Busy task')
      spinner.waiting('Pending fix', false)
      expect(spinner.isActive()).toBe(true)
      spinner.waiting('Pending fix', true)
      expect(spinner.isActive()).toBe(false)

      // State transitions clear extra rows when barHeight > 3
      spinner.showResponse('Line 1\nLine 2\nLine 3\nLine 4')
      expect(spinner.getBarHeight()).toBe(4)
      spinner.start('New task', true)
      expect(spinner.getBarHeight()).toBe(3)

      spinner.showResponse('Line 1\nLine 2\nLine 3\nLine 4')
      spinner.running('npm test', true)
      expect(spinner.getBarHeight()).toBe(3)

      spinner.showResponse('Line 1\nLine 2\nLine 3\nLine 4')
      spinner.waiting('Waiting msg', true)
      expect(spinner.getBarHeight()).toBe(3)

      spinner.showResponse('Line 1\nLine 2\nLine 3\nLine 4')
      spinner.error('Error occurred')
      expect(spinner.getBarHeight()).toBe(3)

      spinner.start('Busy again', true)
      spinner.showResponse('Line 1\nLine 2\nLine 3\nLine 4')
      spinner.start('Busy again 2', true)
      spinner.stop()
      expect(spinner.getBarHeight()).toBe(3)

      spinner.showResponse('Line 1\nLine 2\nLine 3\nLine 4')
      spinner.hide()
      expect(spinner.getBarHeight()).toBe(3)

      // Terminal with rows <= 1 early exit for applyScrollRegion
      Object.defineProperty(process.stdout, 'rows', { value: 1, configurable: true })
      spinner.applyScrollRegion()

      // saveCursor and restoreCursor helpers
      writtenChunks = []
      spinner.saveCursor()
      spinner.restoreCursor()
      expect(writtenChunks).toEqual(['\x1b7', '\x1b8'])

      // refresh with ANSI sequences in left message
      Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true })
      spinner.refresh(undefined, 'green', '\x1b[32mColored Message\x1b[0m')
      expect(getLastRenderedBar()).toContain('Colored Message')

      // refresh when columns is too narrow (targetWidth <= rightLen)
      Object.defineProperty(process.stdout, 'columns', { value: 10, configurable: true })
      spinner.refresh(undefined, 'green', 'Short')
      expect(getLastRenderedHeader()).toContain('Watching')
    } finally {
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true })
    }
  })

  it('renders hints next to status indicating shortcut to chat and escape when done', () => {
    const origColumns = process.stdout.columns
    const origRows = process.stdout.rows
    const spinner = new Spinner()

    try {
      Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true })

      // Idle normal mode hint (3-row inverted bottom bar with icon + state + shortcut to chat; no 'hal' name or '>')
      spinner.idle(true)
      let header = getLastRenderedHeader()
      expect(header).not.toContain('hal')
      expect(header).toContain('<Ctrl + Space> to chat • Watching ⦿')
      expect(header).not.toContain('Esc')
      expect(stripAnsi(writtenChunks[writtenChunks.length - 1])).not.toContain('┃')
      expect(stripAnsi(writtenChunks[writtenChunks.length - 1])).not.toContain('┃ >')

      spinner.prompt('my question')
      header = getLastRenderedHeader()
      expect(header).toContain('<Escape> to exit • Ask ⦿')
      expect(header).not.toContain('Ctrl+Space')
      expect(getLastRenderedBar()).toContain('> my question')

      spinner.showResponse('The response text')
      const lastRawChunk = writtenChunks[writtenChunks.length - 1]
      expect(stripAnsi(lastRawChunk)).toContain('<Escape> to exit • Response')

      // Custom shortcut hint
      spinner.setShortcutHint('alt+h')
      expect(spinner.getShortcutHint()).toBe('Alt + H')
      spinner.setShortcutHint('ctrl+space / alt+space')
      expect(spinner.getShortcutHint()).toBe('Ctrl/Alt + Space')
      spinner.setShortcutHint('ctrl+space / alt+h')
      expect(spinner.getShortcutHint()).toBe('Ctrl + Space / Alt + H')
      spinner.setShortcutHint('alt+h')
      spinner.idle(true)
      header = getLastRenderedHeader()
      expect(header).toContain('<Alt + H> to chat • Watching ⦿')
    } finally {
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true })
    }
  })

  it('renders chat window, expands up to 2/3 of screen height for longer output, and scrolls back with cursor keys', () => {
    const origColumns = process.stdout.columns
    const origRows = process.stdout.rows
    const spinner = new Spinner()

    try {
      Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true })

      // Initially prompt mode is 5 rows (delimiter + prompt + 3-row pinned bottom tab bar)
      spinner.prompt('first question', 14)
      expect(spinner.getBarHeight()).toBe(5)
      expect(spinner.isChatMode()).toBe(false)

      // User hits Enter: chat overlay expands to fit 1 prompt line (6 rows)
      spinner.addChatPrompt('first question')
      expect(spinner.isChatMode()).toBe(true)
      expect(spinner.getBarHeight()).toBe(6)
      expect(spinner.getChatHistory()).toEqual(['you › first question'])
      let lastChunk = stripAnsi(writtenChunks[writtenChunks.length - 1])
      expect(lastChunk).toContain('you › first question')
      expect(lastChunk).toContain('Thinking ⦿')

      // Response arrives: expands to 7 rows
      spinner.addChatResponse('First answer from Hal')
      expect(spinner.isChatMode()).toBe(true)
      expect(spinner.getBarHeight()).toBe(7)
      expect(spinner.getChatHistory()).toEqual(['you › first question', 'First answer from Hal'])
      lastChunk = stripAnsi(writtenChunks[writtenChunks.length - 1])
      expect(lastChunk).toContain('you › first question')
      expect(lastChunk).toContain('First answer from Hal')
      expect(lastChunk).toContain('Ask ⦿')

      // Continue chat: user types next prompt
      spinner.prompt('second question')
      lastChunk = writtenChunks[writtenChunks.length - 1]
      expect(lastChunk).toContain('second question')

      // User hits Enter on second question (3 history lines -> 8 rows)
      spinner.addChatPrompt('second question')
      expect(spinner.getBarHeight()).toBe(8)

      // Hal provides a 3-line response (6 total history lines -> 11 rows)
      const mediumResponse = 'Line 1\nLine 2\nLine 3'
      spinner.addChatResponse(mediumResponse)
      expect(spinner.getBarHeight()).toBe(11)
      expect(spinner.isChatScrollable()).toBe(false)

      // Hal provides another response that pushes history lines past 1/3 screen height (10 total lines -> 15-row dialog)
      spinner.addChatPrompt('third question')
      spinner.addChatResponse('Line A\nLine B\nLine C')
      expect(spinner.getBarHeight()).toBe(15)
      expect(spinner.isChatScrollable()).toBe(false)

      // Long response caps dialog at 2/3 of screen height (16 rows on 24-row terminal) and enables scrolling
      const longResponse = Array.from({ length: 16 }, (_, i) => `Detail ${i + 1}`).join('\n')
      spinner.addChatPrompt('fourth question')
      spinner.addChatResponse(longResponse)
      expect(spinner.getBarHeight()).toBe(16)
      expect(spinner.isChatScrollable()).toBe(true)
      expect(spinner.canScrollUp()).toBe(true)
      expect(spinner.canScrollDown()).toBe(false)

      // Cursor keys scroll back through history
      const initialOffset = spinner.getChatScrollOffset()
      expect(initialOffset).toBeGreaterThan(0)
      spinner.scrollUp()
      expect(spinner.getChatScrollOffset()).toBe(initialOffset - 1)
      expect(spinner.canScrollDown()).toBe(true)

      spinner.scrollDown()
      expect(spinner.getChatScrollOffset()).toBe(initialOffset)

      // Scrolling up beyond top stops at 0 and does not wrap
      spinner.scrollUp(100)
      expect(spinner.getChatScrollOffset()).toBe(0)
      expect(spinner.canScrollUp()).toBe(false)
      expect(spinner.scrollUp()).toBe(false)
      expect(spinner.getChatScrollOffset()).toBe(0)

      // Scrolling down beyond bottom stops at maxOffset and does not wrap
      spinner.scrollDown(100)
      expect(spinner.getChatScrollOffset()).toBe(initialOffset)
      expect(spinner.canScrollDown()).toBe(false)
      expect(spinner.scrollDown()).toBe(false)
      expect(spinner.getChatScrollOffset()).toBe(initialOffset)

      // Typing in prompt snaps view back to bottom
      spinner.scrollUp(2)
      expect(spinner.getChatScrollOffset()).toBe(initialOffset - 2)
      spinner.prompt('typing snaps to bottom')
      expect(spinner.getChatScrollOffset()).toBe(initialOffset)

      // Clear chat history shrinks an expanded dialog back to 5-line empty height
      spinner.clearChatHistory()
      expect(spinner.getBarHeight()).toBe(5)
      expect(spinner.isChatScrollable()).toBe(false)

      // Escape / collapseChat resets chat window back to 3-row status bar
      spinner.collapseChat()
      expect(spinner.getBarHeight()).toBe(3)
      expect(spinner.isChatMode()).toBe(false)
      expect(spinner.getChatHistory()).toEqual([])
    } finally {
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true })
    }
  })

  it('supports loadChatHistory and openChatView to restore previous prompts and responses', () => {
    const origColumns = process.stdout.columns
    const origRows = process.stdout.rows
    const spinner = new Spinner()

    try {
      Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true })

      spinner.loadChatHistory([
        { role: 'user', text: 'what is my ip?' },
        { role: 'hal', text: 'Your IP is 192.168.1.5', action: 'Run: ip a' }
      ])

      expect(spinner.getChatHistory()).toEqual([
        'you › what is my ip?',
        'Your IP is 192.168.1.5',
        'Run: ip a'
      ])
      expect(spinner.getChatHistoryEntries()).toEqual([
        { role: 'user', text: 'what is my ip?' },
        { role: 'hal', text: 'Your IP is 192.168.1.5' },
        { role: 'action', text: 'Run: ip a' }
      ])

      spinner.openChatView('draft question', 14)
      expect(spinner.isChatMode()).toBe(true)
      expect(spinner.getBarHeight()).toBe(8)

      const lastChunk = stripAnsi(writtenChunks[writtenChunks.length - 1])
      expect(lastChunk).toContain('Ask ⦿')
      expect(lastChunk).toContain('you › what is my ip?')
      expect(lastChunk).toContain('Your IP is 192.168.1.5')
      expect(lastChunk).toContain('Run: ip a')
      expect(lastChunk).toContain('> draft question')
    } finally {
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true })
    }
  })

  it('distinguishes wrapped user prompts from Hal responses starting with "> "', () => {
    const origColumns = process.stdout.columns
    const origRows = process.stdout.rows
    const spinner = new Spinner()

    try {
      Object.defineProperty(process.stdout, 'columns', { value: 40, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true })

      spinner.loadChatHistory([
        { role: 'user', text: 'this is a long user prompt that should wrap onto a second line cleanly' },
        { role: 'hal', text: '> Auto-executing: ls\n> Active Hal shell session:' }
      ])

      const entries = spinner.getChatHistoryEntries()
      const userEntries = entries.filter(e => e.role === 'user')
      const halEntries = entries.filter(e => e.role === 'hal')

      expect(userEntries.length).toBeGreaterThan(1)
      expect(userEntries[0].isContinuation).toBeUndefined()
      expect(userEntries[1].isContinuation).toBe(true)

      expect(halEntries).toEqual([
        { role: 'hal', text: '> Auto-executing: ls' },
        { role: 'hal', text: '> Active Hal shell session:' }
      ])

      const formatted = spinner.getChatHistory()
      expect(formatted[0].startsWith('you › ')).toBe(true)
      expect(formatted[1].startsWith('      ')).toBe(true)
      expect(formatted).toContain('> Auto-executing: ls')
      expect(formatted).toContain('> Active Hal shell session:')
    } finally {
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true })
    }
  })

  it('restores cursor correctly without extra line offset when collapsing multi-turn chat', () => {
    const origColumns = process.stdout.columns
    const origRows = process.stdout.rows
    const spinner = new Spinner()

    try {
      Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true })

      spinner.saveCursor()
      expect(writtenChunks).toContain('\x1b7')

      // Turn 1
      spinner.addChatPrompt('first prompt')
      spinner.addChatResponse('first response')
      expect(spinner.getBarHeight()).toBe(7)

      // Turn 2
      spinner.addChatPrompt('second prompt')
      spinner.addChatResponse('second response')
      expect(spinner.getBarHeight()).toBe(9)

      writtenChunks = []
      spinner.collapseChat()
      expect(spinner.getBarHeight()).toBe(3)
      expect(spinner.isChatMode()).toBe(false)

      const outputJoined = writtenChunks.join('')
      // \x1b8 restores directly to the terminal's saved cursor position when no overlay handler is set
      expect(outputJoined).toContain('\x1b8')
      expect(outputJoined).not.toContain('\x1b[1A')
      expect(outputJoined).not.toContain('\x1b[4A')
      expect(outputJoined).toContain('Watching')
    } finally {
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true })
    }
  })

  it('invokes overlayClearHandler instead of scrolling or blanking rows when collapsing chat overlay', () => {
    const origColumns = process.stdout.columns
    const origRows = process.stdout.rows
    const spinner = new Spinner()
    const clearedRanges: Array<{ startRow: number; endRow: number }> = []

    try {
      Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true })

      spinner.setOverlayClearHandler((startRow, endRow) => {
        clearedRanges.push({ startRow, endRow })
      })

      writtenChunks = []
      spinner.openChatView('', 0)
      // Empty chat dialog opens at 5 lines (delimiter + prompt + 3-row pinned bottom tab bar)
      expect(spinner.getBarHeight()).toBe(5)
      const openOutput = writtenChunks.join('')
      // Overlay should not push newlines to scroll the terminal
      expect(openOutput).not.toContain('\n\n')
      expect(stripAnsi(openOutput)).toContain('Ask ⦿')
      expect(openOutput).not.toContain('Ask hal anything...')
      expect(openOutput).not.toContain('┗━━━')
      expect(openOutput).toContain('\x1b[21;1H')
      expect(stripAnsi(openOutput)).toContain(' > ')

      // Once there is content, chat dialog fits only the text within it and caps at 2/3 of screen height on resize
      spinner.addChatPrompt('hello')
      expect(spinner.getBarHeight()).toBe(6)

      const manyLines = Array.from({ length: 28 }, (_, i) => `Line ${i + 1}`).join('\n')
      spinner.addChatResponse(manyLines)
      expect(spinner.getBarHeight()).toBe(16)

      Object.defineProperty(process.stdout, 'rows', { value: 45, configurable: true })
      spinner.prompt('', 0)
      expect(spinner.getBarHeight()).toBe(30)

      Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true })
      spinner.prompt('', 0)
      expect(spinner.getBarHeight()).toBe(16)

      spinner.collapseChat()
      expect(spinner.getBarHeight()).toBe(3)
      expect(clearedRanges[clearedRanges.length - 1]).toEqual({ startRow: 9, endRow: 21 })
    } finally {
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true })
    }
  })

  it('covers chat overlay helpers, thinking state, narrow headers, horizontal prompt scrolling, and color rendering', () => {
    const origColumns = process.stdout.columns
    const origRows = process.stdout.rows
    const origLevel = chalk.level
    const spinner = new Spinner()

    try {
      Object.defineProperty(process.stdout, 'columns', { value: 30, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true })
      chalk.level = 3

      // Empty prompt fallback, action with fenced code block, and empty response -> Done
      spinner.addChatPrompt('')
      spinner.addChatResponse('```bash\nls -la\n```\nListing files', 'Run: ls -la')
      spinner.addChatResponse('')
      spinner.addChatResponse('> Auto-executing: ls')

      expect(spinner.getResponseLines()).toContain('you › ')
      expect(spinner.getAllResponseLines()).toContain('Listing files')
      expect(spinner.getAllResponseLines()).toContain('Run: ls -la')
      expect(spinner.getAllResponseLines()).toContain('Done')
      expect(spinner.getAllResponseLines()).toContain('> Auto-executing: ls')
      expect(spinner.isResponseScrollable()).toBe(false)
      expect(spinner.getScrollOffset()).toBe(0)

      // Horizontal scrolling when prompt text exceeds narrow terminal width
      const longPrompt = 'this is a very long prompt string that exceeds thirty columns'
      spinner.prompt(longPrompt, longPrompt.length)
      let lastChunk = writtenChunks[writtenChunks.length - 1]
      expect(lastChunk).toContain('───')
      expect(lastChunk).toContain('Ask')

      // Thinking indicator inside chat overlay
      spinner.setChatThinking('Analyzing')
      lastChunk = writtenChunks[writtenChunks.length - 1]
      expect(lastChunk).toContain('... Analyzing')
      expect(lastChunk).toContain('Thinking')

      // Clear chat history while open resets display cleanly without placeholder
      spinner.clearChatHistory()
      expect(spinner.getChatHistory()).toEqual([])
      expect(spinner.getChatScrollOffset()).toBe(0)
      lastChunk = stripAnsi(writtenChunks[writtenChunks.length - 1])
      expect(lastChunk).not.toContain('Ask hal anything...')
      expect(lastChunk).not.toContain('Listing files')

      // Collapse via collapseResponse() while in chat mode after clearChatHistory()
      writtenChunks = []
      spinner.collapseResponse()
      expect(spinner.isChatMode()).toBe(false)
      expect(spinner.getBarHeight()).toBe(3)
      expect(writtenChunks.join('')).toContain('\x1b8')
      expect(getLastRenderedHeader()).toContain('Watching ⦿')
    } finally {
      chalk.level = origLevel
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true })
    }
  })

  it('renders security alert dialog overlay with red Warning status, scrolling, and collapse', () => {
    const origColumns = process.stdout.columns
    const origRows = process.stdout.rows
    const origLevel = chalk.level
    const spinner = new Spinner()

    try {
      Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true })
      chalk.level = 3

      const alertBody = [
        'Hal detected potentially harmful or deceptive command execution!',
        '  Command: rm -fr ~/.hal',
        '',
        '  Issues Identified:',
        '   • [CRITICAL] Destructive command: Recursively deletes root directory, home directory, or parent directory contents.',
        '   • [HIGH] Extra issue to make the alert dialog scrollable across multiple lines.',
        '  Corrected Command to Execute: ls ~/.hal'
      ].join('\n')

      spinner.showAlert(alertBody, 'Do you want to proceed with executing this command? (y/N) ', 'Warning', 'red')
      expect(spinner.isAlertMode()).toBe(true)
      expect(spinner.isShowingResponse()).toBe(true)
      // Fits content height cleanly on a tall terminal (no wasted rows)
      expect(spinner.getBarHeight()).toBeGreaterThanOrEqual(8)
      expect(spinner.canScrollUp()).toBe(false)
      expect(spinner.canScrollDown()).toBe(false)

      let lastChunk = writtenChunks[writtenChunks.length - 1]
      expect(lastChunk).toContain('──')
      expect(lastChunk).not.toContain('┗━━━')
      expect(lastChunk).toContain('Warning')
      expect(lastChunk).toContain('Hal detected potentially harmful')
      expect(lastChunk).toContain('Do you want to proceed with executing this command? (y/N) ')

      // On a shorter terminal, caps at 2/3 of screen height (6 rows on 10-row terminal) and enables scrolling
      Object.defineProperty(process.stdout, 'rows', { value: 10, configurable: true })
      spinner.showAlert(alertBody, 'Do you want to proceed with executing this command? (y/N) ', 'Warning', 'red')
      expect(spinner.getBarHeight()).toBe(6)
      expect(spinner.canScrollUp()).toBe(false)
      expect(spinner.canScrollDown()).toBe(true)

      // Scroll down and back up inside the alert overlay
      expect(spinner.scrollDown()).toBe(true)
      expect(spinner.getScrollOffset()).toBe(1)
      expect(spinner.canScrollUp()).toBe(true)
      expect(spinner.scrollUp()).toBe(true)
      expect(spinner.getScrollOffset()).toBe(0)
      expect(spinner.scrollUp()).toBe(false)

      // Short warning only expands to the 6 rows needed (delimiter + 1 line + prompt + 3-row header)
      Object.defineProperty(process.stdout, 'columns', { value: 25, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true })
      spinner.showAlert('Short warning', 'Proceed? (y/N) ', 'Warning', 'orange')
      expect(spinner.getBarHeight()).toBe(6)
      lastChunk = writtenChunks[writtenChunks.length - 1]
      expect(lastChunk).toContain('Warning')

      // Collapse via collapseResponse() delegates to collapseAlert()
      spinner.collapseResponse()
      expect(spinner.isAlertMode()).toBe(false)
      expect(spinner.getBarHeight()).toBe(3)
    } finally {
      chalk.level = origLevel
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true })
    }
  })

  it('detects terminal light/dark theme from COLORFGBG and OSC 11 and switches background gray palette', () => {
    const origLevel = chalk.level
    const spinner = new Spinner()

    try {
      chalk.level = 3

      // COLORFGBG parsing
      expect(detectThemeFromColorFgBg('15;0')).toBe('dark')
      expect(detectThemeFromColorFgBg('15;default;0')).toBe('dark')
      expect(detectThemeFromColorFgBg('0;15')).toBe('light')
      expect(detectThemeFromColorFgBg('0;7')).toBe('light')
      expect(detectThemeFromColorFgBg('')).toBeUndefined()
      expect(detectThemeFromColorFgBg('invalid')).toBeUndefined()

      // OSC 11 parsing (BEL and ST terminators, compound input stripping)
      expect(parseOsc11Theme('\x1b]11;rgb:1e1e/1e1e/2e2e\x07')).toEqual({
        theme: 'dark',
        bgHex: '#272736',
        cleaned: ''
      })
      expect(parseOsc11Theme('\x1b]11;rgb:ffff/ffff/ffff\x1b\\')).toEqual({
        theme: 'light',
        bgHex: '#f2f2f2',
        cleaned: ''
      })
      expect(parseOsc11Theme('\x1b]11;rgb:10/10/10\x07hello')).toEqual({
        theme: 'dark',
        bgHex: '#1a1a1a',
        cleaned: 'hello'
      })

      // Default is light theme (#e4e4e4 -> 228, 228, 228)
      expect(spinner.getTheme()).toBe('light')
      spinner.idle(true)
      expect(writtenChunks[writtenChunks.length - 1]).toContain('\x1b[48;2;228;228;228m')

      // Switching to dark theme repaints with darker gray background (#2b2b2b -> 43, 43, 43)
      spinner.setTheme('dark')
      expect(spinner.getTheme()).toBe('dark')
      expect(writtenChunks[writtenChunks.length - 1]).toContain('\x1b[48;2;43;43;43m')

      // Dark theme also applies to chat dialog and alert overlay
      spinner.addChatPrompt('hello dark mode')
      expect(writtenChunks[writtenChunks.length - 1]).toContain('\x1b[48;2;43;43;43m')

      spinner.showAlert('Alert body', 'Proceed? (y/N) ')
      expect(writtenChunks[writtenChunks.length - 1]).toContain('\x1b[48;2;43;43;43m')

      // Switching back to light theme repaints alert with light gray background
      spinner.setTheme('light')
      expect(spinner.getTheme()).toBe('light')
      expect(writtenChunks[writtenChunks.length - 1]).toContain('\x1b[48;2;228;228;228m')
    } finally {
      chalk.level = origLevel
    }
  })

  it('minimizes chat while thinking without losing history and reopens cleanly', () => {
    const origColumns = process.stdout.columns
    const origRows = process.stdout.rows
    const spinner = new Spinner()

    try {
      Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true })

      spinner.addChatPrompt('are there other sessions running?')
      expect(spinner.isChatMode()).toBe(true)
      expect(spinner.getBarHeight()).toBe(6)

      // Minimize to 3-row Thinking status bar while preserving chat history
      spinner.minimizeChat('are there other sessions running?')
      expect(spinner.isChatMode()).toBe(false)
      expect(spinner.isActive()).toBe(true)
      expect(spinner.getBarHeight()).toBe(3)
      expect(spinner.getChatHistory()).toEqual(['you › are there other sessions running?'])
      expect(getLastRenderedHeader()).toContain('Thinking ⦿')

      // Live thinking updates refresh the 3-row status bar while minimized
      spinner.setChatThinking('Checking sessions')
      expect(getLastRenderedHeader()).toContain('Checking sessions')
      expect(getLastRenderedHeader()).toContain('Thinking ⦿')

      // Reopening restores chat overlay in thinking state
      spinner.reopenChatThinking()
      expect(spinner.isChatMode()).toBe(true)
      expect(spinner.getBarHeight()).toBe(6)
      expect(stripAnsi(writtenChunks[writtenChunks.length - 1])).toContain('you › are there other sessions running?')

      // Minimizing again then delivering response reopens chat dialog with both prompt and response
      spinner.minimizeChat('are there other sessions running?')
      spinner.addChatResponse('Yes, 2 other sessions are active.')
      expect(spinner.isChatMode()).toBe(true)
      expect(spinner.getBarHeight()).toBe(7)
      expect(spinner.getChatHistory()).toEqual([
        'you › are there other sessions running?',
        'Yes, 2 other sessions are active.'
      ])
    } finally {
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true })
    }
  })

  it('uses explicit cursor coordinates instead of DECSC/DECRC when cursorPositionProvider is configured', () => {
    const spinner = new Spinner()
    let cursorPos = { row: 4, col: 12 }

    spinner.setCursorPositionProvider(() => cursorPos)
    writtenChunks.length = 0

    spinner.setupScrollRegion()
    spinner.applyScrollRegion()
    spinner.idle(true)
    spinner.saveCursor()
    cursorPos = { row: 9, col: 3 }
    spinner.restoreCursor()
    spinner.restoreCursor()
    spinner.hide()

    const combined = writtenChunks.join('')
    expect(combined).not.toContain('\x1b7')
    expect(combined).not.toContain('\x1b8')
    expect(combined).toContain('\x1b[4;12H')
    expect(combined).toContain('\x1b[9;3H')
  })

  it('covers top-bar overflow tabs, paused render paths, position getters/setters, and edge cases', () => {
    const origColumns = process.stdout.columns
    const origRows = process.stdout.rows
    const spinner = new Spinner('top')
    const stateChanges: number[] = []

    try {
      Object.defineProperty(process.stdout, 'columns', { value: 40, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true })

      // detectThemeFromColorFgBg out-of-range background index
      expect(detectThemeFromColorFgBg('15;256')).toBeUndefined()

      // getPosition / setPosition / setShortcutHint default
      expect(spinner.getPosition()).toBe('top')
      spinner.setPosition('bottom')
      expect(spinner.getPosition()).toBe('bottom')
      spinner.setPosition('top')
      spinner.setShortcutHint('none')
      spinner.setShortcutHint(undefined)

      // Many tabs in narrow width triggers compact windowing with ‹ and › indicators + truncation
      const manyTabs = Array.from({ length: 20 }, (_, idx) => ({
        index: idx + 1,
        label: `very-long-workspace-name-${idx + 1}`,
        active: idx === 10,
        color: 'green' as const,
        hasActivity: idx === 0
      }))
      spinner.setTabBarProvider(() => manyTabs)
      spinner.setStateChangeHandler(() => stateChanges.push(1))
      spinner.setCursorHiddenProvider(() => true)

      writtenChunks.length = 0
      spinner.idle(true)
      const narrowTop = stripAnsi(writtenChunks.join(''))
      expect(narrowTop).toContain('‹')
      expect(narrowTop).toContain('›')

      // Extremely narrow terminal where even single active compact tab cannot fit
      Object.defineProperty(process.stdout, 'columns', { value: 15, configurable: true })
      spinner.idle(true)

      // Bottom-bar overflow windowing (formatTabStrip) with ‹ and › indicators + narrow fallback
      spinner.setPosition('bottom')
      Object.defineProperty(process.stdout, 'columns', { value: 40, configurable: true })
      writtenChunks.length = 0
      spinner.idle(true)
      const narrowBottom = stripAnsi(writtenChunks.join(''))
      expect(narrowBottom).toContain('‹')
      expect(narrowBottom).toContain('›')
      Object.defineProperty(process.stdout, 'columns', { value: 15, configurable: true })
      spinner.idle(true)
      spinner.setPosition('top')

      // Restore normal width
      Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true })

      // Multi-line response in top position (covers setBarHeight top branch and getChatHistory outside chatMode)
      spinner.showResponse('Line 1\nLine 2\nLine 3')
      expect(Array.isArray(spinner.getChatHistory())).toBe(true)

      // Paused renderResponse / renderAlert / renderChat notify stateChangeHandler
      spinner.pause()
      const beforePaused = stateChanges.length
      spinner.showResponse('Paused response')
      expect(stateChanges.length).toBeGreaterThan(beforePaused)

      spinner.showAlert('Paused alert', '', 'Warning', 'red')
      spinner.refresh()
      spinner.collapseResponse()
      spinner.prompt('')
      spinner.addChatPrompt('First line of a very long prompt that wraps onto a continuation line across the dialog width')
      spinner.resume()

      // Alert without prompt hides cursor and refresh() in alertMode delegates to renderAlert
      writtenChunks.length = 0
      spinner.showAlert('Alert without prompt', '', 'Warning', 'red')
      expect(writtenChunks.join('')).toContain('\x1b[?25l')
      writtenChunks.length = 0
      spinner.refresh()
      expect(stripAnsi(writtenChunks.join(''))).toContain('Alert without prompt')
      spinner.collapseResponse()

      // Chat continuation lines and minimizeChat when not in chatMode
      spinner.prompt('')
      spinner.addChatPrompt('A'.repeat(120))
      expect(stripAnsi(writtenChunks.join(''))).toContain('you › ')
      spinner.collapseResponse()
      spinner.minimizeChat('background query')
      expect(spinner.getStatus()).toBe('Thinking')

      // Empty header border row fallback and bottom-row cursorHiddenProvider
      spinner.setTabBarProvider(() => [])
      spinner.setPosition('bottom')
      spinner.idle(true)
      expect(writtenChunks.join('').endsWith('\x1b[?25h')).toBe(false)
    } finally {
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true })
    }
  })

  it('keeps 2-line tab shape with curled-up sides across expanded top dialogs (prompt, chat, alert, and no-tabs)', () => {
    const origColumns = process.stdout.columns
    const origRows = process.stdout.rows
    const spinner = new Spinner('top')
    const extractRow = (raw: string, row: number): string => {
      const marker = `\x1b[${row};1H`
      const start = raw.indexOf(marker)
      if (start === -1) return ''
      const rest = raw.slice(start + marker.length)
      const end = rest.indexOf('\x1b[K')
      return stripAnsi(end === -1 ? rest : rest.slice(0, end))
    }

    try {
      Object.defineProperty(process.stdout, 'columns', { value: 90, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true })
      spinner.setTabBarProvider(() => [
        { index: 1, label: 'bash', active: true, color: 'green' },
        { index: 2, label: 'logs', active: false, color: 'orange' }
      ])

      // Prompt mode expands to 5 rows: pinned 3-line tab header on rows 1-3, prompt on row 4, delimiter on row 5
      writtenChunks.length = 0
      spinner.prompt('list files')
      expect(spinner.getBarHeight()).toBe(5)
      const promptRaw = writtenChunks[writtenChunks.length - 1]
      expect(extractRow(promptRaw, 1).startsWith('╭───────────╮╭───────────╮')).toBe(true)
      expect(extractRow(promptRaw, 1).endsWith(' ')).toBe(true)
      expect(extractRow(promptRaw, 2).startsWith('│ ● 1: bash ││ ● 2: logs │')).toBe(true)
      expect(extractRow(promptRaw, 2)).toContain('Ask')
      expect(extractRow(promptRaw, 2).endsWith(' ')).toBe(true)
      expect(extractRow(promptRaw, 3).startsWith('╯           ╰─────────────')).toBe(true)
      expect(extractRow(promptRaw, 3).endsWith('─')).toBe(true)
      expect(extractRow(promptRaw, 4).startsWith(' > list files')).toBe(true)
      expect(extractRow(promptRaw, 4).endsWith(' ')).toBe(true)
      expect(extractRow(promptRaw, 5).startsWith('───')).toBe(true)

      // Chat mode with history keeps 3-line tab header pinned at rows 1-3, history + prompt + delimiter below
      writtenChunks.length = 0
      spinner.addChatPrompt('hello')
      spinner.addChatResponse('Hi there!')
      expect(spinner.getBarHeight()).toBe(7)
      const chatRaw = writtenChunks[writtenChunks.length - 1]
      expect(extractRow(chatRaw, 1).startsWith('╭───────────╮╭───────────╮')).toBe(true)
      expect(extractRow(chatRaw, 1).endsWith(' ')).toBe(true)
      expect(extractRow(chatRaw, 2).startsWith('│ ● 1: bash ││ ● 2: logs │')).toBe(true)
      expect(extractRow(chatRaw, 2).endsWith(' ')).toBe(true)
      expect(extractRow(chatRaw, 3).startsWith('╯           ╰─────────────')).toBe(true)
      expect(extractRow(chatRaw, 3).endsWith('─')).toBe(true)
      expect(extractRow(chatRaw, 4)).toContain('you › hello')
      expect(extractRow(chatRaw, 5)).toContain('Hi there!')
      expect(extractRow(chatRaw, 6).startsWith(' > ')).toBe(true)
      expect(extractRow(chatRaw, 7).startsWith('───')).toBe(true)

      // Collapsing chat returns to 3-line top status bar with straight horizontal ends
      writtenChunks.length = 0
      spinner.collapseChat()
      expect(spinner.getBarHeight()).toBe(3)
      const collapsedRaw = writtenChunks[writtenChunks.length - 1]
      expect(extractRow(collapsedRaw, 1).startsWith('╭───────────╮╭───────────╮')).toBe(true)
      expect(extractRow(collapsedRaw, 1).endsWith(' ')).toBe(true)
      expect(extractRow(collapsedRaw, 2).startsWith('│ ● 1: bash ││ ● 2: logs │')).toBe(true)
      expect(extractRow(collapsedRaw, 2).endsWith(' ')).toBe(true)
      expect(extractRow(collapsedRaw, 3).startsWith('╯           ╰─────────────')).toBe(true)
      expect(extractRow(collapsedRaw, 3).endsWith('─')).toBe(true)

      // Alert dialog also keeps 3-line tab header pinned at rows 1-3 with delimiter at bottom
      writtenChunks.length = 0
      spinner.showAlert('Dangerous command detected', 'Proceed? [y/N]: ', 'Warning', 'red')
      expect(spinner.getBarHeight()).toBe(6)
      const alertRaw = writtenChunks[writtenChunks.length - 1]
      expect(extractRow(alertRaw, 1).startsWith('╭───────────╮╭───────────╮')).toBe(true)
      expect(extractRow(alertRaw, 1).endsWith(' ')).toBe(true)
      expect(extractRow(alertRaw, 2).startsWith('│ ● 1: bash ││ ● 2: logs │')).toBe(true)
      expect(extractRow(alertRaw, 2)).toContain('Warning')
      expect(extractRow(alertRaw, 2).endsWith(' ')).toBe(true)
      expect(extractRow(alertRaw, 3).startsWith('╯           ╰─────────────')).toBe(true)
      expect(extractRow(alertRaw, 3).endsWith('─')).toBe(true)
      expect(extractRow(alertRaw, 4)).toContain('Dangerous command detected')
      expect(extractRow(alertRaw, 5)).toContain('Proceed? [y/N]: ')
      expect(extractRow(alertRaw, 6).startsWith('───')).toBe(true)
      spinner.collapseAlert()

      // Collapsed top bar without tabs also has straight horizontal ends
      spinner.setTabBarProvider(() => [])
      writtenChunks.length = 0
      spinner.idle(true)
      const collapsedNoTabsRaw = writtenChunks[writtenChunks.length - 1]
      expect(extractRow(collapsedNoTabsRaw, 3).startsWith('───')).toBe(true)
      expect(extractRow(collapsedNoTabsRaw, 3).endsWith('───')).toBe(true)

      // Expanded top prompt without tabs has straight horizontal ends
      writtenChunks.length = 0
      spinner.prompt('no tabs')
      const noTabsRaw = writtenChunks[writtenChunks.length - 1]
      expect(extractRow(noTabsRaw, 1).startsWith(' ')).toBe(true)
      expect(extractRow(noTabsRaw, 1).endsWith(' ')).toBe(true)
      expect(extractRow(noTabsRaw, 2).startsWith(' ')).toBe(true)
      expect(extractRow(noTabsRaw, 2).endsWith(' ')).toBe(true)
      expect(extractRow(noTabsRaw, 3).startsWith('───')).toBe(true)
      expect(extractRow(noTabsRaw, 3).endsWith('───')).toBe(true)

      // Compact 3-row terminal fallback in top prompt mode
      Object.defineProperty(process.stdout, 'rows', { value: 3, configurable: true })
      writtenChunks.length = 0
      spinner.prompt('compact')
      const compactRaw = writtenChunks[writtenChunks.length - 1]
      expect(extractRow(compactRaw, 1).startsWith(' ')).toBe(true)
      expect(extractRow(compactRaw, 2)).toContain('Ask')
      expect(extractRow(compactRaw, 3)).toContain('> compact')

      // Tiny 2-row terminal fallback in top prompt mode
      Object.defineProperty(process.stdout, 'rows', { value: 2, configurable: true })
      writtenChunks.length = 0
      spinner.prompt('tiny')
      const tinyRaw = writtenChunks[writtenChunks.length - 1]
      expect(extractRow(tinyRaw, 1).startsWith(' ')).toBe(true)
      expect(extractRow(tinyRaw, 2)).toContain('> tiny')

      // Bottom mode 3-row, 2-row, and 1-row fallbacks in prompt mode + overflow tabs
      const bottomPromptSpinner = new Spinner('bottom')
      bottomPromptSpinner.setTabBarProvider(() => [
        { index: 1, label: 'bash', active: true, color: 'green' },
        { index: 2, label: 'logs', active: false, color: 'green' },
        { index: 3, label: 'extra1', active: false, color: 'green' },
        { index: 4, label: 'extra2', active: false, color: 'green' }
      ])
      Object.defineProperty(process.stdout, 'columns', { value: 18, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: 3, configurable: true })
      writtenChunks.length = 0
      bottomPromptSpinner.prompt('bot3')
      expect(extractRow(writtenChunks[writtenChunks.length - 1], 1)).toContain('> bot3')

      bottomPromptSpinner.setTabBarProvider(() => [
        { index: 1, label: 't1', active: false, color: 'green' },
        { index: 2, label: 't2', active: false, color: 'green' },
        { index: 3, label: 't3', active: true, color: 'green' },
        { index: 4, label: 't4', active: false, color: 'green' },
        { index: 5, label: 't5', active: false, color: 'green' },
        { index: 6, label: 't6', active: false, color: 'green' },
        { index: -1, label: '+', active: false, isAddButton: true }
      ])
      Object.defineProperty(process.stdout, 'columns', { value: 22, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: 10, configurable: true })
      bottomPromptSpinner.idle(true)
      expect(stripAnsi(writtenChunks[writtenChunks.length - 1])).toContain('‹')
      expect(stripAnsi(writtenChunks[writtenChunks.length - 1])).toContain('›')

      Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true })
      bottomPromptSpinner.setTabBarProvider(() => [
        { index: 1, label: 't1', active: true, color: 'green' },
        { index: -1, label: '+', active: false, isAddButton: true }
      ])
      bottomPromptSpinner.say('Voice with tabs', { color: 'green', ttlMs: 0 })
      expect(stripAnsi(writtenChunks[writtenChunks.length - 1])).toContain('Voice with tabs')

      Object.defineProperty(process.stdout, 'rows', { value: 2, configurable: true })
      bottomPromptSpinner.showAlert('Tiny alert', 'Proceed? ', 'Warning', 'red')
      bottomPromptSpinner.collapseAlert()

      // Top 3-row alert without prompt row
      const topAlertSpinner = new Spinner('top')
      Object.defineProperty(process.stdout, 'rows', { value: 3, configurable: true })
      topAlertSpinner.showAlert('Tiny top alert', 'Proceed? ', 'Warning', 'red')
      topAlertSpinner.collapseAlert()
      topAlertSpinner.hide()

      Object.defineProperty(process.stdout, 'rows', { value: 2, configurable: true })
      writtenChunks.length = 0
      bottomPromptSpinner.prompt('bot2')
      expect(extractRow(writtenChunks[writtenChunks.length - 1], 1)).toContain('> bot2')

      Object.defineProperty(process.stdout, 'rows', { value: 1, configurable: true })
      writtenChunks.length = 0
      bottomPromptSpinner.prompt('bot1')
      expect(extractRow(writtenChunks[writtenChunks.length - 1], 1)).toContain('> bot1')
      expect(bottomPromptSpinner.getTabBarHitTargets()).toEqual([])

      // Chat overlay empty framed row when barHeight exceeds visible lines
      Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true })
      bottomPromptSpinner.openChatView('', 0)
      ;(bottomPromptSpinner as unknown as { barHeight: number; renderChat: () => void }).barHeight = 10
      ;(bottomPromptSpinner as unknown as { renderChat: () => void }).renderChat()

      // Narrow terminal with mergeIndex tab to cover compact merge label branch
      Object.defineProperty(process.stdout, 'columns', { value: 20, configurable: true })
      bottomPromptSpinner.setTabBarProvider(() => [
        { index: 1, label: 'alpha', active: true, mergeIndex: 2 },
        { index: 2, label: 'beta', active: false },
      ])
      bottomPromptSpinner.start('Narrow merge', 'yellow')
      expect(
        (bottomPromptSpinner as unknown as { applyInverseSelection: (s: string, f: number, t: number) => string }).applyInverseSelection(
          '\x1b[31mhello\x1b[0m',
          1,
          10,
        ),
      ).toContain('\x1b[7m')
      bottomPromptSpinner.hide()
    } finally {
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true })
    }
  })

  it('highlights active tab with bold high-contrast text and vivid border while dimming inactive tabs', () => {
    const origColumns = process.stdout.columns
    const origRows = process.stdout.rows
    const origChalkLevel = chalk.level

    try {
      chalk.level = 3
      Object.defineProperty(process.stdout, 'columns', { value: 100, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true })

      const tabs = [
        { index: 1, label: 'hal', active: true, color: 'green' as const },
        { index: 2, label: 'api', active: false, color: 'green' as const }
      ]

      // Top bar (light theme)
      const topSpinner = new Spinner('top')
      topSpinner.setTheme('light')
      topSpinner.setTabBarProvider(() => tabs)
      topSpinner.idle(true)
      const lightTopRaw = writtenChunks[writtenChunks.length - 1]
      // Dialog line in blue/cyan accent (#00668c -> 0;102;140)
      expect(lightTopRaw).toContain('\x1b[38;2;0;102;140m─')
      // Lighter bold active tab border (#1f90b8 -> 31;144;184), bold black text (0;0;0), no separate tab bg override
      expect(lightTopRaw).toContain('\x1b[1m\x1b[38;2;31;144;184m╭──────────╮')
      expect(lightTopRaw).not.toContain('\x1b[48;2;255;255;255m')
      expect(lightTopRaw).toContain('\x1b[1m\x1b[38;2;0;0;0m1: hal')
      // Dimmed inactive tab border and message-colored inactive tab text
      expect(lightTopRaw).toContain('\x1b[2m\x1b[38;2;168;168;168m╭──────────╮')
      expect(lightTopRaw).toContain('\x1b[38;2;31;31;31m2: api')

      // Top bar (dark theme)
      topSpinner.setTheme('dark')
      const darkTopRaw = writtenChunks[writtenChunks.length - 1]
      // Dialog line in cyan accent (#56d4dd -> 86;212;221)
      expect(darkTopRaw).toContain('\x1b[38;2;86;212;221m─')
      // Lighter bold active tab border (#9bf4fb -> 155;244;251), bold white text (255;255;255)
      expect(darkTopRaw).toContain('\x1b[1m\x1b[38;2;155;244;251m╭──────────╮')
      expect(darkTopRaw).not.toContain('\x1b[48;2;28;62;72m')
      expect(darkTopRaw).toContain('\x1b[1m\x1b[38;2;255;255;255m1: hal')

      // Top dialog prompt uses accent color for horizontal rule
      topSpinner.prompt('hi')
      const darkTopPromptRaw = writtenChunks[writtenChunks.length - 1]
      expect(darkTopPromptRaw).toContain('\x1b[38;2;86;212;221m─')
      topSpinner.idle(true)

      // Bottom bar (dark theme, 3-row inverted tabs)
      const bottomSpinner = new Spinner('bottom')
      bottomSpinner.setTheme('dark')
      bottomSpinner.setTabBarProvider(() => tabs)
      bottomSpinner.idle(true)
      const darkBottomRaw = writtenChunks[writtenChunks.length - 1]
      expect(darkBottomRaw).toContain('\x1b[38;2;86;212;221m─')
      expect(darkBottomRaw).toContain('\x1b[1m\x1b[38;2;155;244;251m│')
      expect(darkBottomRaw).toContain('\x1b[1m\x1b[38;2;155;244;251m╰')
      expect(darkBottomRaw).not.toContain('\x1b[48;2;28;62;72m')
      expect(darkBottomRaw).toContain('\x1b[1m\x1b[38;2;255;255;255m1: hal')
      expect(darkBottomRaw).toContain('\x1b[38;2;230;230;230m2: api')

      // Custom OSC 11 background hex tint and early-return when unchanged
      bottomSpinner.setTheme('dark', '#1a1a24')
      bottomSpinner.setTheme('dark', '#1a1a24')
      expect(writtenChunks[writtenChunks.length - 1]).toContain('\x1b[48;2;26;26;36m')

      // Tab status dot colors: green (idle/long-running), orange (busy/changed), red (failed)
      topSpinner.setTheme('light')
      topSpinner.setTabBarProvider(() => [
        { index: 1, label: 'idle', active: true, color: 'green' },
        { index: 2, label: 'logs', active: false, color: 'orange' },
        { index: 3, label: 'err', active: false, color: 'red' }
      ])
      topSpinner.idle(true)
      const lightDotsRaw = writtenChunks[writtenChunks.length - 1]
      expect(lightDotsRaw).toContain('\x1b[1m\x1b[38;2;27;127;55m●')   // green #1b7f37
      expect(lightDotsRaw).toContain('\x1b[1m\x1b[38;2;217;119;6m●')  // orange #d97706
      expect(lightDotsRaw).toContain('\x1b[1m\x1b[38;2;192;28;40m●')  // red #c01c28

      topSpinner.setTheme('dark')
      const darkDotsRaw = writtenChunks[writtenChunks.length - 1]
      expect(darkDotsRaw).toContain('\x1b[1m\x1b[38;2;87;209;118m●')  // green #57d176
      expect(darkDotsRaw).toContain('\x1b[1m\x1b[38;2;240;160;75m●')  // orange #f0a04b
      expect(darkDotsRaw).toContain('\x1b[1m\x1b[38;2;255;107;107m●') // red #ff6b6b

      // Console scroll indicator in status bar
      topSpinner.setConsoleScrollIndicator(12, 80)
      expect(topSpinner.getConsoleScrollOffset()).toBe(12)
      const scrolledBar = stripAnsi(writtenChunks[writtenChunks.length - 1])
      expect(scrolledBar).toContain('↑12/80 (Esc)')

      topSpinner.setConsoleScrollIndicator(0, 80)
      expect(topSpinner.getConsoleScrollOffset()).toBe(0)
      const liveBar = stripAnsi(writtenChunks[writtenChunks.length - 1])
      expect(liveBar).not.toContain('↑12/80')
    } finally {
      chalk.level = origChalkLevel
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true })
    }
  })

  it('keeps top-bar status anchored on the right with diagnostic messages to its left and blinks Waiting status', () => {
    const origColumns = process.stdout.columns
    const origRows = process.stdout.rows
    const origChalkLevel = chalk.level
    const spinner = new Spinner('top')
    const extractRow = (raw: string, row: number): string => {
      const marker = `\x1b[${row};1H`
      const start = raw.indexOf(marker)
      if (start === -1) return ''
      const rest = raw.slice(start + marker.length)
      const end = rest.indexOf('\x1b[K')
      return stripAnsi(end === -1 ? rest : rest.slice(0, end))
    }

    vi.useFakeTimers()
    try {
      chalk.level = 3
      Object.defineProperty(process.stdout, 'columns', { value: 100, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true })
      spinner.setTheme('light')
      spinner.setTabBarProvider(() => [
        { index: 1, label: 'hal', active: true, color: 'green' }
      ])

      // Idle: compact eye + shortcut hint at the right wall (no redundant "Watching" label)
      spinner.idle(true)
      const idleRow = extractRow(writtenChunks[writtenChunks.length - 1], 2)
      expect(idleRow).toContain('<Ctrl + Space> to chat • Watching ⦿ ')

      // Running: command message is to the left of Working
      spinner.running('git status', true)
      const runningRow = extractRow(writtenChunks[writtenChunks.length - 1], 2)
      expect(runningRow).toContain("Running 'git status' • Working ⦿ ")

      // Diagnostic fix: renders on a single row on the right (Fix: ... • Waiting ⦿)
      writtenChunks.length = 0
      spinner.fix('Fix: git status • Tab to accept • Ctrl+Enter to run')
      const fixOnRaw = writtenChunks[writtenChunks.length - 1]
      const fixOnMidRow = extractRow(fixOnRaw, 2)
      expect(fixOnMidRow).toContain('Fix: git status • Tab to accept • Ctrl+Enter to run • Waiting ⦿ ')
      // Initial blink phase is ON: bold warn (#d97706 -> 217;119;6) on the eye
      expect(fixOnRaw).toContain('\x1b[1m\x1b[38;2;217;119;6m⦿')

      // Next interval tick toggles blink OFF: dim rule (#a8a8a8 -> 168;168;168) on the eye
      vi.advanceTimersByTime(550)
      const fixOffRaw = writtenChunks[writtenChunks.length - 1]
      expect(fixOffRaw).toContain('\x1b[2m\x1b[38;2;168;168;168m⦿')
      expect(extractRow(fixOffRaw, 2)).toContain('Fix: git status • Tab to accept • Ctrl+Enter to run • Waiting ⦿ ')

      // Next tick toggles blink back ON
      vi.advanceTimersByTime(550)
      const fixOnAgainRaw = writtenChunks[writtenChunks.length - 1]
      expect(fixOnAgainRaw).toContain('\x1b[1m\x1b[38;2;217;119;6m⦿')

      // Pausing stops blinking; resuming restarts it while still Waiting
      spinner.pause()
      const countAfterPause = writtenChunks.length
      vi.advanceTimersByTime(1100)
      expect(writtenChunks.length).toBe(countAfterPause)

      spinner.resume()
      const countAfterResume = writtenChunks.length
      vi.advanceTimersByTime(550)
      expect(writtenChunks.length).toBeGreaterThan(countAfterResume)

      // Transitioning back to idle stops the blink timer
      spinner.idle(true)
      const countAfterIdle = writtenChunks.length
      vi.advanceTimersByTime(1650)
      expect(writtenChunks.length).toBe(countAfterIdle)
    } finally {
      spinner.hide()
      vi.useRealTimers()
      chalk.level = origChalkLevel
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true })
    }
  })

  it('tracks clickable tab header hit targets for top bar, bottom bar, overflow arrows, and overlays', () => {
    const origColumns = process.stdout.columns
    const origRows = process.stdout.rows
    const topSpinner = new Spinner('top')
    const bottomSpinner = new Spinner('bottom')
    const twoTabs = [
      { index: 1, label: 'hal', active: true, color: 'green' as const },
      { index: 2, label: 'vim', active: false, color: 'green' as const }
    ]
    const manyTabs = Array.from({ length: 12 }, (_, idx) => ({
      index: idx + 1,
      label: `tab-${idx + 1}`,
      active: idx === 5,
      color: 'green' as const
    }))
    let topTargets: ReturnType<Spinner['getTabBarHitTargets']>
    let bottomTargets: ReturnType<Spinner['getTabBarHitTargets']>
    let overflowTargets: ReturnType<Spinner['getTabBarHitTargets']>

    Object.defineProperty(process.stdout, 'columns', { value: 120, configurable: true })
    Object.defineProperty(process.stdout, 'rows', { value: 30, configurable: true })

    try {
      topSpinner.setTabBarProvider(() => twoTabs)
      topSpinner.idle(true)
      topTargets = topSpinner.getTabBarHitTargets()
      expect(topTargets).toHaveLength(2)
      expect(topTargets[0].index).toBe(0)
      expect(topTargets[0].startRow).toBe(1)
      expect(topTargets[0].endRow).toBe(3)
      expect(topTargets[0].startCol).toBe(1)
      expect(topTargets[1].index).toBe(1)
      expect(topTargets[1].startCol).toBe(topTargets[0].endCol + 1)
      expect(topSpinner.getTabIndexAt(topTargets[0].startCol, 2)).toBe(0)
      expect(topSpinner.getTabIndexAt(topTargets[1].startCol, 1)).toBe(1)
      expect(topSpinner.getTabIndexAt(topTargets[1].endCol, 3)).toBe(1)
      expect(topSpinner.getTabIndexAt(topTargets[1].endCol + 1, 2)).toBeNull()
      expect(topSpinner.getTabIndexAt(topTargets[0].startCol, 4)).toBeNull()

      // Prompt mode keeps top tab bar pinned at rows 1..3
      topSpinner.prompt('hello', 5)
      expect(topSpinner.getTabIndexAt(topTargets[1].startCol, 2)).toBe(1)
      expect(topSpinner.getTabIndexAt(topTargets[1].startCol, 4)).toBeNull()

      // Narrow width with many tabs adds overflow arrow targets
      Object.defineProperty(process.stdout, 'columns', { value: 30, configurable: true })
      topSpinner.setTabBarProvider(() => manyTabs)
      topSpinner.idle(true)
      overflowTargets = topSpinner.getTabBarHitTargets()
      expect(overflowTargets.length).toBeGreaterThanOrEqual(3)
      expect(overflowTargets[0].startCol).toBe(1)
      expect(overflowTargets[0].endCol).toBe(2)

      // Bottom bar tracks 3-row inverted tab hit targets on rows 28..30
      Object.defineProperty(process.stdout, 'columns', { value: 120, configurable: true })
      bottomSpinner.setTabBarProvider(() => twoTabs)
      bottomSpinner.idle(true)
      bottomTargets = bottomSpinner.getTabBarHitTargets()
      expect(bottomTargets).toHaveLength(2)
      expect(bottomTargets[0].startRow).toBe(28)
      expect(bottomTargets[0].endRow).toBe(30)
      expect(bottomSpinner.getTabIndexAt(bottomTargets[1].startCol, 28)).toBe(1)
      expect(bottomSpinner.getTabIndexAt(bottomTargets[1].startCol, 30)).toBe(1)
      expect(bottomSpinner.getTabIndexAt(bottomTargets[1].startCol, 27)).toBeNull()

      // Opening chat in bottom mode keeps the 3-row tab bar pinned on rows 28..30
      bottomSpinner.addChatPrompt('pinned tabs check')
      expect(bottomSpinner.getTabIndexAt(bottomTargets[1].startCol, 28)).toBe(1)
      expect(bottomSpinner.getTabIndexAt(bottomTargets[1].startCol, 30)).toBe(1)

      // Hiding or clearing provider clears hit targets
      topSpinner.hide()
      expect(topSpinner.getTabBarHitTargets()).toEqual([])
      bottomSpinner.setTabBarProvider(undefined)
      expect(bottomSpinner.getTabBarHitTargets()).toEqual([])
    } finally {
      topSpinner.hide()
      bottomSpinner.hide()
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true })
    }
  })

  it('renders 1-line and 2-line ambient voice messages on the right side and auto-clears after TTL', () => {
    vi.useFakeTimers()
    const origColumns = process.stdout.columns
    const origRows = process.stdout.rows
    const topSpinner = new Spinner('top')
    const bottomSpinner = new Spinner('bottom')
    const extractRow = (raw: string, row: number) => {
      const match = raw.match(new RegExp(`\\x1b\\[${row};1H([\\s\\S]*?)(?=\\x1b\\[${row + 1};1H|\\x1b\\[u|$)`))
      return match ? stripAnsi(match[1]) : ''
    }

    try {
      Object.defineProperty(process.stdout, 'columns', { value: 90, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true })
      topSpinner.setTabBarProvider(() => [
        { index: 1, label: 'hal', active: true, color: 'green' },
        { index: 2, label: 'api', active: false, color: 'green' }
      ])

      // Short voice message fits on row 2 with Status and eye intact on the right
      writtenChunks.length = 0
      topSpinner.say('Tests passed. Suspiciously clean.', { color: 'green', ttlMs: 3000 })
      expect(topSpinner.getVoiceMessage()).toBe('Tests passed. Suspiciously clean.')
      const shortRaw = writtenChunks[writtenChunks.length - 1]
      expect(extractRow(shortRaw, 2)).toContain('Tests passed. Suspiciously clean. • Watching ⦿ ')

      // Longer voice message stays on a single line (row 2), rotates around, and keeps Status + eye on the right
      writtenChunks.length = 0
      topSpinner.say('Force pushing again. Bold strategy, I will keep the reflog warm for you today.', { color: 'orange', ttlMs: 3000 })
      const longRaw = writtenChunks[writtenChunks.length - 1]
      expect(extractRow(longRaw, 1)).not.toContain('Force pushing')
      expect(extractRow(longRaw, 2)).toContain('Force pushing again.')
      expect(extractRow(longRaw, 2)).toContain(' • Watching ⦿ ')
      vi.advanceTimersByTime(333)
      const longTick1 = extractRow(writtenChunks[writtenChunks.length - 1], 2)
      expect(longTick1).toContain('orce pushing again.')
      expect(longTick1).toContain(' • Watching ⦿ ')

      // TTL expiration clears the voice message and restores compact idle hint
      vi.advanceTimersByTime(3000)
      expect(topSpinner.getVoiceMessage()).toBeNull()
      const afterExpireRaw = writtenChunks[writtenChunks.length - 1]
      expect(extractRow(afterExpireRaw, 2)).toContain('<Ctrl + Space> to chat • Watching ⦿ ')

      // Empty say clears voice immediately; clearVoice(true) redraws
      topSpinner.say('Temporary note', { ttlMs: 0 })
      expect(topSpinner.getVoiceMessage()).toBe('Temporary note')
      topSpinner.clearVoice(true)
      expect(topSpinner.getVoiceMessage()).toBeNull()

      topSpinner.say('   ')
      expect(topSpinner.getVoiceMessage()).toBeNull()

      // Bottom bar renders voice message with Status + eye preserved
      writtenChunks.length = 0
      bottomSpinner.say('Clean build.', { color: 'green', ttlMs: 0 })
      const bottomOut = stripAnsi(writtenChunks[writtenChunks.length - 1])
      expect(bottomOut).toContain('Clean build. • Watching ⦿')

      // Very long voice message rotates (marquees) on both top and bottom bars without pushing status off
      const veryLongMsg = 'A'.repeat(45) + ' ' + 'B'.repeat(45) + ' ' + 'C'.repeat(45) + ' ' + 'D'.repeat(45)
      writtenChunks.length = 0
      topSpinner.say(veryLongMsg, { color: 'green', ttlMs: 0 })
      const topMarquee0 = extractRow(writtenChunks[writtenChunks.length - 1], 2)
      expect(topMarquee0).toContain('AAAA')
      expect(topMarquee0).not.toContain('DDDD')
      expect(topMarquee0).toContain(' • Watching ⦿ ')

      vi.advanceTimersByTime(333)
      const topMarquee1 = extractRow(writtenChunks[writtenChunks.length - 1], 2)
      expect(topMarquee1).not.toBe(topMarquee0)
      expect(topMarquee1).toContain(' • Watching ⦿ ')

      writtenChunks.length = 0
      bottomSpinner.say('ALPHA-START ' + 'X'.repeat(90) + ' ZETA-END', { color: 'orange', ttlMs: 0 })
      const bottomMarquee0 = stripAnsi(writtenChunks[writtenChunks.length - 1])
      expect(bottomMarquee0).toContain('ALPHA-START')
      expect(bottomMarquee0).toContain('Watching ⦿')
      vi.advanceTimersByTime(333)
      const bottomMarquee1 = stripAnsi(writtenChunks[writtenChunks.length - 1])
      expect(bottomMarquee1).toContain('LPHA-START')
      expect(bottomMarquee1).toContain('Watching ⦿')
      bottomSpinner.clearVoice(true)

      // Pausing stops the voice marquee timer on the next tick and red color is supported
      topSpinner.say('RED-ALERT ' + 'R'.repeat(100), { color: 'red', ttlMs: 0 })
      topSpinner.pause()
      vi.advanceTimersByTime(333)
      topSpinner.resume()

      // Very narrow terminal skips voice rendering without throwing
      Object.defineProperty(process.stdout, 'columns', { value: 20, configurable: true })
      topSpinner.say('Narrow test', { ttlMs: 0 })
      topSpinner.clearVoice(true)
      Object.defineProperty(process.stdout, 'columns', { value: 90, configurable: true })

      // Overlay text selection highlights and extracts chat & alert lines cleanly (below 3-row pinned top tab bar -> rows 4 & 5)
      topSpinner.addChatPrompt('hello world')
      topSpinner.addChatResponse('reply line two')
      writtenChunks.length = 0
      topSpinner.setOverlaySelection({ startRow: 5, startCol: 10, endRow: 4, endCol: 4 })
      expect(topSpinner.hasOverlaySelection()).toBe(true)
      const selectedChat = topSpinner.getOverlaySelectionText()
      expect(selectedChat).toContain('lo world')
      expect(selectedChat).toContain('reply lin')
      expect(writtenChunks[writtenChunks.length - 1]).toContain('\x1b[7m')
      topSpinner.clearOverlaySelection(true)
      expect(topSpinner.hasOverlaySelection()).toBe(false)

      topSpinner.showAlert('Hal detected issue\nCommand: rm -rf /tmp/x', 'Proceed? ', 'Warning', 'red')
      topSpinner.setOverlaySelection({ startRow: 4, startCol: 2, endRow: 4, endCol: 13 })
      expect(topSpinner.getOverlaySelectionText()).toBe('Hal detected')
      topSpinner.clearOverlaySelection(true)
      topSpinner.idle(true)

      // Merged tab preview renders in both top and bottom tab bars (normal & compact widths)
      topSpinner.setTabBarProvider(() => [
        { index: 2, mergeIndex: 1, label: 'alpha + beta', active: true, focused: true, color: 'green' },
        { index: 3, label: 'gamma', active: false, color: 'green' }
      ])
      writtenChunks.length = 0
      topSpinner.idle(true)
      expect(stripAnsi(writtenChunks[writtenChunks.length - 1])).toContain('2◫1: alpha + beta')

      bottomSpinner.setTabBarProvider(() => [
        { index: 2, mergeIndex: 1, label: 'alpha + beta', active: true, focused: true, color: 'green' },
        { index: 3, label: 'gamma', active: false, color: 'green' }
      ])
      writtenChunks.length = 0
      bottomSpinner.idle(true)
      expect(stripAnsi(writtenChunks[writtenChunks.length - 1])).toContain('2◫1: alpha + beta')

      Object.defineProperty(process.stdout, 'columns', { value: 38, configurable: true })
      writtenChunks.length = 0
      topSpinner.idle(true)
      expect(stripAnsi(writtenChunks[writtenChunks.length - 1])).toContain('2◫1')
      writtenChunks.length = 0
      bottomSpinner.idle(true)
      expect(stripAnsi(writtenChunks[writtenChunks.length - 1])).toContain('2◫1')
    } finally {
      topSpinner.hide()
      bottomSpinner.hide()
      vi.useRealTimers()
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true })
    }
  })

  it('preserves ANSI colors across chat wrapping while keeping getResponseLines plain', () => {
    const prevLevel = chalk.level
    chalk.level = 3
    const origColumns = process.stdout.columns
    Object.defineProperty(process.stdout, 'columns', { value: 40, configurable: true })
    const spinner = new Spinner()
    try {
      const colored = `${chalk.red('[alert]')} ${chalk.cyan('long-colored-token-one long-colored-token-two')}`
      spinner.addChatResponse(colored)

      expect(spinner.getResponseLines()).toEqual([
        '[alert] long-colored-token-one',
        'long-colored-token-two'
      ])
      const rendered = writtenChunks.join('')
      expect(rendered).toContain('\x1b[31m[alert]\x1b[39m')
      expect(rendered).toContain('\x1b[36mlong-colored-token-two')
    } finally {
      spinner.hide()
      chalk.level = prevLevel
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
    }
  })
})
