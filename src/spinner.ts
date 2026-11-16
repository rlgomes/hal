import chalk from 'chalk'
import stripAnsi from 'strip-ansi'

export type SpinnerColor = 'green' | 'orange' | 'yellow' | 'red'

const HAL_EYE = '⦿'

export class Spinner {
  private state: 'idle' | 'busy' | 'done' = 'idle'
  private message = ''
  private context = ''
  private color: SpinnerColor = 'green'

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
    this.state = 'idle'
    const save = '\x1b7'
    const restore = '\x1b8'
    const top = '\x1b[1;1H'
    const clear = '\x1b[2K'
    process.stdout.write(`${save}${top}\r${clear}${restore}`)
  }

  isActive() {
    return this.state === 'busy'
  }

  refresh(char?: string, color?: SpinnerColor, message?: string) {
    const activeColor = color || this.color
    const activeMsg = message || this.message || (activeColor === 'green' ? 'Idle' : (activeColor === 'red' ? 'Error' : 'Thinking'))
    const eyeGlyph = char || HAL_EYE

    let eye = ''
    let msg = ''

    if (activeColor === 'green') {
      eye = chalk.bold.greenBright(eyeGlyph)
      msg = chalk.green(activeMsg)
    } else if (activeColor === 'orange' || activeColor === 'yellow') {
      eye = chalk.bold.hex('#FFA500')(eyeGlyph)
      msg = chalk.hex('#FFA500')(activeMsg)
    } else {
      eye = chalk.bold.redBright(eyeGlyph)
      msg = chalk.red(activeMsg)
    }

    const content = `${msg} ${eye}`
    this.renderTopBar(content)
  }

  private renderTopBar(content: string) {
    const cols = process.stdout.columns || 80
    const save = '\x1b7'
    const top = '\x1b[1;1H'
    const clear = '\x1b[2K'
    const restore = '\x1b8'

    const visibleLen = stripAnsi(content).length
    const padLen = Math.max(0, cols - visibleLen - 1)
    const bar = ' '.repeat(padLen) + content

    process.stdout.write(`${save}${top}\r${clear}${bar}${restore}`)
  }
}
