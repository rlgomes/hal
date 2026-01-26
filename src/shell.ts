import stripAnsi from 'strip-ansi'
import * as pty from 'node-pty'
import headless from '@xterm/headless'
import { Writable } from 'stream'

import type { Terminal as TerminalType } from '@xterm/headless'
import chalk from 'chalk'
import { askLLM, LLMOptions } from './llm.js'

const { Terminal } = headless

export interface HistoryEntry {
  command: string
  output: string
  timestamp: number
}

export class ShellSession {
  private ptyProcess: pty.IPty
  private terminal: TerminalType
  private inputBuffer: string = '' // Tracks current user input line
  private suppressOutput: boolean = false
  private llmOptions: LLMOptions
  private history: HistoryEntry[] = []
  private readonly MAX_HISTORY = 256

  constructor(options: LLMOptions = {}) {
    this.llmOptions = options
    const shell = process.env.SHELL || 'bash'

    // Initialize headless terminal for state tracking
    this.terminal = new Terminal({
      cols: process.stdout.columns || 80,
      rows: process.stdout.rows || 24,
      allowProposedApi: true
    })

    // Spawn PTY
    this.ptyProcess = pty.spawn(shell, [], {
      name: 'xterm-256color',
      cols: process.stdout.columns || 80,
      rows: process.stdout.rows || 24,
      cwd: process.cwd(),
      env: process.env
    })

    // Setup resize handling
    process.stdout.on('resize', () => {
      const cols = process.stdout.columns
      const rows = process.stdout.rows
      this.ptyProcess.resize(cols, rows)
      this.terminal.resize(cols, rows)
    })
  }

  async start() {
    console.log(chalk.green('Starting Jarvis Shell... (Type "jarvis <query>" to ask AI)'))

    // Pipe PTY output to stdout and headless terminal
    this.ptyProcess.onData((data) => {
      if (this.suppressOutput) return

      process.stdout.write(data)
      this.terminal.write(data)

      // Capture output for history
      if (this.history.length > 0) {
        const lastEntry = this.history[this.history.length - 1]
        // We append to the last entry's output.
        const stripped = stripAnsi(data)
        lastEntry.output += stripped
      }
    })

    this.ptyProcess.onExit(() => {
      process.exit(0)
    })

    // Setup input handling
    process.stdin.setRawMode(true)
    process.stdin.resume()
    process.stdin.setEncoding('utf8')

    process.stdin.on('data', async (chunk: string) => {
      // Iterate over characters to handle pasting/chunks
      for (const char of chunk) {
        // Track input locally
        this.trackInput(char)

        // Handle Enter key
        if (char === '\r' || char === '\n') {
          if (this.isJarvisCommand(this.inputBuffer)) {
            await this.handleJarvisCommand()
            // Don't process remaining chars in chunk if any (rare for interactive)
            // But we should return/break?
            // If we break, we might drop subsequent commands if user pasted multiple lines.
            // For now, let's assume one command per paste or just return to avoid async issues
            return
          }

          // Standard Command: Snapshot input for history
          const entry: HistoryEntry = {
            command: this.inputBuffer,
            output: '',
            timestamp: Date.now()
          }
          this.history.push(entry)

          // Enforce history limit
          if (this.history.length > this.MAX_HISTORY) {
            this.history.shift()
          }

          // Normal Enter: reset buffer for next command
          this.inputBuffer = ''
        }
      }

      // Normal Passthrough (write content chunk to PTY)
      this.ptyProcess.write(chunk)
    })
  }

  private trackInput(key: string) {
    if (key === '\u007f' || key === '\b') {
      // Handle backspace
      if (this.inputBuffer.length > 0) {
        this.inputBuffer = this.inputBuffer.slice(0, -1)
      }
    } else if (key === '\r' || key === '\n') {
      // Do nothing here, handled in the main loop
    } else if (key.length === 1 && key.charCodeAt(0) >= 32) {
      // Printable characters
      this.inputBuffer += key
    }
  }

  private isJarvisCommand(line: string): boolean {
    const trimmed = line.trim()
    return trimmed === 'jarvis' || trimmed.startsWith('jarvis ')
  }

  private async handleJarvisCommand() {
    const commandLine = this.inputBuffer.trim()
    const query = commandLine.replace(/^jarvis\s*/, '')

    // 1. Visually acknowledge the command (move to next line)
    process.stdout.write('\r\n')

    // 2. Clear the line in the PTY without showing the clear sequences
    this.suppressOutput = true
    this.ptyProcess.write('\u0015') // Ctrl+U to clear line

    // Give PTY a moment to process the clear
    await new Promise(resolve => setTimeout(resolve, 50))

    // 3. Execute the AI Command
    if (query) {
      process.stdout.write(chalk.blue('Thinking...\n'))
      const historyContext = this.getHistoryContext()
      const startTime = Date.now()
      await this.executeAIQuery(query, historyContext, process.stdout)
      const duration = (Date.now() - startTime) / 1000
      process.stdout.write(chalk.blue(`\nresponse in ${duration.toFixed(2)}s\n`))
    } else {
      console.log(chalk.yellow('Usage: jarvis <question>'))
    }

    // 4. Reset PTY to a fresh prompt
    this.suppressOutput = false
    this.ptyProcess.write('\r') // Trigger prompt redisplay

    this.inputBuffer = ''
  }

  public dispose() {
    this.ptyProcess.kill()
  }

  public async executeAIQuery(query: string, history: string, output: Writable): Promise<void> {
    const systemPrompt = `
# Role

You are an expert DevOps engineer and Linux systems administrator that MUST
respond to all questions the user makes by using the available terminal history.
The exact terminal history is below in order from oldest (first entries) to 
most recent (the last entries):

<terminal_history>
${history}
</terminal_history>

# Response

1. Respond using the information from the terminal history and your knowledge of
   unix command output format.
2. DO NOT respond with any conversational fillers.
3. If asked how "how many files/directories" simply respond with the number
   and not conversational filler.
4. If asked to enumerate something such as "which directories are in the output"
   then simply respond with the name of each directory on its own line.
`
    const stream = await askLLM(query, {
      ...this.llmOptions,
      systemPrompt
    })

    let firstChunk = true
    for await (const chunk of stream) {
      if (firstChunk) {
        firstChunk = false
      }
      const content = Array.isArray(chunk.content)
        ? chunk.content.map(c => typeof c === 'string' ? c : '').join('')
        : chunk.content
      output.write(content as string)
    }
  }

  private getHistoryContext(): string {
    return this.history.map(entry => {
      return `<entry><input>${entry.command}</input><output>${entry.output}</output></entry>`
    }).join('\n')
  }
}
