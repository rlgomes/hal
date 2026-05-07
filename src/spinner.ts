import chalk from 'chalk'

export class Spinner {
  private interval: NodeJS.Timeout | null = null
  private frame = 0
  private frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
  private offset = 1
  private active = false

  start() {
    if (this.active) return
    this.active = true
    this.frame = 0
    this.render(this.frames[0])
    this.interval = setInterval(() => {
      this.frame = (this.frame + 1) % this.frames.length
      this.render(this.frames[this.frame])
    }, 80)
  }

  stop(finalChar = '✓', color: 'green' | 'red' = 'green', message?: string) {
    if (!this.active) return
    this.active = false
    if (this.interval) {
      clearInterval(this.interval)
      this.interval = null
    }
    this.render(finalChar, color, message)
  }

  bumpOffset() {
    this.offset++
  }

  resetOffset() {
    this.offset = 1
  }

  isActive() {
    return this.active
  }

  private render(char: string, color: 'blue' | 'green' | 'red' = 'blue', message?: string) {
    const save = '\x1b[s'
    const up = `\x1b[${this.offset}A`
    const clear = '\r\x1b[2K'
    const restore = '\x1b[u'
    let label = ''
    if (message) {
      label = color === 'green' ? chalk.green(`  [${char} ${message}]`) : chalk.red(`  [${char} ${message}]`)
    } else {
      label = color === 'green'
        ? chalk.green(`  [${char} Jarvis]`)
        : color === 'red'
          ? chalk.red(`  [${char} Error]`)
          : chalk.blue(`  [${char} Jarvis thinking...]`)
    }
    process.stdout.write(`${save}${up}${clear}${label}${restore}`)
  }
}
