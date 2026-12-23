import {
  describe,
  it,
  expect,
  vi
} from 'vitest'
import headless from '@xterm/headless'
import {
  MANAGED_MOUSE_DISABLE,
  MANAGED_MOUSE_ENABLE,
  buildOsc52CopySequence,
  extractSelectionText,
  getLineBoundsAt,
  getScreenTools,
  getWordBoundsAt,
  normalizeSelectionRange,
  readTerminalScreen,
  renderTerminalBufferLine,
  renderTerminalRows,
  getTerminalCursorPosition,
  TopBarAnsiTransformer,
  stripAltScreenSequences,
  extractSgrMouseEvents
} from '../../src/tools/screen'
import { extractRegexToolCall } from '../../src/brain'

const { Terminal } = headless

describe('Screen Tools', () => {
  describe('readTerminalScreen', () => {
    it('reads visible text without ANSI escape sequences and trims trailing empty lines', async () => {
      const terminal = new Terminal({ cols: 80, rows: 10, allowProposedApi: true })

      try {
        terminal.write('\x1b[31mError:\x1b[0m build failed\r\n\r\nCheck src/app.ts:42\r\n')

        const snapshot = await readTerminalScreen(terminal)
        expect(snapshot.bufferType).toBe('normal')
        expect(snapshot.cols).toBe(80)
        expect(snapshot.rows).toBe(10)
        expect(snapshot.content).toBe('Error: build failed\n\nCheck src/app.ts:42')
      } finally {
        terminal.dispose()
      }
    })

    it('returns empty content for a blank terminal', async () => {
      const terminal = new Terminal({ cols: 40, rows: 5, allowProposedApi: true })

      try {
        const snapshot = await readTerminalScreen(terminal)
        expect(snapshot.content).toBe('')
        expect(snapshot.cursorX).toBe(0)
        expect(snapshot.cursorY).toBe(0)
      } finally {
        terminal.dispose()
      }
    })

    it('reconstructs long wrapped lines across terminal rows', async () => {
      const terminal = new Terminal({ cols: 20, rows: 5, allowProposedApi: true })
      const longLine = 'Error: cannot find module /very/long/path/to/file.ts'

      try {
        terminal.write(longLine + '\r\n')

        const snapshot = await readTerminalScreen(terminal)
        expect(snapshot.content).toBe(longLine)
      } finally {
        terminal.dispose()
      }
    })

    it('reads only the visible viewport by default and includes scrollback when requested', async () => {
      const terminal = new Terminal({ cols: 40, rows: 4, allowProposedApi: true })
      const lines = Array.from({ length: 10 }, (_, i) => `line-${i + 1}`)

      try {
        terminal.write(lines.join('\r\n'))

        const visibleOnly = await readTerminalScreen(terminal)
        expect(visibleOnly.content).toBe('line-7\nline-8\nline-9\nline-10')

        const withScrollback = await readTerminalScreen(terminal, { scrollbackLines: 3 })
        expect(withScrollback.content).toBe('line-4\nline-5\nline-6\nline-7\nline-8\nline-9\nline-10')
      } finally {
        terminal.dispose()
      }
    })

    it('reads the alternate screen buffer when a full-screen TUI app is active', async () => {
      const terminal = new Terminal({ cols: 40, rows: 5, allowProposedApi: true })

      try {
        terminal.write('normal shell prompt\r\n')
        terminal.write('\x1b[?1049h\x1b[Hvim: editing index.ts\r\n-- INSERT --')

        const altSnapshot = await readTerminalScreen(terminal)
        expect(altSnapshot.bufferType).toBe('alternate')
        expect(altSnapshot.content).toBe('vim: editing index.ts\n-- INSERT --')

        terminal.write('\x1b[?1049l')

        const normalSnapshot = await readTerminalScreen(terminal)
        expect(normalSnapshot.bufferType).toBe('normal')
        expect(normalSnapshot.content).toBe('normal shell prompt')
      } finally {
        terminal.dispose()
      }
    })
  })

  describe('getScreenTools', () => {
    it('returns no tools when getScreenText is not provided', () => {
      const tools = getScreenTools()
      expect(tools).toEqual([])
    })

    it('returns read_console_screen and formats the terminal snapshot', async () => {
      const getScreenText = vi.fn().mockResolvedValue({
        content: '$ npm test\nFAIL tests/app.spec.ts',
        bufferType: 'normal' as const,
        rows: 24,
        cols: 80,
        cursorX: 0,
        cursorY: 2,
        totalLines: 24
      })
      const tools = getScreenTools({ getScreenText })

      expect(tools.length).toBe(1)
      expect(tools[0].name).toBe('read_console_screen')

      const output = await tools[0].invoke({ scrollbackLines: 20 })
      expect(getScreenText).toHaveBeenCalledWith({ scrollbackLines: 20 })
      expect(output).toContain('[Terminal Screen: 80x24 | buffer: normal | cursor: (0, 2)]')
      expect(output).toContain('FAIL tests/app.spec.ts')
    })

    it('indicates when the screen is currently empty', async () => {
      const getScreenText = vi.fn().mockResolvedValue({
        content: '',
        bufferType: 'normal' as const,
        rows: 24,
        cols: 80,
        cursorX: 0,
        cursorY: 0,
        totalLines: 24
      })
      const tools = getScreenTools({ getScreenText })
      const output = await tools[0].invoke({})

      expect(output).toContain('(screen is currently empty)')
    })
  })

  describe('renderTerminalRows and getTerminalCursorPosition', () => {
    it('renders rows preserving text, SGR attributes, palette colors, 256-colors, and RGB colors', async () => {
      const terminal = new Terminal({ cols: 80, rows: 8, allowProposedApi: true })

      try {
        terminal.write(
          '\x1b[1;2;3;4;7;8;9mstyled\x1b[0m plain\r\n' +
          '\x1b[31;42mstd\x1b[0m \x1b[91;102mbright\x1b[0m \x1b[38;5;200;48;5;25mpal256\x1b[0m \x1b[38;2;10;20;30;48;2;40;50;60mrgb\x1b[0m\r\n' +
          'wide: 中 text\r\n' +
          '\r\n'
        )
        await new Promise<void>((resolve) => terminal.write('', resolve))

        const rendered = renderTerminalRows(terminal, 1, 5)
        expect(rendered).toContain('\x1b[1;1H')
        expect(rendered).toContain('\x1b[0;1;2;3;4;7;8;9mstyled\x1b[0m plain')
        expect(rendered).toContain('\x1b[0;31;42mstd')
        expect(rendered).toContain('\x1b[0;91;102mbright')
        expect(rendered).toContain('\x1b[0;38;5;200;48;5;25mpal256')
        expect(rendered).toContain('\x1b[0;38;2;10;20;30;48;2;40;50;60mrgb')
        expect(rendered).toContain('wide: 中 text')
        expect(rendered).toContain('\x1b[4;1H\x1b[0m\x1b[0m\x1b[K')

        const cursor = getTerminalCursorPosition(terminal)
        expect(cursor).toEqual({ row: 5, col: 1 })
      } finally {
        terminal.dispose()
      }
    })

    it('clamps row ranges and handles out-of-bounds or missing buffer lines', () => {
      const terminal = new Terminal({ cols: 20, rows: 3, allowProposedApi: true })

      try {
        const fakeTerminal = {
          rows: 3,
          cols: 20,
          buffer: {
            active: {
              baseY: 0,
              cursorX: 5,
              cursorY: 2,
              getLine: () => undefined
            }
          }
        } as unknown as InstanceType<typeof Terminal>

        const rendered = renderTerminalRows(fakeTerminal, 0, 10)
        expect(rendered).toContain('\x1b[1;1H\x1b[0m\x1b[2K')
        expect(rendered).toContain('\x1b[3;1H\x1b[0m\x1b[2K')
        expect(rendered).not.toContain('\x1b[4;1H')

        const cursor = getTerminalCursorPosition(fakeTerminal)
        expect(cursor).toEqual({ row: 3, col: 6 })
      } finally {
        terminal.dispose()
      }
    })
  })

  describe('fallback tool call extraction', () => {
    it('extracts read_console_screen() fallback tool calls', () => {
      const call = extractRegexToolCall('read_console_screen()')
      expect(call).toEqual({
        type: 'tool_call',
        name: 'read_console_screen',
        args: '{}'
      })
    })
  })

  describe('managed scrollback screen utilities', () => {
    it('renders scrolled-back rows when scrollOffset is provided and clamps to baseY', async () => {
      const terminal = new Terminal({ cols: 40, rows: 3, scrollback: 20, allowProposedApi: true })

      try {
        await new Promise<void>(resolve => {
          terminal.write('line-1\r\nline-2\r\nline-3\r\nline-4\r\nline-5\r\nline-6', resolve)
        })

        const live = renderTerminalRows(terminal, 1, 3, 3, 0)
        expect(live).toContain('line-4')
        expect(live).toContain('line-6')
        expect(live).not.toContain('line-1')

        const scrolled = renderTerminalRows(terminal, 1, 3, 3, 3)
        expect(scrolled).toContain('\x1b[4;1H')
        expect(scrolled).toContain('line-1')
        expect(scrolled).toContain('line-3')
        expect(scrolled).not.toContain('line-6')

        // Oversized offset clamps to top of scrollback
        const clamped = renderTerminalRows(terminal, 1, 3, 3, 999)
        expect(clamped).toContain('line-1')
      } finally {
        terminal.dispose()
      }
    })

    it('strips alt-screen sequences in managed mode while preserving other DEC modes', () => {
      const transformer = new TopBarAnsiTransformer()
      const enter = transformer.transform('\x1b[?1049h', 10, 3, { manageAltScreen: true })
      expect(enter).not.toContain('1049h')
      expect(enter).toContain('\x1b[4;10r')
      expect(enter).toContain('\x1b[4;1H\x1b[2K')

      const combinedEnter = transformer.transform('\x1b[?1049;2004h', 10, 3, { manageAltScreen: true })
      expect(combinedEnter).toContain('\x1b[?2004h')
      expect(combinedEnter).not.toContain('1049')

      const exit = transformer.transform('\x1b[?1049l', 10, 3, { manageAltScreen: true })
      expect(exit).not.toContain('1049l')
      expect(exit).toContain('\x1b[4;10r')

      expect(stripAltScreenSequences('\x1b[?1049hhello\x1b[?1049l')).toBe('hello')
      expect(stripAltScreenSequences('\x1b[?1049;2004h\x1b[?25l')).toBe('\x1b[?2004h\x1b[?25l')
      expect(stripAltScreenSequences('plain text')).toBe('plain text')
    })

    it('extracts SGR mouse events and returns remaining input text', () => {
      const noMouse = extractSgrMouseEvents('hello')
      expect(noMouse).toEqual({ events: [], remaining: 'hello' })

      const mixed = extractSgrMouseEvents('a\x1b[<64;12;8M\x1b[<65;12;8M\x1b[<0;5;4mb')
      expect(mixed.remaining).toBe('ab')
      expect(mixed.events).toEqual([
        { button: 64, col: 12, row: 8, isRelease: false },
        { button: 65, col: 12, row: 8, isRelease: false },
        { button: 0, col: 5, row: 4, isRelease: true }
      ])
    })

    it('normalizes selection ranges, extracts single/multi/wrapped text, finds word/line bounds, and renders selection highlights', async () => {
      const terminal = new Terminal({ cols: 12, rows: 5, scrollback: 20, allowProposedApi: true })
      try {
        await new Promise<void>(resolve => {
          terminal.write('hello world!\r\nabcdefghijklmnop\r\n\x1b[7minv\x1b[0m plain\r\n', resolve)
        })

        // Normalization flips reverse drag ranges
        expect(normalizeSelectionRange({
          start: { line: 2, col: 5 },
          end: { line: 0, col: 2 }
        })).toEqual({
          start: { line: 0, col: 2 },
          end: { line: 2, col: 5 }
        })

        // Single-line selection (forward & reversed)
        expect(extractSelectionText(terminal, {
          start: { line: 0, col: 0 },
          end: { line: 0, col: 4 }
        })).toBe('hello')
        expect(extractSelectionText(terminal, {
          start: { line: 0, col: 10 },
          end: { line: 0, col: 6 }
        })).toBe('world')

        // Wrapped line joins seamlessly without extra newline
        expect(extractSelectionText(terminal, {
          start: { line: 1, col: 0 },
          end: { line: 2, col: 3 }
        })).toBe('abcdefghijklmnop')

        // Multi-line selection across logical lines
        expect(extractSelectionText(terminal, {
          start: { line: 0, col: 6 },
          end: { line: 3, col: 2 }
        })).toBe('world!\nabcdefghijklmnop\ninv')

        // Out-of-bounds range returns empty string
        expect(extractSelectionText(terminal, {
          start: { line: 99, col: 0 },
          end: { line: 100, col: 5 }
        })).toBe('')

        // Word bounds: word chars, whitespace, punctuation, and missing line
        expect(getWordBoundsAt(terminal, { line: 0, col: 8 })).toEqual({
          start: { line: 0, col: 6 },
          end: { line: 0, col: 10 }
        })
        expect(getWordBoundsAt(terminal, { line: 0, col: 5 })).toEqual({
          start: { line: 0, col: 5 },
          end: { line: 0, col: 5 }
        })
        expect(getWordBoundsAt(terminal, { line: 0, col: 11 })).toEqual({
          start: { line: 0, col: 11 },
          end: { line: 0, col: 11 }
        })
        expect(getWordBoundsAt(terminal, { line: 99, col: 2 })).toEqual({
          start: { line: 99, col: 2 },
          end: { line: 99, col: 2 }
        })

        // Line bounds include wrapped continuations
        expect(getLineBoundsAt(terminal, 2)).toEqual({
          start: { line: 1, col: 0 },
          end: { line: 2, col: 3 }
        })

        // Highlighting toggles inverse attribute (adds 7 to normal cells, removes 7 from already-inverse cells)
        const highlighted = renderTerminalBufferLine(terminal, 0, terminal.buffer.active, {
          start: { line: 0, col: 0 },
          end: { line: 0, col: 4 }
        })
        expect(highlighted).toContain('\x1b[0;7mhello\x1b[0m world!')

        const invHighlighted = renderTerminalBufferLine(terminal, 3, terminal.buffer.active, {
          start: { line: 3, col: 0 },
          end: { line: 3, col: 2 }
        })
        expect(invHighlighted).toContain('inv plain')
        expect(invHighlighted).not.toContain('\x1b[0;7minv')

        // renderTerminalRows propagates selection highlight
        const rowsWithSelection = renderTerminalRows(terminal, 1, 2, 0, 0, {
          start: { line: 0, col: 0 },
          end: { line: 0, col: 4 }
        })
        expect(rowsWithSelection).toContain('\x1b[0;7mhello')

        // Bounded pane rendering clamps wide chars at pane edge and pads to boundedCols
        const wideTerm = new Terminal({ cols: 10, rows: 3, allowProposedApi: true })
        await new Promise<void>(resolve => wideTerm.write('abcde中\r\n\x1b[32mhi\x1b[0m', resolve))
        const boundedRows = renderTerminalRows(wideTerm, 1, 3, 2, 0, null, 10, 6)
        expect(boundedRows).toContain('\x1b[3;11H')
        expect(boundedRows).toContain('abcde ')
        expect(boundedRows).toContain('\x1b[5;11H\x1b[0m      ')
        wideTerm.dispose()

        // OSC 52 and mouse mode constants
        expect(buildOsc52CopySequence('hello')).toBe(`\x1b]52;c;${Buffer.from('hello', 'utf8').toString('base64')}\x07`)
        expect(buildOsc52CopySequence('hello', 'p')).toBe(`\x1b]52;p;${Buffer.from('hello', 'utf8').toString('base64')}\x07`)
        expect(MANAGED_MOUSE_ENABLE).toContain('\x1b[?1003h')
        expect(MANAGED_MOUSE_ENABLE).toBe('\x1b[?1000h\x1b[?1003h\x1b[?1006h')
        expect(MANAGED_MOUSE_DISABLE).toContain('\x1b[?1002l')
        expect(MANAGED_MOUSE_DISABLE).toContain('\x1b]22;\x07')
      } finally {
        terminal.dispose()
      }
    })
  })
})
