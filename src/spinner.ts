import chalk from 'chalk'
import stripAnsi from 'strip-ansi'

export type SpinnerColor = 'green' | 'orange' | 'yellow' | 'red'
export type SpinnerStatus = 'Listening' | 'Thinking' | 'Waiting' | 'Running' | 'Error'

const HAL_EYE = '⦿'
const STATUS_BG = '#303030'
const TEXT_COLOR = '#e6e6e6'

export class Spinner {
  private state: 'idle' | 'busy' | 'done' = 'idle'
  private message = ''
  private status: SpinnerStatus = 'Listening'
  private color: SpinnerColor = 'green'
  private paused = false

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
    process.stdout.write(`${save}\x1b[1;${rows - 1}r${restore}`)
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
    this.state = 'idle'
    this.message = ''
    this.status = 'Listening'
    this.color = 'green'
    this.refresh()
  }

  listening(force = false) {
    this.idle(force)
  }

  running(cmd: string, force = false) {
    if (this.state === 'done' && !force) return
    if (this.state === 'busy' && !force) return
    this.state = 'busy'
    const trimmed = cmd.trim()
    const displayCmd = trimmed.length > 20 ? `${trimmed.slice(0, 17)}...` : trimmed
    this.message = displayCmd ? `Running '${displayCmd}'` : 'Running'
    this.status = 'Running'
    this.color = 'orange'
    this.refresh()
  }

  start(message?: string, force = false) {
    if (this.state === 'busy' && !force) return
    this.state = 'busy'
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
    this.state = 'done'
    this.message = message || ''
    this.status = 'Waiting'
    this.color = 'orange'
    this.refresh()
  }

  error(message = 'Error') {
    this.state = 'done'
    this.color = 'red'
    this.message = message
    this.status = 'Error'
    this.refresh()
  }

  fix(message = 'Fix available') {
    this.waiting(message, true)
  }

  stop(finalChar?: string, color: SpinnerColor = 'green', message?: string, status?: SpinnerStatus) {
    if (this.state !== 'busy') return
    this.state = 'done'
    this.color = color === 'yellow' ? 'orange' : color
    this.message = message || ''
    this.status = status || (color === 'red' ? 'Error' : (color === 'orange' || color === 'yellow' ? 'Waiting' : 'Listening'))
    this.refresh(finalChar)
  }

  hide() {
    const rows = process.stdout.rows || 24
    const save = '\x1b7'
    const restore = '\x1b8'

    this.state = 'idle'
    this.paused = false
    process.stdout.write(`${save}\x1b[${rows};1H\x1b[0m\x1b[2K\x1b[r${restore}`)
  }

  isActive() {
    return this.state === 'busy'
  }

  refresh(char?: string, color?: SpinnerColor, message?: string, status?: SpinnerStatus | string) {
    if (this.paused) return

    const activeColor = color || this.color
    const activeStatus = (status || (message && ['Listening', 'Thinking', 'Waiting', 'Running', 'Error'].includes(message) ? message : undefined) || (color ? (color === 'green' ? 'Listening' : (color === 'red' ? 'Error' : 'Thinking')) : this.status)) as SpinnerStatus
    const rawMsg = message !== undefined ? message : this.message
    const activeMsg = (rawMsg && ['Listening', 'Thinking', 'Waiting', 'Running', 'Error'].includes(rawMsg)) ? '' : rawMsg
    const eyeGlyph = char || HAL_EYE
    const cols = process.stdout.columns || 80
    const targetWidth = Math.max(0, cols - 1)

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

    const rightSide = `${eye} ${statusText}`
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

  private renderBottomBar(content: string) {
    const rows = process.stdout.rows || 24
    const save = '\x1b7'
    const restore = '\x1b8'

    process.stdout.write(`\x1b[?25l${save}\x1b[${rows};1H${content}${restore}\x1b[?25h`)
  }
}
