import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach
} from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import stripAnsi from 'strip-ansi'

import headless from '@xterm/headless'
import {
  extractProgramName,
  formatTabLabel,
  parseTabShortcut
} from '../../src/shell/tabs'
import {
  parseTabCommand
} from '../../src/shell'
import {
  Spinner,
  TabBarItem
} from '../../src/shell/spinner'
import {
  getStatusBarPosition,
  getTabsConfig
} from '../../src/config'
import {
  TopBarAnsiTransformer,
  buildNativeScrollbackPushSequence,
  getTerminalCursorPosition,
  preserveBareLineFeeds,
  renderTerminalBufferLine,
  renderTerminalRows,
  shiftAnsiRowsForTopBar,
  shiftInputRowsForTopBar
} from '../../src/tools/screen'
import {
  spawnHal,
  TEST_TIMEOUT
} from '../util'

describe('tabs helpers', () => {
  it('defaults tab shortcuts to Ctrl and supports reconfiguring modifiers and per-action shortcuts', () => {
    // Default (ctrl only): legacy Ctrl control characters
    expect(parseTabShortcut('\x14')).toEqual({ type: 'new' })
    expect(parseTabShortcut('\x0e')).toEqual({ type: 'next' })
    expect(parseTabShortcut('\x10')).toEqual({ type: 'prev' })
    expect(parseTabShortcut('\x17')).toEqual({ type: 'close' })

    // Default (ctrl only): Kitty CSI u Ctrl (5/6) and modifyOtherKeys Ctrl (5/6)
    for (const mod of [5, 6]) {
      expect(parseTabShortcut(`\x1b[116;${mod}u`)).toEqual({ type: 'new' })
      expect(parseTabShortcut(`\x1b[110;${mod}u`)).toEqual({ type: 'next' })
      expect(parseTabShortcut(`\x1b[112;${mod}u`)).toEqual({ type: 'prev' })
      expect(parseTabShortcut(`\x1b[119;${mod}u`)).toEqual({ type: 'close' })
      expect(parseTabShortcut(`\x1b[50;${mod}u`)).toEqual({ type: 'switch', index: 1 })
      expect(parseTabShortcut(`\x1b[27;${mod};116~`)).toEqual({ type: 'new' })
      expect(parseTabShortcut(`\x1b[27;${mod};110~`)).toEqual({ type: 'next' })
      expect(parseTabShortcut(`\x1b[27;${mod};112~`)).toEqual({ type: 'prev' })
      expect(parseTabShortcut(`\x1b[27;${mod};119~`)).toEqual({ type: 'close' })
      expect(parseTabShortcut(`\x1b[27;${mod};51~`)).toEqual({ type: 'switch', index: 2 })
    }
    expect(parseTabShortcut('\x1b[116:84;5:1u')).toEqual({ type: 'new' })
    expect(parseTabShortcut('\x1b[116;5:3u')).toBeNull()

    // Default does NOT match Alt, Command/Super, or Meta sequences
    expect(parseTabShortcut('\x1bt')).toBeNull()
    expect(parseTabShortcut('\x1bT')).toBeNull()
    expect(parseTabShortcut('\x1bn')).toBeNull()
    expect(parseTabShortcut('\x1bp')).toBeNull()
    expect(parseTabShortcut('\x1bw')).toBeNull()
    expect(parseTabShortcut('\x1b1')).toBeNull()
    expect(parseTabShortcut('\x1b[116;3u')).toBeNull()
    expect(parseTabShortcut('\x1b[116;9u')).toBeNull()
    expect(parseTabShortcut('\x1b[116;33u')).toBeNull()
    expect(parseTabShortcut('\x1b[27;3;116~')).toBeNull()
    expect(parseTabShortcut('\x1b[27;9;116~')).toBeNull()

    // Reconfigured to Alt
    const altConfig = getTabsConfig({ tabs: { modifier: 'alt' } })
    expect(parseTabShortcut('\x1bt', altConfig)).toEqual({ type: 'new' })
    expect(parseTabShortcut('\x1bT', altConfig)).toEqual({ type: 'new' })
    expect(parseTabShortcut('\x1bn', altConfig)).toEqual({ type: 'next' })
    expect(parseTabShortcut('\x1bp', altConfig)).toEqual({ type: 'prev' })
    expect(parseTabShortcut('\x1bw', altConfig)).toEqual({ type: 'close' })
    expect(parseTabShortcut('\x1b1', altConfig)).toEqual({ type: 'switch', index: 0 })
    expect(parseTabShortcut('\x1b9', altConfig)).toEqual({ type: 'switch', index: 8 })
    expect(parseTabShortcut('\x1b[116;3u', altConfig)).toEqual({ type: 'new' })
    expect(parseTabShortcut('\x1b[27;4;116~', altConfig)).toEqual({ type: 'new' })
    expect(parseTabShortcut('\x14', altConfig)).toBeNull()
    expect(parseTabShortcut('\x1b[116;5u', altConfig)).toBeNull()

    // Reconfigured to Command/Super
    const cmdConfig = getTabsConfig({ tabs: { modifier: 'cmd' } })
    for (const mod of [9, 10]) {
      expect(parseTabShortcut(`\x1b[116;${mod}u`, cmdConfig)).toEqual({ type: 'new' })
      expect(parseTabShortcut(`\x1b[50;${mod}u`, cmdConfig)).toEqual({ type: 'switch', index: 1 })
      expect(parseTabShortcut(`\x1b[27;${mod};119~`, cmdConfig)).toEqual({ type: 'close' })
    }
    expect(parseTabShortcut('\x1b[116:84;9:1u', cmdConfig)).toEqual({ type: 'new' })
    expect(parseTabShortcut('\x1b[116;9:3u', cmdConfig)).toBeNull()
    expect(parseTabShortcut('\x14', cmdConfig)).toBeNull()

    // Reconfigured to Meta
    const metaConfig = getTabsConfig({ tabs: { modifier: 'meta' } })
    expect(parseTabShortcut('\x1b[116;33u', metaConfig)).toEqual({ type: 'new' })
    expect(parseTabShortcut('\x1b[27;34;110~', metaConfig)).toEqual({ type: 'next' })

    // Reconfigured with per-action overrides
    const customConfig = getTabsConfig({
      tabs: {
        modifier: 'ctrl',
        shortcuts: {
          new: 'alt+t',
          close: 'none'
        }
      }
    })
    expect(parseTabShortcut('\x1bt', customConfig)).toEqual({ type: 'new' })
    expect(parseTabShortcut('\x14', customConfig)).toBeNull()
    expect(parseTabShortcut('\x17', customConfig)).toBeNull()
    expect(parseTabShortcut('\x0e', customConfig)).toEqual({ type: 'next' })

    // Non-matching / invalid sequences
    expect(parseTabShortcut('\x1b[116;1u')).toBeNull()
    expect(parseTabShortcut('\x1b[116;2u')).toBeNull()
    expect(parseTabShortcut('\x1b[116;7u')).toBeNull()
    expect(parseTabShortcut('\x1b[99;5u')).toBeNull()
    expect(parseTabShortcut('\x1b[27;1;116~')).toBeNull()
    expect(parseTabShortcut('\x1b[27;2;116~')).toBeNull()
    expect(parseTabShortcut('\x1b[27;7;116~')).toBeNull()
    expect(parseTabShortcut('\x1b[10;5u')).toBeNull()
    expect(parseTabShortcut('\x1b[27;5;10~')).toBeNull()
    expect(parseTabShortcut('t')).toBeNull()
    expect(parseTabShortcut('\x1b')).toBeNull()
    expect(parseTabShortcut('\x1b[A')).toBeNull()
  })

  it('parses /tab slash commands', () => {
    expect(parseTabCommand('/tab new')).toEqual({ type: 'new' })
    expect(parseTabCommand('  /TAB   NEW  ')).toEqual({ type: 'new' })
    expect(parseTabCommand('/tab create')).toEqual({ type: 'new' })
    expect(parseTabCommand('/tab open')).toEqual({ type: 'new' })
    expect(parseTabCommand('/tab close')).toEqual({ type: 'close' })
    expect(parseTabCommand('/tab next')).toEqual({ type: 'next' })
    expect(parseTabCommand('/tab previous')).toEqual({ type: 'prev' })
    expect(parseTabCommand('/tab prev')).toEqual({ type: 'prev' })
    expect(parseTabCommand('/tab 1')).toEqual({ type: 'switch', index: 0 })
    expect(parseTabCommand('/tab 9')).toEqual({ type: 'switch', index: 8 })
    expect(parseTabCommand('/tab')).toBeNull()
    expect(parseTabCommand('/tab 0')).toBeNull()
    expect(parseTabCommand('/tab bogus')).toBeNull()
    expect(parseTabCommand('/help')).toBeNull()
  })

  it('formats tab labels as directory basename or foreground program name', () => {
    expect(formatTabLabel('/tmp/api')).toBe('api')
    expect(formatTabLabel('/tmp/api/')).toBe('api')
    expect(formatTabLabel('/home/user/personal/workspace/typescript/hal', undefined, 30, '/home/user')).toBe('hal')
    expect(formatTabLabel('/home/user', undefined, 30, '/home/user')).toBe('~')
    expect(formatTabLabel('/', undefined, 30, '/home/user')).toBe('/')
    expect(formatTabLabel('', undefined, 30, '/home/user')).toBe('~')

    expect(formatTabLabel('/home/user/workspace/hal', 'vim')).toBe('vim')
    expect(formatTabLabel('/home/user/workspace/hal', '/home/user/.local/bin/agy')).toBe('agy')
    expect(formatTabLabel('/home/user/workspace/hal', '   ')).toBe('hal')

    const longName = 'very-long-directory-name-exceeding-limit'
    expect(formatTabLabel(`/tmp/${longName}`, undefined, 20)).toBe('very-long-directo...')
  })

  it('extracts readable program names from process cmdline and comm', () => {
    expect(extractProgramName(['vim', 'src/tabs.ts'])).toBe('vim')
    expect(extractProgramName(['/usr/bin/nvim', '-u', 'NONE'])).toBe('nvim')
    expect(extractProgramName(['/home/user/.local/bin/agy'])).toBe('agy')
    expect(extractProgramName(['node', '/usr/bin/npm', 'test'])).toBe('npm')
    expect(extractProgramName(['/usr/bin/env', 'FOO=1', 'python3', 'scripts/serve.py'])).toBe('serve.py')
    expect(extractProgramName(['python3', '-m', 'http.server'])).toBe('python3')
    expect(extractProgramName(['node'])).toBe('node')
    expect(extractProgramName(['-bash'])).toBe('bash')
    expect(extractProgramName([], 'vim.basic')).toBe('vim.basic')
    expect(extractProgramName([], '')).toBeUndefined()
  })
})

describe('spinner tab bar integration', () => {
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
    const cols = (process.stdout.columns || 80) - 1
    if (clean.length <= cols) return clean
    const rows: string[] = []
    for (let i = 0; i < clean.length; i += cols) {
      rows.push(clean.slice(i, i + cols))
    }
    return rows.find(r => r.includes('●') || r.includes('│')) ?? rows[0]
  }

  it('renders single and multiple tabs on the right side of the status header', () => {
    const origColumns = process.stdout.columns
    const spinner = new Spinner()

    try {
      Object.defineProperty(process.stdout, 'columns', { value: 100, configurable: true })
      spinner.setTabBarProvider(() => [
        { index: 1, label: 'hal', active: true, color: 'green' }
      ])
      spinner.idle(true)

      let header = getLastRenderedHeader()
      expect(header).toContain('│ ● 1: hal │')
      expect(header.length).toBeLessThanOrEqual(99)

      spinner.setTabBarProvider(() => [
        { index: 1, label: 'hal', active: true, color: 'green' },
        { index: 2, label: 'api', active: false, color: 'orange', hasActivity: true },
        { index: 3, label: 'web', active: false, color: 'red' },
        { index: -1, label: '+', active: false, isAddButton: true }
      ])
      spinner.idle(true)

      header = getLastRenderedHeader()
      expect(header).toContain('│ ● 1: hal │')
      expect(header).toContain('│ ● 2: api │')
      expect(header).not.toContain('⦿ 2: api')
      expect(header).toContain('│ ● 3: web │')
      expect(header).toContain('│ + │')
      expect(header.length).toBeLessThanOrEqual(99)
    } finally {
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
    }
  })

  it('renders tabs in chat dialog header and degrades gracefully on narrow terminals', () => {
    const origColumns = process.stdout.columns
    const spinner = new Spinner()
    const manyTabs: TabBarItem[] = Array.from({ length: 8 }, (_, idx) => ({
      index: idx + 1,
      label: `project-${idx + 1}`,
      active: idx === 3,
      color: 'green'
    }))

    try {
      Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true })
      spinner.setTabBarProvider(() => manyTabs)
      spinner.openChatView('')

      let header = getLastRenderedHeader()
      expect(header).toContain('4: project-4')
      expect(header).toContain('│1│')
      expect(header.length).toBeLessThanOrEqual(79)

      Object.defineProperty(process.stdout, 'columns', { value: 55, configurable: true })
      spinner.idle(true)
      header = getLastRenderedHeader()
      expect(header).toContain('│4│')
      expect(header.length).toBeLessThanOrEqual(54)
    } finally {
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
    }
  })

  it('suppresses stdout writes and notifies stateChangeHandler when paused', () => {
    const spinner = new Spinner()
    const onStateChange = vi.fn()

    spinner.setStateChangeHandler(onStateChange)
    spinner.pause()
    writtenChunks = []

    spinner.setupScrollRegion()
    spinner.applyScrollRegion()
    spinner.start('Thinking in background', true)
    spinner.saveCursor()
    spinner.restoreCursor()
    spinner.hide()

    expect(writtenChunks.length).toBe(0)
    expect(onStateChange).toHaveBeenCalled()
  })

  it('renders top placement on rows 1-2 with 2-line tabs and curls up sides when expanded', () => {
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
      Object.defineProperty(process.stdout, 'columns', { value: 100, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true })
      spinner.setTabBarProvider(() => [
        { index: 1, label: 'hal', active: true, color: 'green' },
        { index: 2, label: 'api', active: false, color: 'green' }
      ])

      spinner.setupScrollRegion()
      expect(writtenChunks[writtenChunks.length - 1]).toContain('\x1b[4;24r')

      spinner.idle(true)
      const lastRaw = writtenChunks[writtenChunks.length - 1]
      const collapsedTop = extractRow(lastRaw, 1)
      const collapsedMid = extractRow(lastRaw, 2)
      const collapsedBottom = extractRow(lastRaw, 3)
      expect(collapsedTop.startsWith('╭──────────╮╭──────────╮')).toBe(true)
      expect(collapsedTop.endsWith(' ')).toBe(true)
      expect(collapsedMid.startsWith('│ ● 1: hal ││ ● 2: api │')).toBe(true)
      expect(collapsedMid).toContain('<Ctrl + Space> to chat • Watching ⦿')
      expect(collapsedMid.endsWith(' ')).toBe(true)
      expect(collapsedBottom.startsWith('╯          ╰────────────')).toBe(true)
      expect(collapsedBottom.endsWith('─')).toBe(true)

      // Open chat dialog on top: 3-line pinned tab header at rows 1-3, prompt on row 4, light delimiter on row 5
      spinner.openChatView('hello')
      const chatRaw = writtenChunks[writtenChunks.length - 1]
      const chatHeight = spinner.getBarHeight()
      expect(chatHeight).toBe(5)
      const headerTop = extractRow(chatRaw, 1)
      const headerMid = extractRow(chatRaw, 2)
      const headerBottom = extractRow(chatRaw, 3)
      const promptRow = extractRow(chatRaw, 4)
      const delimiterRow = extractRow(chatRaw, 5)
      expect(headerTop.startsWith('╭──────────╮╭──────────╮')).toBe(true)
      expect(headerTop.endsWith(' ')).toBe(true)
      expect(headerMid.startsWith('│ ● 1: hal ││ ● 2: api │')).toBe(true)
      expect(headerMid).toContain('Ask')
      expect(headerMid.endsWith(' ')).toBe(true)
      expect(headerBottom.startsWith('╯          ╰────────────')).toBe(true)
      expect(headerBottom.endsWith('─')).toBe(true)
      expect(promptRow.startsWith(' > hello')).toBe(true)
      expect(promptRow.endsWith(' ')).toBe(true)
      expect(delimiterRow.startsWith('───')).toBe(true)
      expect(headerTop.length).toBe(promptRow.length)
      expect(headerMid.length).toBe(promptRow.length)
      expect(headerBottom.length).toBe(promptRow.length)
      expect(headerTop.indexOf('╭')).toBe(collapsedTop.indexOf('╭'))
    } finally {
      Object.defineProperty(process.stdout, 'columns', { value: origColumns, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true })
    }
  })

  it('resolves status bar position config and shifts ANSI cursor rows for top bar', () => {
    expect(getStatusBarPosition()).toBe('bottom')
    expect(getStatusBarPosition({})).toBe('bottom')
    expect(getStatusBarPosition({ status_bar_position: 'bottom' })).toBe('bottom')
    expect(getStatusBarPosition({ statusBarPosition: 'bottom' })).toBe('bottom')
    expect(getStatusBarPosition({ status_bar: { position: 'bottom' } })).toBe('bottom')
    expect(getStatusBarPosition({ status_bar_position: 'top' })).toBe('top')

    expect(shiftAnsiRowsForTopBar('\x1b[Hhello', 24)).toBe('\x1b[2;1Hhello')
    expect(shiftAnsiRowsForTopBar('\x1b[5;10H', 24)).toBe('\x1b[6;10H')
    expect(shiftAnsiRowsForTopBar('\x1b[1d', 24)).toBe('\x1b[2d')
    expect(shiftAnsiRowsForTopBar('\x1b[1;23r', 24)).toBe('\x1b[2;24r\x1b[2;1H')
    expect(shiftAnsiRowsForTopBar('\x1b[r', 24)).toBe('\x1b[2;24r\x1b[2;1H')
    expect(shiftAnsiRowsForTopBar('\x1b[0;0r', 24)).toBe('\x1b[2;24r\x1b[2;1H')
    expect(shiftAnsiRowsForTopBar('\x1b[?1049h', 24)).toBe('\x1b[?1049h\x1b[2;24r\x1b[2;1H')
    expect(shiftAnsiRowsForTopBar('\x1b[?1049l', 24)).toBe('\x1b[?1049l\x1b7\x1b[2;24r\x1b8')
    expect(shiftAnsiRowsForTopBar('plain text', 24)).toBe('plain text')

    expect(shiftInputRowsForTopBar('\x1b[24;10R', 24)).toBe('\x1b[23;10R')
    expect(shiftInputRowsForTopBar('\x1b[2;1R', 24)).toBe('\x1b[1;1R')
    expect(shiftInputRowsForTopBar('\x1b[<0;15;12M', 24)).toBe('\x1b[<0;15;11M')
    expect(shiftInputRowsForTopBar('\x1b[<0;15;12m', 24)).toBe('\x1b[<0;15;11m')
    expect(shiftInputRowsForTopBar('\x1b[<0;65;12M', 24, 3, 50, 40)).toBe('\x1b[<0;15;9M')
    expect(shiftInputRowsForTopBar('\x1b[10;65R', 24, 3, 50, 40)).toBe('\x1b[7;15R')
  })

  it('handles chunk-split ANSI sequences, DECOM, and alt-screen TUI frames in a simulated host terminal', async () => {
    const { Terminal } = headless
    const totalRows = 12
    const cols = 40
    const childTerm = new Terminal({ cols, rows: totalRows - 1, allowProposedApi: true })
    const hostTerm = new Terminal({ cols, rows: totalRows, allowProposedApi: true })
    const transformer = new TopBarAnsiTransformer()

    const writeTerm = (term: InstanceType<typeof Terminal>, data: string) => new Promise<void>((resolve) => {
      term.write(data, resolve)
    })

    // Initialize host terminal with top bar on row 1 and scroll region 2..12
    await writeTerm(hostTerm, `\x1b[1;1HTOP_TAB_BAR\x1b[2;${totalRows}r\x1b[2;1H`)

    // Simulate a TUI entering alt-screen, setting scroll regions, using chunk-split CUP/VPA,
    // enabling DECOM temporarily, and drawing rows 1..11
    const tuiFrame = [
      '\x1b[?1049h',
      '\x1b[1;1HRow1-Header',
      '\x1b[1;11r',
      'Row1-AfterDECSTBM',
      '\x1b[5;3HRow5-Body',
      '\x1b[?6h\x1b[2;1HRow2-DECOM\x1b[?6l',
      '\x1b[11;1HRow11-Footer'
    ].join('')

    // Feed child terminal in full, and feed host terminal in tiny 5-byte chunks (splitting escapes!)
    await writeTerm(childTerm, tuiFrame)
    for (let i = 0; i < tuiFrame.length; i += 5) {
      const piece = tuiFrame.slice(i, i + 5)
      const shifted = transformer.transform(piece, totalRows)
      if (shifted) {
        await writeTerm(hostTerm, shifted)
      }
    }

    // Repaint top bar as Hal does after alt-screen enter
    await writeTerm(hostTerm, '\x1b7\x1b[1;1HTOP_TAB_BAR\x1b8')

    // Verify host row 1 still has the top bar
    expect(hostTerm.buffer.active.getLine(0)?.translateToString(true)).toBe('TOP_TAB_BAR')

    // Verify every child row r (0..10) matches host row r + 1 (1..11)
    for (let r = 0; r < totalRows - 1; r++) {
      const expected = childTerm.buffer.active.getLine(r)?.translateToString(true)
      const actual = hostTerm.buffer.active.getLine(r + 1)?.translateToString(true)
      expect(actual).toBe(expected)
    }

    childTerm.dispose()
    hostTerm.dispose()
  })

  it('preserves bare line feeds via VT100 IND so ONLCR does not break relative column moves like agy', async () => {
    const { Terminal } = headless
    const hostWithOnlcr = new Terminal({ cols: 80, rows: 12, convertEol: true, allowProposedApi: true })

    const writeTerm = (term: InstanceType<typeof Terminal>, data: string) => new Promise<void>((resolve) => {
      term.write(data, resolve)
    })

    // Exact pattern emitted by agy: bare \n followed by \x1b[35D (move left 35 cols from col 41 -> col 6)
    const agyBanner = [
      '\r\x1b[J\n\x1b[6C▄▀▀▄        Antigravity CLI 1.5.25',
      '\n\x1b[35D▀▀▀▀▀▀       rodneygomes@gmail.com',
      '\n\x1b[35D▀▀▀▀▀▀▀▀      ~/workspace/hal',
      '\r\n   ▄▀▀    ▀▀▄',
      '\r\n  ▄▀▀      ▀▀▄'
    ].join('')

    const { output } = preserveBareLineFeeds(agyBanner)
    expect(output).toContain('\x1bD\x1b[35D')
    expect(output).toContain('\r\n   ▄▀▀')

    await writeTerm(hostWithOnlcr, output)
    expect(hostWithOnlcr.buffer.active.getLine(1)?.translateToString(true)).toBe('      ▄▀▀▄        Antigravity CLI 1.5.25')
    expect(hostWithOnlcr.buffer.active.getLine(2)?.translateToString(true)).toBe('     ▀▀▀▀▀▀       rodneygomes@gmail.com')
    expect(hostWithOnlcr.buffer.active.getLine(3)?.translateToString(true)).toBe('    ▀▀▀▀▀▀▀▀      ~/workspace/hal')
    expect(hostWithOnlcr.buffer.active.getLine(4)?.translateToString(true)).toBe('   ▄▀▀    ▀▀▄')
    expect(hostWithOnlcr.buffer.active.getLine(5)?.translateToString(true)).toBe('  ▄▀▀      ▀▀▄')

    // Split \r and \n across chunk boundary should stay \r\n (not \r\x1bD)
    const c1 = preserveBareLineFeeds('hello\r', false)
    expect(c1.endedWithCR).toBe(true)
    const c2 = preserveBareLineFeeds('\nworld', c1.endedWithCR)
    expect(c2.output).toBe('\nworld')

    hostWithOnlcr.dispose()
  })

  it('forwards lines scrolled out of top-bar scroll region into host terminal native scrollback', async () => {
    const { Terminal } = headless
    const cols = 60
    const totalRows = 10
    const rowOffset = 3
    const childRows = totalRows - rowOffset
    const childTerm = new Terminal({ cols, rows: childRows, scrollback: 1000, allowProposedApi: true })
    const hostTerm = new Terminal({ cols, rows: totalRows, scrollback: 1000, allowProposedApi: true })
    const transformer = new TopBarAnsiTransformer()
    const scrolledLines: string[] = []
    let lastBaseY = 0

    const writeTerm = (term: InstanceType<typeof Terminal>, data: string) => new Promise<void>((resolve) => {
      term.write(data, resolve)
    })

    childTerm.onScroll(() => {
      const buf = childTerm.buffer.active
      if (buf.type !== 'normal') return
      if (buf.baseY > lastBaseY) {
        for (let y = lastBaseY; y < buf.baseY; y++) {
          scrolledLines.push(renderTerminalBufferLine(childTerm, y))
        }
        lastBaseY = buf.baseY
      }
    })

    // Initialize host terminal with 3-row top bar and scroll region 4..10
    await writeTerm(hostTerm, `\x1b[1;1HTOP_BAR_1\x1b[2;1HTOP_BAR_2\x1b[3;1HTOP_BAR_3\x1b[${rowOffset + 1};${totalRows}r\x1b[${rowOffset + 1};1H`)

    // Emit 18 lines (more than totalRows so multi-batch pushing is also exercised)
    const agyOutput = Array.from({ length: 18 }, (_, i) => `\x1b[32magy line ${i + 1}\x1b[0m\r\n`).join('')
    await writeTerm(childTerm, agyOutput)
    await writeTerm(hostTerm, transformer.transform(agyOutput, totalRows, rowOffset))

    // Without forwarding, host scrollback is empty because top margin is row 4
    expect(hostTerm.buffer.active.baseY).toBe(0)
    expect(scrolledLines.length).toBe(12)

    // Flush scrolled lines into host native scrollback and restore viewport + top bar
    const pushSeq = buildNativeScrollbackPushSequence(scrolledLines, totalRows)
    const viewportSeq = renderTerminalRows(childTerm, 1, childTerm.rows, rowOffset)
    const cursor = getTerminalCursorPosition(childTerm)
    await writeTerm(
      hostTerm,
      `\x1b[?2026h\x1b[?25l${pushSeq}${viewportSeq}\x1b[${rowOffset + 1};${totalRows}r\x1b[1;1HTOP_BAR_1\x1b[2;1HTOP_BAR_2\x1b[3;1HTOP_BAR_3\x1b[${cursor.row + rowOffset};${cursor.col}H\x1b[?25h\x1b[?2026l`
    )

    // Verify all 12 scrolled lines landed in host native scrollback in exact order, with zero top-bar rows
    expect(hostTerm.buffer.active.baseY).toBe(12)
    for (let i = 0; i < 12; i++) {
      expect(hostTerm.buffer.active.getLine(i)?.translateToString(true)).toBe(`agy line ${i + 1}`)
    }

    // Verify top bar is intact on rows 1..3 and live viewport matches child rows 1..7
    const baseY = hostTerm.buffer.active.baseY
    expect(hostTerm.buffer.active.getLine(baseY)?.translateToString(true)).toBe('TOP_BAR_1')
    expect(hostTerm.buffer.active.getLine(baseY + 1)?.translateToString(true)).toBe('TOP_BAR_2')
    expect(hostTerm.buffer.active.getLine(baseY + 2)?.translateToString(true)).toBe('TOP_BAR_3')
    for (let r = 0; r < childRows; r++) {
      const expected = childTerm.buffer.active.getLine(childTerm.buffer.active.baseY + r)?.translateToString(true)
      const actual = hostTerm.buffer.active.getLine(baseY + rowOffset + r)?.translateToString(true)
      expect(actual).toBe(expected)
    }

    expect(buildNativeScrollbackPushSequence([], totalRows)).toBe('')
    expect(buildNativeScrollbackPushSequence(['x'], 0)).toBe('')

    childTerm.dispose()
    hostTerm.dispose()
  })
})

describe('hal session tabs integration', () => {
  it('creates tabs with Ctrl+t inheriting cwd, switches with Ctrl+p, and closes with Ctrl+w by default', async () => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-tabs-cfg-'))
    const tab1Dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alpha-'))
    const tab1Label = formatTabLabel(tab1Dir)
    const startDirLabel = formatTabLabel(process.cwd())

    await new Promise<void>((resolve, reject) => {
      let output = ''
      let step = 0
      let step4Offset = 0
      let finished = false
      let exited = false
      let onExitedCallback: (() => void) | null = null
      let sessionId1 = ''
      let sessionId2 = ''

      const cleanup = (err?: Error) => {
        if (finished) return
        finished = true
        clearTimeout(timeout)
        let finalized = false
        const finalize = () => {
          if (finalized) return
          finalized = true
          fs.rmSync(tmpConfigDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
          fs.rmSync(tab1Dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
          if (err) reject(err)
          else resolve()
        }
        if (exited) {
          finalize()
          return
        }
        const exitFallback = setTimeout(finalize, 1000)
        onExitedCallback = () => {
          clearTimeout(exitFallback)
          finalize()
        }
        try {
          proc.kill()
        } catch {
          clearTimeout(exitFallback)
          finalize()
        }
      }

      const timeout = setTimeout(() => {
        cleanup(new Error(`Tabs integration test timed out at step ${step}. Output:\n${stripAnsi(output)}`))
      }, Math.max(1000, TEST_TIMEOUT - 1000))

      const proc = spawnHal(['--config', tmpConfigDir], {
        cols: 120,
        rows: 30,
        env: { SHELL: 'bash', MOCK_LLM: 'true', MODEL: 'mock/default' }
      })

      proc.onExit(() => {
        exited = true
        if (onExitedCallback) {
          onExitedCallback()
        } else if (step >= 5) {
          cleanup()
        }
      })

      proc.onData((data) => {
        output += data
        const clean = stripAnsi(output)

        if (step === 0 && clean.includes('Starting Hal Shell [')) {
          const match = clean.match(/Starting Hal Shell \[([^\]]+)\]/)
          if (match) sessionId1 = match[1]
          if (clean.includes(`│ ● 1: ${startDirLabel} │`) && clean.includes('to chat')) {
            const headerMatch = clean.match(/─{3,}/)
            expect(headerMatch).not.toBeNull()
            expect(clean).toContain(`│ ● 1: ${startDirLabel} │`)
            step = 1
            // Change directory in tab 1 and print a unique marker
            setTimeout(() => {
              proc.write(`cd ${tab1Dir} && echo TAB1_MARKER\r`)
            }, 100)
          }
        } else if (step === 1 && clean.includes('TAB1_MARKER')) {
          step = 2
          // Open tab 2 with Ctrl+t — should inherit tab1Dir and have a separate HAL_SESSION_ID
          setTimeout(() => {
            proc.write('\x14')
          }, 150)
        } else if (step === 2) {
          const matches = [...clean.matchAll(/Starting Hal Shell \[([^\]]+)\]/g)]
          if (matches.length >= 2) {
            sessionId2 = matches[1][1]
            expect(sessionId2).not.toBe(sessionId1)
            step = 3
            setTimeout(() => {
              proc.write('pwd && echo TAB2_MARKER\r')
            }, 150)
          }
        } else if (step === 3 && clean.includes('TAB2_MARKER')) {
          expect(clean).toContain(tab1Dir)
          step = 4
          step4Offset = clean.length
          // Switch back to tab 1 with Ctrl+p
          setTimeout(() => {
            proc.write('\x10')
          }, 150)
        } else if (step === 4 && clean.slice(step4Offset).includes(`│ ● 1: ${tab1Label} │`)) {
          step = 5
          // Close tab 1 with Ctrl+w, then exit remaining tab 2
          setTimeout(() => {
            proc.write('\x17')
            setTimeout(() => {
              proc.write('exit\r')
            }, 250)
          }, 150)
        }
      })
    })
  }, TEST_TIMEOUT)

  it('supports configuring status_bar_position: bottom in config.yaml', async () => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-bottom-cfg-'))
    const startDirLabel = formatTabLabel(process.cwd())
    fs.writeFileSync(path.join(tmpConfigDir, 'config.yaml'), 'status_bar_position: bottom\n')

    await new Promise<void>((resolve, reject) => {
      let output = ''
      let finished = false
      let exited = false
      let onExitedCallback: (() => void) | null = null

      const cleanup = (err?: Error) => {
        if (finished) return
        finished = true
        clearTimeout(timeout)
        let finalized = false
        const finalize = () => {
          if (finalized) return
          finalized = true
          fs.rmSync(tmpConfigDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
          if (err) reject(err)
          else resolve()
        }
        if (exited) {
          finalize()
          return
        }
        const exitFallback = setTimeout(finalize, 1000)
        onExitedCallback = () => {
          clearTimeout(exitFallback)
          finalize()
        }
        try {
          proc.kill()
        } catch {
          clearTimeout(exitFallback)
          finalize()
        }
      }

      const timeout = setTimeout(() => {
        cleanup(new Error(`Bottom placement test timed out. Output:\n${stripAnsi(output)}`))
      }, 15000)

      const proc = spawnHal(['--config', tmpConfigDir], {
        cols: 120,
        rows: 30,
        env: { SHELL: 'bash', MOCK_LLM: 'true', MODEL: 'mock/default' }
      })

      proc.onExit(() => {
        exited = true
        if (onExitedCallback) {
          onExitedCallback()
        }
      })

      proc.onData((data) => {
        output += data
        const clean = stripAnsi(output)

        if (clean.includes('Watching') && clean.includes(`│ ● 1: ${startDirLabel} │`)) {
          expect(clean.indexOf(`│ ● 1: ${startDirLabel} │`)).toBeLessThan(clean.indexOf('Watching'))
          expect(output).toContain('\x1b[28;1H')
          expect(output).toContain('\x1b[30;1H')
          cleanup()
        }
      })
    })
  }, TEST_TIMEOUT)

  it('shows foreground program name in tab title while running and restores directory name on exit', async () => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-fg-cfg-'))
    const startDirLabel = formatTabLabel(process.cwd())

    await new Promise<void>((resolve, reject) => {
      let output = ''
      let step = 0
      let finished = false
      let exited = false
      let onExitedCallback: (() => void) | null = null

      const cleanup = (err?: Error) => {
        if (finished) return
        finished = true
        clearTimeout(timeout)
        let finalized = false
        const finalize = () => {
          if (finalized) return
          finalized = true
          fs.rmSync(tmpConfigDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
          if (err) reject(err)
          else resolve()
        }
        if (exited) {
          finalize()
          return
        }
        const exitFallback = setTimeout(finalize, 1000)
        onExitedCallback = () => {
          clearTimeout(exitFallback)
          finalize()
        }
        try {
          proc.kill()
        } catch {
          clearTimeout(exitFallback)
          finalize()
        }
      }

      const timeout = setTimeout(() => {
        cleanup(new Error(`Foreground program tab title test timed out at step ${step}. Output:\n${stripAnsi(output)}`))
      }, 15000)

      const proc = spawnHal(['--config', tmpConfigDir], {
        cols: 120,
        rows: 30,
        env: { SHELL: 'bash', MOCK_LLM: 'true', MODEL: 'mock/default' }
      })

      proc.onExit(() => {
        exited = true
        if (onExitedCallback) {
          onExitedCallback()
        }
      })

      proc.onData((data) => {
        output += data
        const clean = stripAnsi(output)

        if (step === 0 && clean.includes(`│ ● 1: ${startDirLabel} │`)) {
          step = 1
          setTimeout(() => {
            proc.write('sleep 5\r')
          }, 100)
        } else if (step === 1 && clean.includes('│ ● 1: sleep │')) {
          step = 2
          output = ''
          setTimeout(() => {
            proc.write('\x03')
          }, 100)
        } else if (step === 2 && clean.includes(`│ ● 1: ${startDirLabel} │`)) {
          cleanup()
        }
      })
    })
  }, TEST_TIMEOUT)
})
