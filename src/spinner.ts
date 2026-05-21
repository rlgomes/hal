import chalk from 'chalk'
import stripAnsi from 'strip-ansi'
import ora, { type Ora } from 'ora'

export class Spinner {
  private spinner: Ora
  private state: 'idle' | 'thinking' | 'done' = 'idle'
  private message = ''
  private context = ''
  private interval: NodeJS.Timeout | null = null

  constructor() {
    // We use ora only for the 'dots' frames, we don't let it start its own timer
    this.spinner = ora({
      spinner: 'dots',
      isEnabled: false, // Keep it disabled so it doesn't hook into the process
    })
  }

  idle(force = false) {
    if (this.state === 'done' && !force) return
    if (this.state === 'thinking' && !force) return
    this.stopTimer()
    this.state = 'idle'
    this.message = ''
    this.context = ''
    this.hide()
  }

  running(cmd: string, force = false) {
    if (this.state === 'done' && !force) return
    if (this.state === 'thinking' && !force) return
    this.stopTimer()
    this.state = 'idle'
    this.message = ''
    this.context = `▶ ${cmd}`
    this.hide()
  }

  start() {
    if (this.state === 'thinking') return
    this.state = 'thinking'
    this.stopTimer()
    
    // Manage our own animation loop to keep it perfectly controlled
    this.interval = setInterval(() => {
      this.refresh()
    }, 80)
    this.refresh()
  }

  stop(finalChar = '✓', color: 'green' | 'red' = 'green', message?: string) {
    if (this.state !== 'thinking') return
    this.stopTimer()
    this.state = 'done'
    this.message = message || ''
    this.context = ''
    this.refresh(finalChar, color, this.message)
  }

  hide() {
    this.stopTimer()
    this.state = 'idle'
    const save = '\x1b7'
    const restore = '\x1b8'
    const top = '\x1b[1;1H'
    const clear = '\x1b[2K'
    process.stdout.write(`${save}${top}${clear}${restore}`)
  }

  isActive() {
    return this.state === 'thinking'
  }

  private stopTimer() {
    if (this.interval) {
      clearInterval(this.interval)
      this.interval = null
    }
  }

  /** Redraw the status bar immediately after terminal output */
  refresh(char?: string, color: 'blue' | 'green' | 'red' = 'blue', message?: string) {
    if (this.state === 'idle') {
      return
    }
    // ora.frame() cycles the animation and returns the string
    const frame = char || (this.state === 'thinking' ? this.spinner.frame() : (this.state === 'done' ? '✓' : '■'))
    const finalColor = color || (this.state === 'thinking' ? 'blue' : 'green')
    const finalMessage = message || (this.state === 'thinking' ? 'thinking...' : (this.state === 'done' ? this.message : 'Idle'))
    
    this.renderTopBar(frame, finalColor, finalMessage)
  }

  private renderTopBar(char: string, color: 'blue' | 'green' | 'red' = 'blue', message?: string) {
    const cols = process.stdout.columns || 80
    const save = '\x1b7'
    const top = '\x1b[1;1H'
    const clear = '\x1b[2K'
    const restore = '\x1b8'

    const leftContent = this.buildStatusContent(char, color, message)
    const leftVisible = stripAnsi(leftContent).length
    const rightVisible = this.context ? stripAnsi(this.context).length : 0

    let bar = ''
    if (rightVisible > 0) {
      const fill = Math.max(0, cols - leftVisible - rightVisible - 10)
      bar = `${chalk.dim('·-─')} ${leftContent} ${chalk.dim('─').repeat(fill)} ${chalk.dim(this.context)} ${chalk.dim('─-·')}`
    } else {
      const fill = Math.max(0, cols - leftVisible - 8)
      bar = `${chalk.dim('·-─')} ${leftContent} ${chalk.dim('─').repeat(fill)}${chalk.dim('─-·')}`
    }
    
    // Scoped write: Save -> Move to top -> Clear -> Write -> Restore
    // Using \r to be extra safe about the start of line 1
    process.stdout.write(`${save}${top}\r${clear}${bar}${restore}`)
  }

  private buildStatusContent(char: string, color: 'blue' | 'green' | 'red' = 'blue', message?: string): string {
    if (message) {
      const coloredMsg = color === 'green' ? chalk.green(message) : (color === 'red' ? chalk.red(message) : message)
      return `${char} ${coloredMsg}`
    }
    return `${char}`
  }
}
