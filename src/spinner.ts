import chalk from 'chalk'
import stripAnsi from 'strip-ansi'

export class Spinner {
  private interval: NodeJS.Timeout | null = null
  private frame = 0
  private frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
  private active = false
  private state: 'idle' | 'thinking' | 'done' = 'idle'
  private message = ''
  private context = ''
  private redrawTimer: NodeJS.Timeout | null = null
  private rendered = false

  private ansiMoveToTop() {
    return '\x1b[1;1H'
  }

  private ansiClearLine() {
    return '\r\x1b[2K'
  }

  idle(force = false) {
    if (this.state === 'done' && !force) return
    if (this.state === 'thinking' && !force) return
    if (this.rendered && this.state === 'idle' && !this.context) return
    this.rendered = true
    this.stopTimer()
    this.active = false
    this.state = 'idle'
    this.message = ''
    this.context = ''
    this.render('■', 'green', 'Idle')
  }

  running(cmd: string, force = false) {
    if (this.state === 'done' && !force) return
    if (this.state === 'thinking' && !force) return
    this.rendered = true
    this.stopTimer()
    this.active = false
    this.state = 'idle'
    this.message = ''
    this.context = `▶ ${cmd}`
    this.render('■', 'green', 'Idle')
  }

  start() {
    if (this.active && this.state === 'thinking') return
    this.rendered = true
    this.stopTimer()
    this.active = true
    this.state = 'thinking'
    this.frame = 0
    this.render(this.frames[0])
    this.interval = setInterval(() => {
      if (this.state !== 'thinking') {
        this.stopTimer()
        return
      }
      this.frame = (this.frame + 1) % this.frames.length
      this.render(this.frames[this.frame])
    }, 80)
  }

  stop(finalChar = '✓', color: 'green' | 'red' = 'green', message?: string) {
    if (this.state !== 'thinking') return
    this.rendered = true
    this.active = false
    this.stopTimer()
    this.state = 'done'
    this.message = message || ''
    this.context = ''
    this.render(finalChar, color, this.message)
  }

  hide() {
    this.stopTimer()
    this.active = false
    this.state = 'idle'
    const save = '\x1b[s'
    const restore = '\x1b[u'
    const bottom = this.ansiMoveToTop()
    const clear = this.ansiClearLine()
    process.stdout.write(`${save}${bottom}${clear}${restore}`)
  }

  isActive() {
    return this.active
  }

  /** Redraw the status bar immediately after terminal output */
  refresh() {
    this.rendered = true
      if (this.state === 'idle') {
        this.render('■', 'green', 'Idle')
      } else if (this.state === 'thinking') {
      this.render(this.frames[this.frame])
    } else if (this.state === 'done') {
      this.render('✓', 'green', this.message)
    }
  }

  private stopTimer() {
    if (this.interval) {
      clearInterval(this.interval)
      this.interval = null
    }
    if (this.redrawTimer) {
      clearTimeout(this.redrawTimer)
      this.redrawTimer = null
    }
  }

  private render(char: string, color: 'blue' | 'green' | 'red' = 'blue', message?: string) {
    const cols = process.stdout.columns || 80
    const save = '\x1b[s'
    const bottom = this.ansiMoveToTop()
    const clear = this.ansiClearLine()
    const restore = '\x1b[u'

    const leftContent = this.buildStatusContent(char, color, message)
    const leftVisible = stripAnsi(leftContent).length
    const rightVisible = this.context ? stripAnsi(this.context).length : 0

    if (rightVisible > 0) {
      const fill = Math.max(0, cols - leftVisible - rightVisible - 10)
      const bar = `${chalk.dim('·-─')} ${leftContent} ${chalk.dim('─').repeat(fill)} ${chalk.dim(this.context)} ${chalk.dim('─-·')}`
      process.stdout.write(`${save}${bottom}${clear}${bar}${restore}`)
    } else {
      const fill = Math.max(0, cols - leftVisible - 8)
      const bar = `${chalk.dim('·-─')} ${leftContent} ${chalk.dim('─').repeat(fill)}${chalk.dim('─-·')}`
      process.stdout.write(`${save}${bottom}${clear}${bar}${restore}`)
    }
  }

  private buildStatusContent(char: string, color: 'blue' | 'green' | 'red' = 'blue', message?: string): string {
    if (message) {
      return color === 'green'
        ? chalk.green(`${char} ${message}`)
        : color === 'red'
          ? `  ${chalk.red(`${char} ${message}`)}`
          : `${char} ${message}`
    }
    switch (color) {
      case 'green':
        return chalk.green(`${char}`)
      case 'red':
        return chalk.red(`${char} Error`)
      default:
        return chalk.blue(`${char} thinking...`)
    }
  }
}
