import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import type {
  IBufferCell,
  Terminal as TerminalType
} from '@xterm/headless'

const MAX_SCROLLBACK_LINES = 500

export interface ScreenReadOptions {
  scrollbackLines?: number
}

export interface ScreenSnapshot {
  content: string
  bufferType: 'normal' | 'alternate'
  rows: number
  cols: number
  cursorX: number
  cursorY: number
  totalLines: number
}

export type ScreenReader = (options?: ScreenReadOptions) => Promise<ScreenSnapshot> | ScreenSnapshot

export interface ScreenToolsContext {
  getScreenText?: ScreenReader
}

export async function readTerminalScreen(
  terminal: TerminalType,
  options: ScreenReadOptions = {}
): Promise<ScreenSnapshot> {
  const requestedScrollback = options.scrollbackLines ?? 0
  const scrollbackLines = Math.max(0, Math.min(MAX_SCROLLBACK_LINES, Math.floor(requestedScrollback)))

  await new Promise<void>((resolve) => {
    terminal.write('', resolve)
  })

  const buffer = terminal.buffer.active
  const startLine = Math.max(0, buffer.baseY - scrollbackLines)
  const endLine = Math.min(buffer.length, buffer.baseY + terminal.rows)
  const logicalLines: string[] = []

  for (let y = startLine; y < endLine; y++) {
    const line = buffer.getLine(y)
    if (!line) continue

    const nextLine = y + 1 < endLine ? buffer.getLine(y + 1) : undefined
    const continuesOnNextLine = Boolean(nextLine && nextLine.isWrapped)
    const text = line.translateToString(!continuesOnNextLine)

    if (line.isWrapped && logicalLines.length > 0) {
      logicalLines[logicalLines.length - 1] += text
    } else {
      logicalLines.push(text)
    }
  }

  while (logicalLines.length > 0 && logicalLines[logicalLines.length - 1] === '') {
    logicalLines.pop()
  }

  return {
    content: logicalLines.join('\n'),
    bufferType: buffer.type,
    rows: terminal.rows,
    cols: terminal.cols,
    cursorX: buffer.cursorX,
    cursorY: buffer.cursorY,
    totalLines: buffer.length
  }
}

function buildCellStyle(cell: IBufferCell): string {
  const codes: string[] = []

  if (cell.isBold()) codes.push('1')
  if (cell.isDim()) codes.push('2')
  if (cell.isItalic()) codes.push('3')
  if (cell.isUnderline()) codes.push('4')
  if (cell.isInverse()) codes.push('7')
  if (cell.isInvisible()) codes.push('8')
  if (cell.isStrikethrough()) codes.push('9')

  if (cell.isFgPalette()) {
    const fg = cell.getFgColor()
    if (fg < 8) {
      codes.push(String(30 + fg))
    } else if (fg < 16) {
      codes.push(String(90 + (fg - 8)))
    } else {
      codes.push(`38;5;${fg}`)
    }
  } else if (cell.isFgRGB()) {
    const fg = cell.getFgColor()
    codes.push(`38;2;${(fg >> 16) & 0xff};${(fg >> 8) & 0xff};${fg & 0xff}`)
  }

  if (cell.isBgPalette()) {
    const bg = cell.getBgColor()
    if (bg < 8) {
      codes.push(String(40 + bg))
    } else if (bg < 16) {
      codes.push(String(100 + (bg - 8)))
    } else {
      codes.push(`48;5;${bg}`)
    }
  } else if (cell.isBgRGB()) {
    const bg = cell.getBgColor()
    codes.push(`48;2;${(bg >> 16) & 0xff};${(bg >> 8) & 0xff};${bg & 0xff}`)
  }

  return codes.join(';')
}

export function renderTerminalRows(
  terminal: TerminalType,
  startRow: number,
  endRow: number
): string {
  const buffer = terminal.buffer.active
  const clampedStart = Math.max(1, startRow)
  const clampedEnd = Math.min(terminal.rows, endRow)
  let output = ''

  for (let row = clampedStart; row <= clampedEnd; row++) {
    const line = buffer.getLine(buffer.baseY + (row - 1))
    output += `\x1b[${row};1H\x1b[0m`
    if (!line) {
      output += '\x1b[2K'
      continue
    }

    let lastNonEmptyCol = -1
    for (let col = terminal.cols - 1; col >= 0; col--) {
      const cell = line.getCell(col)
      if (!cell) continue
      const chars = cell.getChars()
      const hasBg = !cell.isBgDefault() || cell.isInverse() || cell.isUnderline()
      if ((chars && chars !== ' ') || hasBg) {
        lastNonEmptyCol = col
        break
      }
    }

    let currentStyle = ''
    for (let col = 0; col <= lastNonEmptyCol; col++) {
      const cell = line.getCell(col)
      if (!cell || cell.getWidth() === 0) continue

      const nextStyle = buildCellStyle(cell)
      if (nextStyle !== currentStyle) {
        output += nextStyle ? `\x1b[0;${nextStyle}m` : '\x1b[0m'
        currentStyle = nextStyle
      }
      output += cell.getChars() || ' '
    }

    output += '\x1b[0m\x1b[K'
  }

  return output
}

export function getTerminalCursorPosition(terminal: TerminalType): { row: number; col: number } {
  const buffer = terminal.buffer.active
  return {
    row: Math.max(1, Math.min(terminal.rows, buffer.cursorY + 1)),
    col: Math.max(1, Math.min(terminal.cols, buffer.cursorX + 1))
  }
}

export function getScreenTools(context: ScreenToolsContext = {}) {
  const { getScreenText } = context
  if (!getScreenText) {
    return []
  }

  const readConsoleScreenTool = tool(
    async ({ scrollbackLines }) => {
      const snapshot = await getScreenText({ scrollbackLines })
      const header = `[Terminal Screen: ${snapshot.cols}x${snapshot.rows} | buffer: ${snapshot.bufferType} | cursor: (${snapshot.cursorX}, ${snapshot.cursorY})]`
      const body = snapshot.content || '(screen is currently empty)'
      return `${header}\n${body}`
    },
    {
      name: 'read_console_screen',
      description: 'Reads the current text visible on the user\'s screen/console/terminal. Use this tool whenever the user asks what you see on screen, what is on their screen, what they are looking at, what is going on here, or asks about visible terminal output or errors.',
      schema: z.object({
        scrollbackLines: z.number().int().min(0).max(MAX_SCROLLBACK_LINES).optional().describe('Optional number of additional scrollback lines above the currently visible viewport to include (default 0 for currently visible screen only)')
      })
    }
  )

  return [
    readConsoleScreenTool
  ]
}
