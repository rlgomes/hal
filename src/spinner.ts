import chalk from 'chalk'
import stripAnsi from 'strip-ansi'

export type SpinnerColor = 'green' | 'orange' | 'yellow' | 'red'
export type SpinnerStatus = 'Watching' | 'Working' | 'Thinking' | 'Waiting' | 'Ask' | 'Response' | 'Failed' | 'Listening' | 'Running' | 'Error'
export type ChatHistoryRole = 'user' | 'hal' | 'action'

export interface ChatHistoryLine {
  role: ChatHistoryRole
  text: string
  isContinuation?: boolean
}

const HAL_EYE = '⦿'
const STATUS_BG = '#303030'
const TEXT_COLOR = '#e6e6e6'
const USER_TEXT_COLOR = '#9cdcfe'
const USER_PREFIX = 'you › '

export class Spinner {
  private state: 'idle' | 'busy' | 'done' = 'idle'
  private message = ''
  private status: SpinnerStatus = 'Watching'
  private color: SpinnerColor = 'green'
  private paused = false
  private promptMode = false
  private promptText = ''
  private promptCursor = 0
  private runningCmd = ''
  private barHeight = 1
  private responseMode = false
  private responseLines: string[] = []
  private allResponseLines: string[] = []
  private responseScrollOffset = 0
  private chatMode = false
  private chatHistory: ChatHistoryLine[] = []
  private chatThinking = false
  private chatThinkingMsg = 'Thinking'
  private chatScrollOffset = 0
  private shortcutHint = 'Ctrl + Space'

  setShortcutHint(shortcut?: string) {
    if (!shortcut || shortcut === 'none') {
      this.shortcutHint = 'Ctrl + Space'
    } else {
      this.shortcutHint = shortcut
        .split('+')
        .map(part => part.charAt(0).toUpperCase() + part.slice(1))
        .join(' + ')
    }
  }

  getShortcutHint(): string {
    return this.shortcutHint
  }

  setupScrollRegion() {
    const rows = process.stdout.rows || 24
    const save = '\x1b7'
    const restore = '\x1b8'

    if (rows <= 1) return
    process.stdout.write(`\n\x1b[1A${save}\x1b[1;${rows - 1}r${restore}`)
  }

  applyScrollRegion() {
    const rows = process.stdout.rows || 24
    const save = '\x1b7'
    const restore = '\x1b8'

    if (rows <= 1) return
    const bottom = Math.max(1, rows - this.barHeight)
    process.stdout.write(`${save}\x1b[1;${bottom}r${restore}`)
  }

  pause() {
    this.paused = true
  }

  resume() {
    this.paused = false
    this.applyScrollRegion()
    this.refresh()
  }

  idle(force = false) {
    if (this.state === 'done' && !force) return
    if (this.state === 'busy' && !force) return
    if (this.promptMode && !force) return
    if (this.chatMode && !force) return
    this.clearExtraRows(1)
    this.responseMode = false
    this.responseLines = []
    this.chatMode = false
    this.chatHistory = []
    this.chatThinking = false
    this.chatScrollOffset = 0
    this.state = 'idle'
    this.promptMode = false
    this.runningCmd = ''
    this.message = ''
    this.status = 'Watching'
    this.color = 'green'
    this.refresh()
  }

  watching(force = false) {
    this.idle(force)
  }

  listening(force = false) {
    this.idle(force)
  }

  running(cmd: string, force = false) {
    if (this.state === 'done' && !force) return
    if (this.state === 'busy' && !force) return
    this.clearExtraRows(1)
    this.responseMode = false
    this.responseLines = []
    this.state = 'busy'
    this.promptMode = false
    this.runningCmd = cmd.trim()
    this.updateRunningMessage()
    this.status = 'Working'
    this.color = 'orange'
    this.refresh()
  }

  private updateRunningMessage() {
    if (!this.runningCmd) {
      this.message = 'Running'
      return
    }
    const cols = process.stdout.columns || 80
    const maxCmdLen = Math.max(20, Math.floor(cols / 2))
    const displayCmd = this.runningCmd.length > maxCmdLen
      ? `${this.runningCmd.slice(0, maxCmdLen - 3)}...`
      : this.runningCmd
    this.message = `Running '${displayCmd}'`
  }

  start(message?: string, force = false) {
    if (this.state === 'busy' && !force) return
    this.clearExtraRows(1)
    this.responseMode = false
    this.responseLines = []
    this.state = 'busy'
    this.promptMode = false
    this.runningCmd = ''
    this.message = message || ''
    this.status = 'Thinking'
    this.color = 'orange'
    this.refresh()
  }

  thinking(message?: string, force = false) {
    this.start(message, force)
  }

  waiting(message?: string, force = false) {
    if (this.state === 'busy' && !force) return
    this.clearExtraRows(1)
    this.responseMode = false
    this.responseLines = []
    this.state = 'done'
    this.promptMode = false
    this.runningCmd = ''
    this.message = message || ''
    this.status = 'Waiting'
    this.color = 'orange'
    this.refresh()
  }

  error(message = 'Failed') {
    this.clearExtraRows(1)
    this.responseMode = false
    this.responseLines = []
    this.state = 'done'
    this.promptMode = false
    this.runningCmd = ''
    this.color = 'red'
    this.message = message
    this.status = 'Failed'
    this.refresh()
  }

  fix(message = 'Fix available') {
    this.waiting(message, true)
  }

  stop(finalChar?: string, color: SpinnerColor = 'green', message?: string, status?: SpinnerStatus) {
    if (this.state !== 'busy') return
    this.clearExtraRows(1)
    this.responseMode = false
    this.responseLines = []
    this.state = 'done'
    this.promptMode = false
    this.runningCmd = ''
    this.color = color === 'yellow' ? 'orange' : color
    this.message = message || ''
    this.status = status || (color === 'red' ? 'Failed' : (color === 'orange' || color === 'yellow' ? 'Waiting' : 'Watching'))
    this.refresh(finalChar)
  }

  hide() {
    const rows = process.stdout.rows || 24
    const save = '\x1b7'
    const restore = '\x1b8'

    this.clearExtraRows(1)
    this.responseMode = false
    this.responseLines = []
    this.state = 'idle'
    this.paused = false
    this.promptMode = false
    this.runningCmd = ''
    process.stdout.write(`${save}\x1b[${rows};1H\x1b[0m\x1b[2K\x1b[r${restore}`)
  }

  isActive() {
    return this.state === 'busy'
  }

  isPrompting(): boolean {
    return this.promptMode
  }

  getPromptText(): string {
    return this.promptText
  }

  getPromptCursor(): number {
    return this.promptCursor
  }

  getBarHeight(): number {
    return this.barHeight
  }

  isShowingResponse(): boolean {
    return this.responseMode || this.chatMode
  }

  private formatChatHistoryLine(entry: ChatHistoryLine): string {
    if (entry.role === 'user') {
      const prefix = entry.isContinuation ? ' '.repeat(USER_PREFIX.length) : USER_PREFIX
      return `${prefix}${entry.text}`
    }
    return entry.text
  }

  private pushUserChatLines(query: string, maxWidth: number) {
    const contentWidth = Math.max(10, maxWidth - USER_PREFIX.length)
    const wrapped = this.wrapText(query, contentWidth)
    const lines = wrapped.length > 0 ? wrapped : [query]
    lines.forEach((line, index) => {
      this.chatHistory.push({
        role: 'user',
        text: line,
        ...(index > 0 ? { isContinuation: true } : {})
      })
    })
  }

  private pushHalChatLines(text: string, maxWidth: number, actionMsg?: string) {
    let cleanText = stripAnsi(text).trim()
    if (actionMsg) {
      cleanText = cleanText.replace(/```[\w]*\n?[\s\S]*?```/g, '').trim()
    } else {
      cleanText = cleanText.replace(/```[\w]*\n?/g, '').replace(/```/g, '').trim()
    }

    const wrapped = cleanText ? this.wrapText(cleanText, maxWidth) : []
    wrapped.forEach((line) => {
      this.chatHistory.push({ role: 'hal', text: line })
    })

    if (actionMsg) {
      this.chatHistory.push({ role: 'action', text: actionMsg.trim() })
    } else if (wrapped.length === 0) {
      this.chatHistory.push({ role: 'hal', text: 'Done' })
    }
  }

  getResponseLines(): string[] {
    if (this.chatMode) {
      return this.chatHistory.map(entry => this.formatChatHistoryLine(entry))
    }
    return [...this.responseLines]
  }

  getAllResponseLines(): string[] {
    if (this.chatMode) {
      return this.chatHistory.map(entry => this.formatChatHistoryLine(entry))
    }
    return [...this.allResponseLines]
  }

  isResponseScrollable(): boolean {
    if (this.chatMode) {
      return this.chatHistory.length + 1 > this.barHeight
    }
    return this.responseMode && this.allResponseLines.length > this.barHeight
  }

  isChatMode(): boolean {
    return this.chatMode
  }

  getChatHistory(): string[] {
    return this.chatHistory.map(entry => this.formatChatHistoryLine(entry))
  }

  getChatHistoryEntries(): ChatHistoryLine[] {
    return this.chatHistory.map(entry => ({ ...entry }))
  }

  getChatScrollOffset(): number {
    return this.chatScrollOffset
  }

  isChatScrollable(): boolean {
    const totalCount = this.chatHistory.length + 1
    return this.chatMode && totalCount > this.barHeight
  }

  canScrollUp(): boolean {
    if (this.chatMode) {
      return this.chatScrollOffset > 0
    }
    return this.responseMode && this.responseScrollOffset > 0
  }

  canScrollDown(): boolean {
    if (this.chatMode) {
      const totalCount = this.chatHistory.length + 1
      return (this.chatScrollOffset + this.barHeight < totalCount)
    }
    return this.responseMode && (this.responseScrollOffset + this.barHeight < this.allResponseLines.length)
  }

  getScrollOffset(): number {
    if (this.chatMode) {
      return this.chatScrollOffset
    }
    return this.responseScrollOffset
  }

  scrollUp(delta = 1): boolean {
    if (this.chatMode) {
      if (this.chatScrollOffset <= 0) return false
      this.chatScrollOffset = Math.max(0, this.chatScrollOffset - delta)
      this.renderChat()
      return true
    }
    if (!this.responseMode || this.responseScrollOffset <= 0) return false
    this.responseScrollOffset = Math.max(0, this.responseScrollOffset - delta)
    this.updateVisibleResponseLines()
    this.renderResponse()
    return true
  }

  scrollDown(delta = 1): boolean {
    if (this.chatMode) {
      const totalCount = this.chatHistory.length + 1
      const maxOffset = Math.max(0, totalCount - this.barHeight)
      if (this.chatScrollOffset >= maxOffset) return false
      this.chatScrollOffset = Math.min(maxOffset, this.chatScrollOffset + delta)
      this.renderChat()
      return true
    }
    if (!this.responseMode) return false
    const maxOffset = Math.max(0, this.allResponseLines.length - this.barHeight)
    if (this.responseScrollOffset >= maxOffset) return false
    this.responseScrollOffset = Math.min(maxOffset, this.responseScrollOffset + delta)
    this.updateVisibleResponseLines()
    this.renderResponse()
    return true
  }

  private updateVisibleResponseLines() {
    this.responseLines = this.allResponseLines.slice(
      this.responseScrollOffset,
      this.responseScrollOffset + this.barHeight
    )
  }

  collapseChat() {
    if (!this.chatMode && this.barHeight <= 1) return
    this.chatMode = false
    this.chatHistory = []
    this.chatThinking = false
    this.chatScrollOffset = 0
    this.promptMode = false
    this.promptText = ''
    this.promptCursor = 0
    this.clearExtraRows(1)
    this.restoreCursor()
    this.idle(true)
  }

  collapseResponse() {
    if (this.chatMode) {
      this.collapseChat()
      return
    }
    if (!this.responseMode && this.barHeight <= 1) return
    this.responseMode = false
    this.responseLines = []
    this.allResponseLines = []
    this.responseScrollOffset = 0
    this.clearExtraRows(1)
    this.restoreCursor()
    this.idle(true)
  }

  private setBarHeight(newHeight: number) {
    const totalRows = process.stdout.rows || 24
    const oldHeight = this.barHeight
    if (newHeight === oldHeight) return
    if (newHeight > oldHeight && totalRows > newHeight) {
      const delta = newHeight - oldHeight
      process.stdout.write(`\x1b[?25l\x1b[${totalRows};1H${'\n'.repeat(delta)}\x1b[1;${totalRows - newHeight}r\x1b[?25h`)
      this.barHeight = newHeight
    } else if (newHeight < oldHeight) {
      this.clearExtraRows(newHeight)
    }
  }

  private wrapText(text: string, maxWidth: number): string[] {
    const rawParagraphs = text ? text.split(/\r?\n/) : []
    const wrapped: string[] = []

    for (const para of rawParagraphs) {
      const trimmed = para.trim()
      if (!trimmed) continue
      if (trimmed.length <= maxWidth) {
        wrapped.push(trimmed)
      } else {
        const words = trimmed.split(/\s+/)
        let curLine = ''
        for (const word of words) {
          if (!curLine) {
            curLine = word
          } else if (curLine.length + 1 + word.length <= maxWidth) {
            curLine += ' ' + word
          } else {
            wrapped.push(curLine)
            curLine = word
          }
        }
        if (curLine) {
          wrapped.push(curLine)
        }
      }
    }
    return wrapped
  }

  addChatPrompt(query: string) {
    const cols = process.stdout.columns || 80
    const totalRows = process.stdout.rows || 24
    const targetWidth = Math.max(0, cols - 1)
    const maxWidth = Math.max(10, targetWidth - 2)
    const maxLines = Math.min(10, Math.max(1, totalRows - 3))

    this.chatMode = true
    this.promptMode = true
    this.responseMode = false
    this.state = 'busy'
    this.color = 'orange'
    this.status = 'Thinking'
    this.chatThinking = true
    this.chatThinkingMsg = 'Thinking'

    this.pushUserChatLines(query, maxWidth)

    const totalCount = this.chatHistory.length + 1
    const newHeight = Math.max(1, Math.min(maxLines, totalCount))
    this.setBarHeight(newHeight)
    this.chatScrollOffset = Math.max(0, totalCount - newHeight)

    this.renderChat()
  }

  setChatThinking(msg = 'Thinking') {
    this.chatThinking = true
    this.chatThinkingMsg = msg
    this.renderChat()
  }

  addChatResponse(text: string, actionMsg?: string) {
    const cols = process.stdout.columns || 80
    const totalRows = process.stdout.rows || 24
    const targetWidth = Math.max(0, cols - 1)
    const maxWidth = Math.max(10, targetWidth - 2)
    const maxLines = Math.min(10, Math.max(1, totalRows - 3))

    this.chatMode = true
    this.promptMode = true
    this.responseMode = false
    this.chatThinking = false
    this.state = 'done'
    this.color = 'green'
    this.status = 'Watching'

    this.pushHalChatLines(text, maxWidth, actionMsg)

    this.promptText = ''
    this.promptCursor = 0
    this.promptMode = true

    const totalCount = this.chatHistory.length + 1
    const newHeight = Math.max(1, Math.min(maxLines, totalCount))
    this.setBarHeight(newHeight)
    this.chatScrollOffset = Math.max(0, totalCount - newHeight)

    this.renderChat()
  }

  loadChatHistory(entries: Array<{ role: 'user' | 'hal', text: string, action?: string }>) {
    const cols = process.stdout.columns || 80
    const targetWidth = Math.max(0, cols - 1)
    const maxWidth = Math.max(10, targetWidth - 2)

    this.chatHistory = []
    for (const entry of entries) {
      if (entry.role === 'user') {
        this.pushUserChatLines(entry.text, maxWidth)
      } else {
        this.pushHalChatLines(entry.text, maxWidth, entry.action)
      }
    }
  }

  openChatView(promptText = '', promptCursor?: number) {
    this.chatMode = true
    this.promptMode = true
    this.responseMode = false
    this.chatThinking = false
    this.promptText = promptText
    this.promptCursor = promptCursor !== undefined ? Math.max(0, Math.min(promptText.length, promptCursor)) : promptText.length

    const totalRows = process.stdout.rows || 24
    const maxLines = Math.min(10, Math.max(1, totalRows - 3))
    const totalCount = this.chatHistory.length + 1
    const newHeight = Math.max(1, Math.min(maxLines, totalCount))
    this.setBarHeight(newHeight)
    this.chatScrollOffset = Math.max(0, totalCount - newHeight)
    this.renderChat()
  }

  showResponse(text: string, actionMsg?: string) {
    this.state = 'done'
    this.promptMode = false
    this.runningCmd = ''
    this.responseMode = true
    this.color = 'green'
    this.status = 'Watching'

    const cols = process.stdout.columns || 80
    const totalRows = process.stdout.rows || 24
    const targetWidth = Math.max(0, cols - 1)
    const rightSideSample = `Response ${HAL_EYE}`
    const rightLen = stripAnsi(rightSideSample).length
    const maxTextWidth = Math.max(10, targetWidth - rightLen - 2)

    let cleanText = stripAnsi(text).trim()
    if (actionMsg) {
      cleanText = cleanText.replace(/```[\w]*\n?[\s\S]*?```/g, '').trim()
    } else {
      cleanText = cleanText.replace(/```[\w]*\n?/g, '').replace(/```/g, '').trim()
    }

    const wrapped = this.wrapText(cleanText, maxTextWidth)

    const maxLines = Math.min(10, Math.max(1, totalRows - 3))
    const allLines: string[] = []

    if (actionMsg) {
      allLines.push(...wrapped)
      allLines.push(actionMsg.trim())
    } else if (wrapped.length > 0) {
      allLines.push(...wrapped)
    } else {
      allLines.push('Done')
    }

    this.allResponseLines = allLines
    this.responseScrollOffset = 0
    const newHeight = Math.max(1, Math.min(maxLines, allLines.length))
    this.setBarHeight(newHeight)
    this.updateVisibleResponseLines()

    this.renderResponse()
  }

  private clearExtraRows(newHeight = 1) {
    const totalRows = process.stdout.rows || 24
    if (this.barHeight > newHeight) {
      let clearSeq = '\x1b[?25l'
      for (let r = totalRows - this.barHeight + 1; r <= totalRows - newHeight; r++) {
        clearSeq += `\x1b[${r};1H\x1b[2K`
      }
      clearSeq += `\x1b[1;${Math.max(1, totalRows - newHeight)}r\x1b[?25h`
      process.stdout.write(clearSeq)
      this.barHeight = newHeight
    }
  }

  private renderResponse() {
    if (this.paused) return
    const cols = process.stdout.columns || 80
    const totalRows = process.stdout.rows || 24
    const targetWidth = Math.max(0, cols - 1)
    const K = this.barHeight
    const bgSeq = chalk.bgHex(STATUS_BG)(' ').replace(' ', '').replace('\x1b[49m', '')

    let buffer = '\x1b[?25l'

    for (let i = 0; i < K; i++) {
      const r = totalRows - K + 1 + i
      const lineText = this.responseLines[i] || ''
      let content = ''

      if (i === 0) {
        const eyeGlyph = HAL_EYE
        const eye = chalk.bold.cyan(eyeGlyph)
        const statusText = chalk.cyan('Response')
        let hint = ''
        if (targetWidth >= 45 && this.isResponseScrollable()) {
          hint = '↑↓ to scroll • <Escape> to exit'
        } else if (targetWidth >= 35) {
          hint = '<Escape> to exit'
        }
        const hintStyled = hint ? `${chalk.hex('#888888')(hint)} ${chalk.hex('#666666')('•')} ` : ''
        const rightSide = `${hintStyled}${statusText} ${eye}`
        const rightLen = stripAnsi(rightSide).length
        const leftStyled = chalk.hex(TEXT_COLOR)(lineText)
        const leftLen = stripAnsi(lineText).length
        const padLen = Math.max(1, targetWidth - leftLen - rightLen)
        content = `${leftStyled}${' '.repeat(padLen)}${rightSide}`
      } else {
        const leftStyled = chalk.hex(TEXT_COLOR)(lineText)
        const leftLen = stripAnsi(lineText).length
        const padLen = Math.max(0, targetWidth - leftLen)
        content = `${leftStyled}${' '.repeat(padLen)}`
      }

      const styledBar = chalk.bgHex(STATUS_BG)(content)
      // eslint-disable-next-line no-control-regex
      const coloredBar = bgSeq ? styledBar.replace(/\x1b\[0m/g, `\x1b[0m${bgSeq}`).replace(/\x1b\[49m$/, '') : styledBar
      const finalLine = bgSeq ? `${coloredBar}${bgSeq}\x1b[K\x1b[0m` : `${coloredBar}\x1b[K`

      buffer += `\x1b[${r};1H${finalLine}`
    }

    buffer += '\x1b[?25h'
    process.stdout.write(buffer)
  }

  private renderChat() {
    if (this.paused) return
    const cols = process.stdout.columns || 80
    const totalRows = process.stdout.rows || 24
    const targetWidth = Math.max(0, cols - 1)
    const K = this.barHeight
    const bgSeq = chalk.bgHex(STATUS_BG)(' ').replace(' ', '').replace('\x1b[49m', '')

    type ChatItem =
      | { type: 'history'; entry: ChatHistoryLine }
      | { type: 'thinking'; message: string }
      | { type: 'prompt'; text: string; cursor: number }

    const items: ChatItem[] = this.chatHistory.map(entry => ({ type: 'history', entry }))
    if (this.chatThinking) {
      items.push({ type: 'thinking', message: this.chatThinkingMsg })
    } else {
      items.push({ type: 'prompt', text: this.promptText, cursor: this.promptCursor })
    }

    const visibleItems = items.slice(this.chatScrollOffset, this.chatScrollOffset + K)

    let buffer = '\x1b[?25l'
    let activePromptRow: number | undefined
    let activePromptCol: number | undefined

    for (let i = 0; i < K; i++) {
      const r = totalRows - K + 1 + i
      const item = visibleItems[i]
      if (!item) {
        buffer += `\x1b[${r};1H${bgSeq ? `${bgSeq}${' '.repeat(targetWidth)}\x1b[K\x1b[0m` : '\x1b[K'}`
        continue
      }

      let content = ''

      if (item.type === 'history') {
        const entry = item.entry
        const displayText = this.formatChatHistoryLine(entry)
        let leftStyled = ''
        if (entry.role === 'user') {
          if (entry.isContinuation) {
            leftStyled = `${' '.repeat(USER_PREFIX.length)}${chalk.hex(USER_TEXT_COLOR)(entry.text)}`
          } else {
            leftStyled = `${chalk.bold.cyan(USER_PREFIX)}${chalk.hex(USER_TEXT_COLOR)(entry.text)}`
          }
        } else if (entry.role === 'action') {
          leftStyled = chalk.yellow(entry.text)
        } else if (entry.text.startsWith('> Auto-executing:')) {
          leftStyled = chalk.yellow(entry.text)
        } else {
          leftStyled = chalk.hex(TEXT_COLOR)(entry.text)
        }

        const leftLen = stripAnsi(displayText).length

        if (i === 0 && (this.chatScrollOffset > 0 || !visibleItems.some(v => v.type === 'prompt'))) {
          const eyeGlyph = HAL_EYE
          const eye = chalk.bold.cyan(eyeGlyph)
          const statusText = chalk.cyan('Chat')
          let hint = ''
          if (targetWidth >= 45 && this.isChatScrollable()) {
            hint = '↑↓ to scroll • <Escape> to exit'
          } else if (targetWidth >= 35) {
            hint = '<Escape> to exit'
          }
          const hintStyled = hint ? `${chalk.hex('#888888')(hint)} ${chalk.hex('#666666')('•')} ` : ''
          const rightSide = `${hintStyled}${statusText} ${eye}`
          const rightLen = stripAnsi(rightSide).length
          const padLen = Math.max(1, targetWidth - leftLen - rightLen)
          content = `${leftStyled}${' '.repeat(padLen)}${rightSide}`
        } else {
          const padLen = Math.max(0, targetWidth - leftLen)
          content = `${leftStyled}${' '.repeat(padLen)}`
        }
      } else if (item.type === 'thinking') {
        const eyeGlyph = HAL_EYE
        const eye = chalk.bold.hex('#FFA500')(eyeGlyph)
        const statusText = chalk.hex('#FFA500')('Thinking')
        let hint = ''
        if (targetWidth >= 45 && this.isChatScrollable()) {
          hint = '↑↓ to scroll • <Escape> to exit'
        } else if (targetWidth >= 35) {
          hint = '<Escape> to exit'
        }
        const hintStyled = hint ? `${chalk.hex('#888888')(hint)} ${chalk.hex('#666666')('•')} ` : ''
        const rightSide = `${hintStyled}${statusText} ${eye}`
        const rightLen = stripAnsi(rightSide).length
        const leftText = `... ${item.message || 'Thinking'}`
        const leftStyled = chalk.hex('#FFA500')(leftText)
        const leftLen = stripAnsi(leftText).length
        const padLen = Math.max(1, targetWidth - leftLen - rightLen)
        content = `${leftStyled}${' '.repeat(padLen)}${rightSide}`
      } else if (item.type === 'prompt') {
        activePromptRow = r
        const eyeGlyph = HAL_EYE
        let hint = ''
        if (targetWidth >= 45 && this.isChatScrollable()) {
          hint = '↑↓ to scroll • <Escape> to exit'
        } else if (targetWidth >= 35) {
          hint = '<Escape> to exit'
        }
        const hintStyled = hint ? `${chalk.hex('#888888')(hint)} ${chalk.hex('#666666')('•')} ` : ''
        const rightSide = `${hintStyled}${chalk.cyan('Ask')} ${chalk.bold.cyan(eyeGlyph)}`
        const rightLen = stripAnsi(rightSide).length
        const prefix = '> '
        const prefixLen = prefix.length
        const maxTextLen = Math.max(0, targetWidth - rightLen - prefixLen - 1)

        let displayStart = 0
        if (item.cursor > maxTextLen - 1) {
          displayStart = Math.min(item.cursor - maxTextLen + 5, item.text.length - maxTextLen)
          if (displayStart < 0) displayStart = 0
        }
        const visibleText = item.text.slice(displayStart, displayStart + maxTextLen)
        const relativeCursor = item.cursor - displayStart

        const prefixStyled = chalk.bold.cyan(prefix)
        const textStyled = chalk.hex(TEXT_COLOR)(visibleText)
        const leftPart = `${prefixStyled}${textStyled}`
        const leftLen = prefixLen + visibleText.length
        const padLen = Math.max(1, targetWidth - leftLen - rightLen)
        content = `${leftPart}${' '.repeat(padLen)}${rightSide}`
        activePromptCol = 1 + prefixLen + relativeCursor
      }

      const styledBar = chalk.bgHex(STATUS_BG)(content)
      // eslint-disable-next-line no-control-regex
      const coloredBar = bgSeq ? styledBar.replace(/\x1b\[0m/g, `\x1b[0m${bgSeq}`).replace(/\x1b\[49m$/, '') : styledBar
      const finalLine = bgSeq ? `${coloredBar}${bgSeq}\x1b[K\x1b[0m` : `${coloredBar}\x1b[K`

      buffer += `\x1b[${r};1H${finalLine}`
    }

    if (activePromptRow !== undefined && activePromptCol !== undefined) {
      buffer += `\x1b[${activePromptRow};${activePromptCol}H\x1b[?25h`
    } else {
      buffer += '\x1b[?25l'
    }

    process.stdout.write(buffer)
  }

  saveCursor() {
    process.stdout.write('\x1b7')
  }

  restoreCursor() {
    process.stdout.write('\x1b8')
  }

  prompt(text: string, cursorOffset?: number) {
    if (this.chatMode) {
      this.promptMode = true
      this.promptText = text
      this.promptCursor = cursorOffset !== undefined ? Math.max(0, Math.min(text.length, cursorOffset)) : text.length
      const totalCount = this.chatHistory.length + (this.chatThinking ? 1 : 1)
      const maxOffset = Math.max(0, totalCount - this.barHeight)
      this.chatScrollOffset = maxOffset
      this.renderChat()
      return
    }
    this.clearExtraRows(1)
    this.responseMode = false
    this.responseLines = []
    this.promptMode = true
    this.promptText = text
    this.promptCursor = cursorOffset !== undefined ? Math.max(0, Math.min(text.length, cursorOffset)) : text.length
    this.refresh()
  }

  endPrompt() {
    this.promptMode = false
    this.promptText = ''
    this.promptCursor = 0
  }

  refresh(char?: string, color?: SpinnerColor, message?: string, status?: SpinnerStatus | string) {
    if (this.paused) return

    if (this.chatMode) {
      this.renderChat()
      return
    }

    if (this.responseMode) {
      this.renderResponse()
      return
    }

    const cols = process.stdout.columns || 80
    const targetWidth = Math.max(0, cols - 1)

    if (this.promptMode) {
      const eyeGlyph = char || HAL_EYE
      let hint = ''
      if (targetWidth >= 35) {
        hint = '<Escape> to exit'
      }
      const hintStyled = hint ? `${chalk.hex('#888888')(hint)} ${chalk.hex('#666666')('•')} ` : ''
      const rightSide = `${hintStyled}${chalk.cyan('Ask')} ${chalk.bold.cyan(eyeGlyph)}`
      const rightLen = stripAnsi(rightSide).length
      const prefix = '> '
      const prefixLen = prefix.length
      const maxTextLen = Math.max(0, targetWidth - rightLen - prefixLen - 1)

      let displayStart = 0
      if (this.promptCursor > maxTextLen - 1) {
        displayStart = Math.min(this.promptCursor - maxTextLen + 5, this.promptText.length - maxTextLen)
        if (displayStart < 0) displayStart = 0
      }
      const visibleText = this.promptText.slice(displayStart, displayStart + maxTextLen)
      const relativeCursor = this.promptCursor - displayStart

      const prefixStyled = chalk.bold.cyan(prefix)
      const textStyled = chalk.hex(TEXT_COLOR)(visibleText)
      const leftPart = `${prefixStyled}${textStyled}`
      const leftLen = prefixLen + visibleText.length
      const padLen = Math.max(1, targetWidth - leftLen - rightLen)
      const content = `${leftPart}${' '.repeat(padLen)}${rightSide}`

      const styledBar = chalk.bgHex(STATUS_BG)(content)
      const bgSeq = chalk.bgHex(STATUS_BG)(' ').replace(' ', '').replace('\x1b[49m', '')
      // eslint-disable-next-line no-control-regex
      const coloredBar = bgSeq ? styledBar.replace(/\x1b\[0m/g, `\x1b[0m${bgSeq}`).replace(/\x1b\[49m$/, '') : styledBar
      const finalContent = bgSeq ? `${coloredBar}${bgSeq}\x1b[K\x1b[0m` : `${coloredBar}\x1b[K`

      const cursorCol = 1 + prefixLen + relativeCursor
      this.renderBottomBar(finalContent, cursorCol)
      return
    }

    if ((this.status === 'Working' || (this.status as string) === 'Running') && this.runningCmd && message === undefined) {
      this.updateRunningMessage()
    }

    const activeColor = color || this.color
    const activeStatus = (status || (message && ['Watching', 'Working', 'Thinking', 'Waiting', 'Ask', 'Response', 'Failed', 'Listening', 'Running', 'Error'].includes(message) ? message : undefined) || (color ? (color === 'green' ? 'Watching' : (color === 'red' ? 'Failed' : 'Thinking')) : this.status)) as SpinnerStatus
    const rawMsg = message !== undefined ? message : this.message
    const activeMsg = (rawMsg && ['Watching', 'Working', 'Thinking', 'Waiting', 'Ask', 'Response', 'Failed', 'Listening', 'Running', 'Error'].includes(rawMsg)) ? '' : rawMsg
    const eyeGlyph = char || HAL_EYE

    let eye = ''
    let statusText = ''

    if (activeColor === 'green') {
      eye = chalk.bold.greenBright(eyeGlyph)
      statusText = chalk.green(activeStatus)
    } else if (activeColor === 'orange' || activeColor === 'yellow') {
      eye = chalk.bold.hex('#FFA500')(eyeGlyph)
      statusText = chalk.hex('#FFA500')(activeStatus)
    } else {
      eye = chalk.bold.redBright(eyeGlyph)
      statusText = chalk.red(activeStatus)
    }

    let hint = ''
    if (!activeMsg) {
      if (targetWidth >= 35) {
        hint = `<${this.shortcutHint}> to chat`
      }
    }
    const hintStyled = hint ? `${chalk.hex('#888888')(hint)} ${chalk.hex('#666666')('•')} ` : ''
    const rightSide = `${hintStyled}${statusText} ${eye}`
    const rightLen = stripAnsi(rightSide).length

    let content = ''

    if (activeMsg) {
      const maxLeftLen = Math.max(0, targetWidth - rightLen - 1)
      const rawLeft = activeMsg.trim()
      const rawLeftLen = stripAnsi(rawLeft).length
      const displayLeft = rawLeftLen > maxLeftLen
        ? (maxLeftLen > 3 ? `${rawLeft.slice(0, maxLeftLen - 3)}...` : rawLeft.slice(0, maxLeftLen))
        : rawLeft
      const leftLen = stripAnsi(displayLeft).length

      let leftStyled = displayLeft
      if (!displayLeft.includes('\x1b[')) {
        leftStyled = chalk.hex(TEXT_COLOR)(displayLeft)
      }

      if (leftLen > 0 && targetWidth > rightLen) {
        const padLen = Math.max(1, targetWidth - leftLen - rightLen)
        content = `${leftStyled}${' '.repeat(padLen)}${rightSide}`
      } else {
        const padLen = Math.max(0, targetWidth - rightLen)
        content = `${' '.repeat(padLen)}${rightSide}`
      }
    } else {
      const padLen = Math.max(0, targetWidth - rightLen)
      content = `${' '.repeat(padLen)}${rightSide}`
    }

    // Apply subtle dark gray background to the entire status bar
    const styledBar = chalk.bgHex(STATUS_BG)(content)
    const bgSeq = chalk.bgHex(STATUS_BG)(' ').replace(' ', '').replace('\x1b[49m', '')
    // eslint-disable-next-line no-control-regex
    const coloredBar = bgSeq ? styledBar.replace(/\x1b\[0m/g, `\x1b[0m${bgSeq}`).replace(/\x1b\[49m$/, '') : styledBar
    const finalContent = bgSeq ? `${coloredBar}${bgSeq}\x1b[K\x1b[0m` : `${coloredBar}\x1b[K`

    this.renderBottomBar(finalContent)
  }

  private renderBottomBar(content: string, cursorCol?: number) {
    const rows = process.stdout.rows || 24
    const save = '\x1b7'
    const restore = '\x1b8'

    if (cursorCol !== undefined) {
      process.stdout.write(`\x1b[?25l\x1b[${rows};1H${content}\x1b[${rows};${cursorCol}H\x1b[?25h`)
    } else {
      process.stdout.write(`\x1b[?25l${save}\x1b[${rows};1H${content}${restore}\x1b[?25h`)
    }
  }
}
