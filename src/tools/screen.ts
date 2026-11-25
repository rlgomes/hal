import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import type { Terminal as TerminalType } from '@xterm/headless'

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
