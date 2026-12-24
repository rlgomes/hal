import { spawn } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import type {
  IBuffer,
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

export const OSC_22_TEXT_CURSOR = '\x1b]22;text\x07'
export const OSC_22_POINTER_CURSOR = '\x1b]22;pointer\x07'
export const OSC_22_GRABBING_CURSOR = '\x1b]22;grabbing\x07'
export const OSC_22_RESET_CURSOR = '\x1b]22;\x07'
export const MANAGED_MOUSE_ENABLE = '\x1b[?1000h\x1b[?1003h\x1b[?1006h'
export const MANAGED_MOUSE_DISABLE = `${OSC_22_RESET_CURSOR}\x1b[?1003l\x1b[?1002l\x1b[?1000l\x1b[?1006l`

export function buildOsc52CopySequence(text: string, target: 'c' | 'p' | 'cp' = 'c'): string {
  return `\x1b]52;${target};${Buffer.from(text, 'utf8').toString('base64')}\x07`
}

const URL_REGEX = /https?:\/\/[^\s<>"'`\]]+/g

function trimTrailingUrlPunctuation(raw: string): string {
  let url = raw
  while (url.length > 0) {
    const last = url[url.length - 1]
    if (last === '.' || last === ',' || last === ';' || last === ':' || last === '!' || last === '?') {
      url = url.slice(0, -1)
      continue
    }
    if (last === ')') {
      const opens = (url.match(/\(/g) || []).length
      const closes = (url.match(/\)/g) || []).length
      if (closes > opens) {
        url = url.slice(0, -1)
        continue
      }
    }
    break
  }
  return url
}

export function findUrlInTextAtCol(text: string, col: number): string | null {
  if (col < 0 || col >= text.length) {
    return null
  }
  URL_REGEX.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = URL_REGEX.exec(text)) !== null) {
    const url = trimTrailingUrlPunctuation(match[0])
    const start = match.index
    const end = start + url.length
    if (url.length > 0 && col >= start && col < end) {
      return url
    }
  }
  return null
}

function extractWrappedBufferLine(
  terminal: TerminalType,
  lineIndex: number,
  colIndex: number,
  buffer: IBuffer = terminal.buffer.active
): { text: string; logicalCol: number } | null {
  if (lineIndex < 0 || lineIndex >= buffer.length || colIndex < 0) {
    return null
  }
  let startLine = lineIndex
  while (startLine > 0) {
    const cur = buffer.getLine(startLine)
    if (!cur || !cur.isWrapped) {
      break
    }
    startLine--
  }
  let endLine = lineIndex
  while (endLine + 1 < buffer.length) {
    const next = buffer.getLine(endLine + 1)
    if (!next || !next.isWrapped) {
      break
    }
    endLine++
  }

  let combined = ''
  const cols = Math.max(1, terminal.cols)
  for (let i = startLine; i <= endLine; i++) {
    const line = buffer.getLine(i)
    if (!line) {
      break
    }
    const text = i === endLine ? line.translateToString(true) : line.translateToString(false)
    combined += text
  }
  return {
    text: combined,
    logicalCol: (lineIndex - startLine) * cols + colIndex
  }
}

export function findUrlAtBufferPoint(
  terminal: TerminalType,
  lineIndex: number,
  colIndex: number,
  buffer: IBuffer = terminal.buffer.active
): string | null {
  const extracted = extractWrappedBufferLine(terminal, lineIndex, colIndex, buffer)
  return extracted ? findUrlInTextAtCol(extracted.text, extracted.logicalCol) : null
}

export function openExternalUrl(url: string, platform: string = os.platform()): void {
  if (!/^https?:\/\//i.test(url)) {
    return
  }
  openExternalTarget(url, platform)
}

const FILE_PATH_REGEX = /(?:~\/|\.\.?\/|\/)[A-Za-z0-9_.,:@%+=~/-]+|[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.,:@%+=~-]+)+|[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,10}(?::\d+(?::\d+)?)?/g

function stripTrailingLineCol(candidate: string): string {
  return candidate.replace(/:\d+(?::\d+)?$/, '')
}

function resolveExistingFilePath(rawToken: string, cwd: string): string | null {
  const cleaned = trimTrailingUrlPunctuation(rawToken)
  if (!cleaned) {
    return null
  }
  const candidates = [cleaned, stripTrailingLineCol(cleaned)]
  for (const candidate of candidates) {
    if (!candidate) continue
    let resolved = candidate
    if (candidate.startsWith('~/')) {
      resolved = path.join(os.homedir(), candidate.slice(2))
    } else if (!path.isAbsolute(candidate)) {
      resolved = path.resolve(cwd, candidate)
    }
    if (fs.existsSync(resolved)) {
      return resolved
    }
  }
  return null
}

export function findLinkTargetInTextAtCol(
  text: string,
  col: number,
  cwd: string = process.cwd()
): string | null {
  const url = findUrlInTextAtCol(text, col)
  if (url) {
    return url
  }
  if (col < 0 || col >= text.length) {
    return null
  }

  FILE_PATH_REGEX.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = FILE_PATH_REGEX.exec(text)) !== null) {
    const token = trimTrailingUrlPunctuation(match[0])
    const start = match.index
    const end = start + token.length
    if (token.length > 0 && col >= start && col < end) {
      const resolved = resolveExistingFilePath(token, cwd)
      if (resolved) {
        return resolved
      }
    }
  }
  return null
}

export function findLinkTargetAtBufferPoint(
  terminal: TerminalType,
  lineIndex: number,
  colIndex: number,
  cwd: string = process.cwd(),
  buffer: IBuffer = terminal.buffer.active
): string | null {
  const extracted = extractWrappedBufferLine(terminal, lineIndex, colIndex, buffer)
  return extracted ? findLinkTargetInTextAtCol(extracted.text, extracted.logicalCol, cwd) : null
}

export function openExternalTarget(target: string, platform: string = os.platform()): void {
  const isHttpUrl = /^https?:\/\//i.test(target)
  const isLocalPath = !isHttpUrl && fs.existsSync(target)
  if (!isHttpUrl && !isLocalPath) {
    return
  }
  const cmd = platform === 'darwin'
    ? 'open'
    : (platform === 'win32' ? 'cmd' : 'xdg-open')
  const args = platform === 'win32' ? ['/c', 'start', '', target] : [target]
  const child = spawn(cmd, args, {
    detached: true,
    stdio: 'ignore'
  })
  child.unref()
}

export interface TerminalSelectionPoint {
  line: number
  col: number
}

export interface TerminalSelectionRange {
  start: TerminalSelectionPoint
  end: TerminalSelectionPoint
}

const WORD_CHAR_REGEX = /[A-Za-z0-9_./:~@-]/

export function normalizeSelectionRange(range: TerminalSelectionRange): TerminalSelectionRange {
  if (
    range.start.line < range.end.line ||
    (range.start.line === range.end.line && range.start.col <= range.end.col)
  ) {
    return {
      start: { line: range.start.line, col: range.start.col },
      end: { line: range.end.line, col: range.end.col }
    }
  }
  return {
    start: { line: range.end.line, col: range.end.col },
    end: { line: range.start.line, col: range.start.col }
  }
}

export function getWordBoundsAt(
  terminal: TerminalType,
  point: TerminalSelectionPoint,
  buffer: IBuffer = terminal.buffer.active
): TerminalSelectionRange {
  const line = buffer.getLine(point.line)
  let startCol = Math.max(0, Math.min(terminal.cols - 1, point.col))
  let endCol = startCol
  let text = ''
  let targetChar = ''
  let matchesClass: (ch: string) => boolean

  if (!line) {
    return {
      start: { line: point.line, col: startCol },
      end: { line: point.line, col: endCol }
    }
  }

  text = line.translateToString(false)
  if (startCol >= text.length) {
    return {
      start: { line: point.line, col: startCol },
      end: { line: point.line, col: endCol }
    }
  }

  targetChar = text[startCol]
  if (/\s/.test(targetChar)) {
    matchesClass = (ch: string) => /\s/.test(ch)
  } else if (WORD_CHAR_REGEX.test(targetChar)) {
    matchesClass = (ch: string) => WORD_CHAR_REGEX.test(ch)
  } else {
    matchesClass = (ch: string) => !/\s/.test(ch) && !WORD_CHAR_REGEX.test(ch)
  }

  while (startCol > 0 && matchesClass(text[startCol - 1])) {
    startCol--
  }
  while (endCol + 1 < text.length && matchesClass(text[endCol + 1])) {
    endCol++
  }

  return {
    start: { line: point.line, col: startCol },
    end: { line: point.line, col: endCol }
  }
}

export function getLineBoundsAt(
  terminal: TerminalType,
  lineIndex: number,
  buffer: IBuffer = terminal.buffer.active
): TerminalSelectionRange {
  let startLine = Math.max(0, Math.min(buffer.length - 1, lineIndex))
  let endLine = startLine
  let endLineObj = buffer.getLine(endLine)
  let endCol = Math.max(0, terminal.cols - 1)

  while (startLine > 0 && buffer.getLine(startLine)?.isWrapped) {
    startLine--
  }
  while (endLine + 1 < buffer.length && buffer.getLine(endLine + 1)?.isWrapped) {
    endLine++
  }

  endLineObj = buffer.getLine(endLine)
  if (endLineObj) {
    const trimmed = endLineObj.translateToString(true)
    endCol = trimmed.length > 0 ? trimmed.length - 1 : 0
  }

  return {
    start: { line: startLine, col: 0 },
    end: { line: endLine, col: endCol }
  }
}

export function extractSelectionText(
  terminal: TerminalType,
  range: TerminalSelectionRange,
  buffer: IBuffer = terminal.buffer.active
): string {
  const normalized = normalizeSelectionRange(range)
  const startLine = Math.max(0, normalized.start.line)
  const endLine = Math.min(buffer.length - 1, normalized.end.line)
  const logicalLines: string[] = []

  if (startLine > endLine) {
    return ''
  }

  for (let y = startLine; y <= endLine; y++) {
    const line = buffer.getLine(y)
    if (!line) continue

    const colStart = y === startLine ? Math.max(0, normalized.start.col) : 0
    const colEnd = y === endLine ? Math.min(terminal.cols, normalized.end.col + 1) : terminal.cols
    const nextLine = y + 1 <= endLine ? buffer.getLine(y + 1) : undefined
    const continuesOnNextLine = Boolean(nextLine && nextLine.isWrapped)
    const shouldTrimRight = !continuesOnNextLine && (y < endLine || colEnd >= line.translateToString(true).length)
    const chunk = line.translateToString(shouldTrimRight, colStart, colEnd)

    if (line.isWrapped && y > startLine && logicalLines.length > 0) {
      logicalLines[logicalLines.length - 1] += chunk
    } else {
      logicalLines.push(chunk)
    }
  }

  return logicalLines.join('\n')
}

function buildCellStyle(cell: IBufferCell, invertSelection = false): string {
  const codes: string[] = []
  const isInverse = invertSelection ? !cell.isInverse() : cell.isInverse()

  if (cell.isBold()) codes.push('1')
  if (cell.isDim()) codes.push('2')
  if (cell.isItalic()) codes.push('3')
  if (cell.isUnderline()) codes.push('4')
  if (isInverse) codes.push('7')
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

function getLineSelectionCols(
  lineIndex: number,
  maxCols: number,
  selection?: TerminalSelectionRange | null
): { startCol: number, endCol: number } | null {
  if (!selection) return null
  const normalized = normalizeSelectionRange(selection)
  if (lineIndex < normalized.start.line || lineIndex > normalized.end.line) {
    return null
  }
  const startCol = lineIndex === normalized.start.line ? Math.max(0, normalized.start.col) : 0
  const endCol = lineIndex === normalized.end.line
    ? Math.min(maxCols - 1, normalized.end.col)
    : maxCols - 1
  if (startCol > endCol) {
    return null
  }
  return { startCol, endCol }
}

export function renderTerminalBufferLine(
  terminal: TerminalType,
  lineIndex: number,
  buffer: IBuffer = terminal.buffer.active,
  selection?: TerminalSelectionRange | null,
  padToCols?: number
): string {
  const line = buffer.getLine(lineIndex)
  const lineSelection = getLineSelectionCols(lineIndex, terminal.cols, selection)
  let lastNonEmptyCol = -1
  let currentStyle = ''
  let output = ''

  if (!line) {
    return padToCols ? ' '.repeat(padToCols) : ''
  }

  const maxScanCol = padToCols !== undefined
    ? Math.min(terminal.cols - 1, padToCols - 1)
    : terminal.cols - 1

  for (let col = maxScanCol; col >= 0; col--) {
    const cell = line.getCell(col)
    if (!cell) continue
    const chars = cell.getChars()
    const hasBg = !cell.isBgDefault() || cell.isInverse() || cell.isUnderline()
    if ((chars && chars !== ' ') || hasBg) {
      lastNonEmptyCol = col
      break
    }
  }

  if (lineSelection) {
    lastNonEmptyCol = Math.max(lastNonEmptyCol, Math.min(maxScanCol, lineSelection.endCol))
  }

  let renderedCols = 0
  for (let col = 0; col <= lastNonEmptyCol; col++) {
    const cell = line.getCell(col)
    if (!cell || cell.getWidth() === 0) continue

    const width = cell.getWidth()
    if (padToCols !== undefined && col + width > padToCols) {
      if (currentStyle) {
        output += '\x1b[0m'
        currentStyle = ''
      }
      output += ' '
      renderedCols = col + 1
      continue
    }

    const isSelected = Boolean(lineSelection && col >= lineSelection.startCol && col <= lineSelection.endCol)
    const nextStyle = buildCellStyle(cell, isSelected)
    if (nextStyle !== currentStyle) {
      output += nextStyle ? `\x1b[0;${nextStyle}m` : '\x1b[0m'
      currentStyle = nextStyle
    }
    output += cell.getChars() || ' '
    renderedCols = col + width
  }

  if (padToCols !== undefined) {
    const padCols = Math.max(0, padToCols - renderedCols)
    if (padCols > 0) {
      if (currentStyle) {
        output += '\x1b[0m'
      }
      output += ' '.repeat(padCols)
    }
  }

  return output
}

export function serializeTerminalBuffer(terminal: TerminalType): string {
  const buffer = terminal.buffer.normal
  const lines: string[] = []

  for (let y = 0; y < buffer.length; y++) {
    const rendered = renderTerminalBufferLine(terminal, y, buffer)
    if (buffer.getLine(y)?.isWrapped && lines.length > 0) {
      lines[lines.length - 1] += rendered
    } else {
      lines.push(rendered)
    }
  }

  while (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop()
  }

  return lines.map(line => `${line}\x1b[0m`).join('\r\n')
}

export function renderTerminalRows(
  terminal: TerminalType,
  startRow: number,
  endRow: number,
  rowOffset = 0,
  scrollOffset = 0,
  selection?: TerminalSelectionRange | null,
  colOffset = 0,
  boundedCols?: number
): string {
  const buffer = terminal.buffer.active
  const clampedStart = Math.max(1, startRow)
  const clampedEnd = Math.min(terminal.rows, endRow)
  const clampedScroll = Math.max(0, Math.min(buffer.baseY, Math.floor(scrollOffset)))
  const baseLine = buffer.baseY - clampedScroll
  const useBounded = colOffset > 0 || boundedCols !== undefined
  const paneCols = boundedCols ?? terminal.cols
  let output = ''

  for (let row = clampedStart; row <= clampedEnd; row++) {
    const lineIndex = baseLine + (row - 1)
    const line = buffer.getLine(lineIndex)
    output += `\x1b[${row + rowOffset};${colOffset + 1}H\x1b[0m`
    if (!line) {
      output += useBounded ? ' '.repeat(paneCols) : '\x1b[2K'
      continue
    }

    if (useBounded) {
      output += renderTerminalBufferLine(terminal, lineIndex, buffer, selection, paneCols) + '\x1b[0m'
    } else {
      output += renderTerminalBufferLine(terminal, lineIndex, buffer, selection) + '\x1b[0m\x1b[K'
    }
  }

  return output
}

export function buildNativeScrollbackPushSequence(
  lines: string[],
  totalRows: number
): string {
  let output = ''
  let offset = 0

  if (lines.length === 0 || totalRows < 1) {
    return ''
  }

  // Reset DECSTBM to full screen so newlines at the bottom row push top rows into native scrollback
  output += '\x1b[r'

  while (offset < lines.length) {
    const batchSize = Math.min(totalRows, lines.length - offset)
    for (let i = 0; i < batchSize; i++) {
      output += `\x1b[${i + 1};1H\x1b[0m${lines[offset + i]}\x1b[0m\x1b[K`
    }
    output += `\x1b[${totalRows};1H${'\r\n'.repeat(batchSize)}`
    offset += batchSize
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

export interface TopBarTransformOptions {
  manageAltScreen?: boolean
}

function buildClearRowsSequence(startRow: number, endRow: number): string {
  let out = ''
  for (let row = startRow; row <= endRow; row++) {
    out += `\x1b[${row};1H\x1b[2K`
  }
  return out
}

export function stripAltScreenSequences(data: string): string {
  if (!data.includes('\x1b[?')) {
    return data
  }
  // eslint-disable-next-line no-control-regex
  return data.replace(/\x1b\[\?([\d;]+)([hl])/g, (match, modeList: string, final: string) => {
    const modes = modeList.split(';').map(part => parseInt(part, 10))
    if (!modes.some(m => m === 1049 || m === 1047 || m === 47)) {
      return match
    }
    const remaining = modes.filter(m => m !== 1049 && m !== 1047 && m !== 47)
    return remaining.length > 0 ? `\x1b[?${remaining.join(';')}${final}` : ''
  })
}

export class TopBarAnsiTransformer {
  private pending = ''
  private originMode = false

  clearPending(): void {
    this.pending = ''
  }

  reset(): void {
    this.pending = ''
    this.originMode = false
  }

  transform(chunk: string, totalRows: number, rowOffset = 1, options: TopBarTransformOptions = {}): string {
    const manageAltScreen = Boolean(options.manageAltScreen)
    const offset = Math.max(0, rowOffset)
    const firstPhysRow = Math.min(Math.max(1, totalRows), 1 + offset)
    const maxRow = Math.max(firstPhysRow, totalRows)
    const maxLogicalRow = Math.max(1, maxRow - offset)
    const clampRow = (row: number) => Math.max(firstPhysRow, Math.min(maxRow, row + offset))
    const combined = this.pending + chunk

    this.pending = ''

    if (!combined.includes('\x1b')) {
      return combined
    }

    let input = combined
    // Buffer an incomplete trailing ESC or CSI sequence across PTY chunk boundaries
    // eslint-disable-next-line no-control-regex
    const trailingIncomplete = input.match(/\x1b(?:\[[\x30-\x3f]*[\x20-\x2f]*)?$/)
    if (trailingIncomplete && trailingIncomplete[0].length <= 64) {
      this.pending = trailingIncomplete[0]
      input = input.slice(0, input.length - this.pending.length)
    }

    if (!input.includes('\x1b')) {
      return input
    }

    // eslint-disable-next-line no-control-regex
    return input.replace(/\x1bc|\x1b\[([\x30-\x3f]*)([\x20-\x2f]*)([\x40-\x7e])/g, (match, params?: string, inter?: string, final?: string) => {
      if (match === '\x1bc') {
        this.originMode = false
        return `\x1bc\x1b[${firstPhysRow};${maxRow}r\x1b[${firstPhysRow};1H`
      }

      if (inter) {
        return match
      }

      const paramStr = params || ''

      // DEC private modes: track DECOM (?6) and re-apply top-bar scroll region on alt-screen enter/exit
      if (paramStr.startsWith('?') && (final === 'h' || final === 'l')) {
        const modes = paramStr.slice(1).split(';').map(part => parseInt(part, 10))
        if (modes.includes(6)) {
          this.originMode = final === 'h'
        }
        if (modes.some(m => m === 1049 || m === 1047 || m === 47)) {
          this.originMode = false
          if (manageAltScreen) {
            const remaining = modes.filter(m => m !== 1049 && m !== 1047 && m !== 47)
            const passthrough = remaining.length > 0 ? `\x1b[?${remaining.join(';')}${final}` : ''
            if (final === 'h') {
              return `${passthrough}\x1b[${firstPhysRow};${maxRow}r${buildClearRowsSequence(firstPhysRow, maxRow)}\x1b[${firstPhysRow};1H`
            }
            return `${passthrough}\x1b7\x1b[${firstPhysRow};${maxRow}r\x1b8`
          }
          if (final === 'h') {
            return `${match}\x1b[${firstPhysRow};${maxRow}r\x1b[${firstPhysRow};1H`
          }
          return `${match}\x1b7\x1b[${firstPhysRow};${maxRow}r\x1b8`
        }
        return match
      }

      if (paramStr.startsWith('?') || paramStr.startsWith('>') || paramStr.startsWith('<') || paramStr.startsWith('=')) {
        return match
      }

      // CUP / HVP: \x1b[H, \x1b[rH, \x1b[r;cH, \x1b[f, \x1b[r;cf
      if ((final === 'H' || final === 'f') && /^\d*(?:;\d*)?$/.test(paramStr)) {
        if (this.originMode) {
          return match
        }
        const [rowStr, colStr] = paramStr.split(';')
        const row = Math.max(1, rowStr ? parseInt(rowStr, 10) : 1)
        const col = Math.max(1, colStr ? parseInt(colStr, 10) : 1)
        return `\x1b[${clampRow(row)};${col}${final}`
      }

      // VPA: \x1b[rd
      if (final === 'd' && /^\d*$/.test(paramStr)) {
        if (this.originMode) {
          return match
        }
        const row = Math.max(1, paramStr ? parseInt(paramStr, 10) : 1)
        return `\x1b[${clampRow(row)}d`
      }

      // DECSTBM: \x1b[r, \x1b[0;0r, \x1b[t;br, \x1b[tr, \x1b[;br
      if (final === 'r' && /^\d*(?:;\d*)?$/.test(paramStr)) {
        let physTop = firstPhysRow
        let physBottom = maxRow

        if (paramStr !== '' && paramStr !== ';' && paramStr !== '0' && paramStr !== '0;0') {
          const [topStr, bottomStr] = paramStr.split(';')
          const rawTop = topStr ? parseInt(topStr, 10) : 1
          const rawBottom = bottomStr ? parseInt(bottomStr, 10) : maxLogicalRow
          const logicalTop = Math.max(1, rawTop)
          const logicalBottom = rawBottom === 0 ? maxLogicalRow : Math.max(1, rawBottom)
          physTop = clampRow(logicalTop)
          physBottom = clampRow(logicalBottom)
        }

        const seq = `\x1b[${physTop};${physBottom}r`
        return this.originMode ? seq : `${seq}\x1b[${firstPhysRow};1H`
      }

      return match
    })
  }
}

export function shiftAnsiRowsForTopBar(data: string, totalRows: number, rowOffset = 1): string {
  return new TopBarAnsiTransformer().transform(data, totalRows, rowOffset)
}

export interface SgrMouseEvent {
  button: number
  col: number
  row: number
  isRelease: boolean
}

export function extractSgrMouseEvents(chunk: string): { events: SgrMouseEvent[], remaining: string } {
  if (!chunk.includes('\x1b[<')) {
    return { events: [], remaining: chunk }
  }
  const events: SgrMouseEvent[] = []
  // eslint-disable-next-line no-control-regex
  const remaining = chunk.replace(/\x1b\[<(\d+);(\d+);(\d+)([Mm])/g, (_match, btnStr: string, colStr: string, rowStr: string, kind: string) => {
    events.push({
      button: parseInt(btnStr, 10),
      col: parseInt(colStr, 10),
      row: parseInt(rowStr, 10),
      isRelease: kind === 'm'
    })
    return ''
  })
  return { events, remaining }
}

export function shiftInputRowsForTopBar(
  chunk: string,
  totalRows: number,
  rowOffset = 1,
  colOffset = 0,
  maxCols?: number
): string {
  const offset = Math.max(0, rowOffset)
  const cOffset = Math.max(0, colOffset)
  const maxLogicalRow = Math.max(1, totalRows - offset)
  const clampCol = (rawCol: number) => {
    const shifted = Math.max(1, rawCol - cOffset)
    return maxCols !== undefined ? Math.min(Math.max(1, maxCols), shifted) : shifted
  }

  if (!chunk.includes('\x1b[')) {
    return chunk
  }

  return chunk
    // Cursor Position Report (CPR): \x1b[<row>;<col>R
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\[(\d+);(\d+)R/g, (_match, rowStr: string, colStr: string) => {
      const row = Math.max(1, Math.min(maxLogicalRow, parseInt(rowStr, 10) - offset))
      const col = cOffset > 0 || maxCols !== undefined ? clampCol(parseInt(colStr, 10)) : parseInt(colStr, 10)
      return `\x1b[${row};${col}R`
    })
    // SGR mouse events: \x1b[<btn;col;rowM / \x1b[<btn;col;rowm
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\[<(\d+);(\d+);(\d+)([Mm])/g, (_match, btn: string, colStr: string, rowStr: string, kind: string) => {
      const row = Math.max(1, Math.min(maxLogicalRow, parseInt(rowStr, 10) - offset))
      const col = cOffset > 0 || maxCols !== undefined ? clampCol(parseInt(colStr, 10)) : parseInt(colStr, 10)
      return `\x1b[<${btn};${col};${row}${kind}`
    })
}

export function preserveBareLineFeeds(data: string, prevEndedWithCR = false): { output: string, endedWithCR: boolean } {
  if (!data) {
    return { output: data, endedWithCR: prevEndedWithCR }
  }

  const endedWithCR = data.endsWith('\r')
  if (!data.includes('\n')) {
    return { output: data, endedWithCR }
  }

  let output = ''
  let lastIdx = 0
  for (let i = 0; i < data.length; i++) {
    if (data[i] === '\n') {
      const precededByCR = i === 0 ? prevEndedWithCR : data[i - 1] === '\r'
      if (!precededByCR) {
        output += data.slice(lastIdx, i) + '\x1bD'
        lastIdx = i + 1
      }
    }
  }

  if (lastIdx === 0) {
    return { output: data, endedWithCR }
  }
  return { output: output + data.slice(lastIdx), endedWithCR }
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
