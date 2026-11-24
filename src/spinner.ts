import chalk from 'chalk'
import stripAnsi from 'strip-ansi'

export type SpinnerColor = 'green' | 'orange' | 'yellow' | 'red'

const HAL_EYE = '⦿'

export class Spinner {
  private state: 'idle' | 'busy' | 'done' = 'idle'
  private message = ''
  private context = ''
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
    this.message = 'Idle'
    this.context = ''
    this.color = 'green'
    this.refresh()
  }

  running(cmd: string, force = false) {
    if (this.state === 'done' && !force) return
    if (this.state === 'busy' && !force) return
    this.state = 'busy'
    const trimmed = cmd.trim()
    const displayCmd = trimmed.length > 20 ? `${trimmed.slice(0, 17)}...` : trimmed
    this.message = displayCmd ? `Running '${displayCmd}'` : 'Running'
    this.context = ''
    this.color = 'orange'
    this.refresh()
  }

  start(message?: string, force = false) {
    if (this.state === 'busy' && !force) return
    this.state = 'busy'
    this.message = message || 'Thinking'
    this.context = ''
    this.color = 'orange'
    this.refresh()
  }

  error(message = 'Error') {
    this.state = 'done'
    this.color = 'red'
    this.message = message
    this.context = ''
    this.refresh()
  }

  fix(message = 'Fix available') {
    this.state = 'done'
    this.color = 'orange'
    this.message = message
    this.context = ''
    this.refresh()
  }

  stop(finalChar?: string, color: SpinnerColor = 'green', message?: string) {
    if (this.state !== 'busy') return
    this.state = 'done'
    this.color = color === 'yellow' ? 'orange' : color
    this.message = message || (color === 'red' ? 'Error' : 'Idle')
    this.context = ''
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

  refresh(char?: string, color?: SpinnerColor, message?: string) {
    const activeColor = color || this.color
    const activeMsg = message || this.message || (activeColor === 'green' ? 'Idle' : (activeColor === 'red' ? 'Error' : 'Thinking'))
    const eyeGlyph = char || HAL_EYE
    const cols = process.stdout.columns || 80
    const maxMsgLen = Math.max(0, cols - stripAnsi(eyeGlyph).length - 2)
    const displayMsg = activeMsg.length > maxMsgLen
      ? (maxMsgLen > 3 ? `${activeMsg.slice(0, maxMsgLen - 3)}...` : activeMsg.slice(0, maxMsgLen))
      : activeMsg
    let eye = ''
    let msg = ''
    let content = ''

    if (this.paused) return

    if (activeColor === 'green') {
      eye = chalk.bold.greenBright(eyeGlyph)
      msg = chalk.green(displayMsg)
    } else if (activeColor === 'orange' || activeColor === 'yellow') {
      eye = chalk.bold.hex('#FFA500')(eyeGlyph)
      msg = chalk.hex('#FFA500')(displayMsg)
    } else {
      eye = chalk.bold.redBright(eyeGlyph)
      msg = chalk.red(displayMsg)
    }

    content = `${eye} ${msg}`
    this.renderBottomBar(content)
  }

  private renderBottomBar(content: string) {
    const rows = process.stdout.rows || 24
    const save = '\x1b7'
    const restore = '\x1b8'

    process.stdout.write(`${save}\x1b[${rows};1H\x1b[0m\x1b[2K${content}${restore}`)
  }
}
