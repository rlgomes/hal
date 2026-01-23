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
        lastEntry.output += data
      }
    })

    this.ptyProcess.onExit(() => {
      process.exit(0)
    })

    // Setup input handling
    process.stdin.setRawMode(true)
    process.stdin.resume()
    process.stdin.setEncoding('utf8')

    process.stdin.on('data', async (key: string) => {
      // Track input locally
      this.trackInput(key)

      // Handle Enter key
      if (key === '\r' || key === '\n') {
        if (this.isJarvisCommand(this.inputBuffer)) {
          await this.handleJarvisCommand()
          return
        }
        // Normal Enter: reset buffer for next command
        this.inputBuffer = ''
      }

      // Normal Passthrough
      this.ptyProcess.write(key)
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
      console.log(chalk.blue('Thinking...'))
      const historyContext = this.getHistoryContext()
      await this.executeAIQuery(query, historyContext, process.stdout)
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
    <role>
    You are a command line assistant known by the name jarvis that has access to
    the recent terminal history of commands and their output and you SHOULD
    respond to the users questions by using the context information provided
    (recent terminal history).
    </role>

    <command_line_history>${history}</command_line_history>

    <response_format>
     * If the user asks how many you respond with just the number.
     * If they ask what is the name of something you give them simply the name of the object.
     * Do not explain your answer and try to keep it as short as possible.
    </response_format>
    `

    const stream = await askLLM(query, {
      ...this.llmOptions,
      systemPrompt
    })

    for await (const chunk of stream) {
      const content = Array.isArray(chunk.content)
        ? chunk.content.map(c => typeof c === 'string' ? c : '').join('')
        : chunk.content
      output.write(content as string)
    }
    output.write('\n')
  }

  private getHistoryContext(): string {
    // Format the last N items from history
    const recentHistory = this.history.slice(-20)

    return recentHistory.map(entry => {
      const truncatedOutput = entry.output.length > 2000
        ? entry.output.substring(0, 2000) + '... (output truncated)'
        : entry.output
      return `<entry><command>${entry.command}</command><output>${truncatedOutput}</output></entry>`
    }).join('\n')
  }
}
