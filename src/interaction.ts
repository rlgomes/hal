import * as readline from 'readline'

export interface InteractionHandler {
  ask(promptText: string): Promise<string | null>
  askSecret?(promptText: string): Promise<string | null>
  confirm(promptText: string, defaultYes?: boolean): Promise<boolean>
  write(text: string): void
  writeLine(text: string): void
  startProgress?(message?: string): void
  stopProgress?(): void
  close?(): void
}

export interface ConsoleInteractionHandlerOptions {
  input?: NodeJS.ReadableStream
  output?: NodeJS.WritableStream
}

export class ConsoleInteractionHandler implements InteractionHandler {
  private rl: readline.Interface | null = null
  private input: NodeJS.ReadableStream
  private output: NodeJS.WritableStream

  constructor(options: ConsoleInteractionHandlerOptions = {}) {
    this.input = options.input || process.stdin
    this.output = options.output || process.stdout
  }

  private getReadline(): readline.Interface {
    if (!this.rl) {
      this.rl = readline.createInterface({
        input: this.input,
        output: this.output,
        terminal: Boolean((this.input as { isTTY?: boolean }).isTTY)
      })
    }
    return this.rl
  }

  async ask(promptText: string): Promise<string | null> {
    const rl = this.getReadline()
    return new Promise<string | null>((resolve) => {
      let resolved = false
      const onLine = (answer: string) => {
        if (!resolved) {
          resolved = true
          resolve(answer)
        }
      }
      const onClose = () => {
        if (!resolved) {
          resolved = true
          resolve(null)
        }
      }
      rl.question(promptText, onLine)
      rl.once('close', onClose)
    })
  }

  async askSecret(promptText: string): Promise<string | null> {
    const stdin = this.input as NodeJS.ReadStream
    if (!stdin.isTTY || typeof stdin.setRawMode !== 'function') {
      return this.ask(promptText)
    }

    this.output.write(promptText)
    return new Promise<string | null>((resolve) => {
      const wasRaw = stdin.isRaw
      let value = ''
      let settled = false
      const finish = (result: string | null) => {
        if (settled) return
        settled = true
        stdin.removeListener('data', onData)
        stdin.setRawMode(Boolean(wasRaw))
        stdin.pause()
        this.output.write('\n')
        resolve(result)
      }
      const onData = (chunk: Buffer) => {
        const str = chunk.toString('utf8')
        for (const ch of str) {
          if (ch === '\u0003' || ch === '\u001b') {
            finish(null)
            return
          }
          if (ch === '\r' || ch === '\n') {
            finish(value)
            return
          }
          if (ch === '\u007f' || ch === '\b') {
            if (value.length > 0) {
              value = value.slice(0, -1)
              this.output.write('\b \b')
            }
            continue
          }
          if (ch >= ' ') {
            value += ch
            this.output.write('*')
          }
        }
      }
      stdin.setRawMode(true)
      stdin.resume()
      stdin.on('data', onData)
    })
  }

  async confirm(promptText: string, defaultYes = true): Promise<boolean> {
    const hint = defaultYes ? '(Y/n)' : '(y/N)'
    const answer = await this.ask(`${promptText} ${hint} `)
    if (answer === null) return false
    const trimmed = answer.trim().toLowerCase()
    if (!trimmed) return defaultYes
    return trimmed === 'y' || trimmed === 'yes'
  }

  write(text: string): void {
    this.output.write(text)
  }

  writeLine(text: string): void {
    this.write(text + '\n')
  }

  startProgress?(): void {
    // No-op for console
  }

  stopProgress?(): void {
    // No-op for console
  }

  close(): void {
    if (this.rl) {
      this.rl.close()
      this.rl = null
    }
  }
}

export class NoopInteractionHandler implements InteractionHandler {
  async ask(): Promise<string | null> {
    return null
  }

  async askSecret(): Promise<string | null> {
    return null
  }

  async confirm(): Promise<boolean> {
    return false
  }

  write(): void {}

  writeLine(): void {}

  startProgress?(): void {}

  stopProgress?(): void {}

  close(): void {}
}
