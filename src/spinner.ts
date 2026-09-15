import chalk from 'chalk'
import stripAnsi from 'strip-ansi'

export class Spinner {
  private state: 'idle' | 'busy' | 'done' = 'idle'
  private message = ''
  private context = ''
  private color: 'green' | 'yellow' | 'red' = 'green'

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
    this.color = 'yellow'
    this.refresh()
  }

  start() {
    if (this.state === 'busy') return
    this.state = 'busy'
    this.message = 'Thinking'
    this.context = ''
    this.color = 'yellow'
    this.refresh()
  }

  stop(_finalChar?: string, color: 'green' | 'red' | 'yellow' = 'green', message?: string) {
    if (this.state !== 'busy') return
    this.state = 'done'
    this.color = color
    this.message = message || (color === 'red' ? 'Error' : 'Idle')
    this.context = ''
    this.refresh()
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

  refresh(_char?: string, color?: 'green' | 'red' | 'yellow', message?: string) {
    const activeColor = color || this.color
    const activeMsg = message || this.message || (activeColor === 'green' ? 'Idle' : (activeColor === 'red' ? 'Error' : 'Thinking'))

    let dot = ''
    let msg = ''

    if (activeColor === 'green') {
      dot = chalk.green('●')
      msg = chalk.dim(activeMsg)
    } else if (activeColor === 'yellow') {
      dot = chalk.yellow('●')
      msg = chalk.yellow(activeMsg)
    } else {
      dot = chalk.red('●')
      msg = chalk.red(activeMsg)
    }

    const content = `${msg} ${dot}`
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
