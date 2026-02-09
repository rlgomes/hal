import stripAnsi from 'strip-ansi'
import * as pty from 'node-pty'
import headless from '@xterm/headless'
import { Writable } from 'stream'

import type { Terminal as TerminalType } from '@xterm/headless'
import chalk from 'chalk'
import { askLLM, LLMOptions } from './llm.js'
import { HistoryManager } from './history.js'

const { Terminal } = headless

export interface ShellOptions extends LLMOptions {
  historyLength?: number
}

export class ShellSession {
  private ptyProcess: pty.IPty
  private terminal: TerminalType
  private inputBuffer: string = '' // Tracks current user input line
  private suppressOutput: boolean = false
  private llmOptions: LLMOptions
  private historyManager: HistoryManager

  constructor(options: ShellOptions = {}) {
    this.llmOptions = options
    this.historyManager = new HistoryManager(options.historyLength)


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
      env: {
        ...process.env,
        JARVIS_SHELL: '1'
      }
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
      const stripped = stripAnsi(data)
      this.historyManager.updateLastEntryOutput(stripped)
    })

    this.ptyProcess.onExit(() => {
      if (this.historyManager.getEntries().length > 0) {
        this.historyManager.saveHistory()
      }
      process.exit(0)
    })

    // Setup input handling
    process.stdin.setRawMode(true)
    process.stdin.resume()
    process.stdin.setEncoding('utf8')

    process.stdin.on('data', async (chunk: string) => {
      await this.handleInput(chunk)
    })
  }

  private async handleInput(chunk: string) {
    // Iterate over characters to handle pasting/chunks
    for (const char of chunk) {
      // Track input locally for history
      this.trackInput(char)

      // Handle Enter key
      if (char === '\r' || char === '\n') {
        if (this.historyManager.getEntries().length > 0) {
          this.historyManager.saveHistory()
        }

        // Standard Command: Snapshot input for history
        this.historyManager.addEntry(this.inputBuffer)

        // Normal Enter: reset buffer for next command
        this.inputBuffer = ''
      }
    }

    // Normal Passthrough (write content chunk to PTY)
    this.ptyProcess.write(chunk)
  }

  private trackInput(key: string) {
    if (key === '\u007f' || key === '\b') {
      // Handle backspace
      if (this.inputBuffer.length > 0) {
        this.inputBuffer = this.inputBuffer.slice(0, -1)
      }
    } else if (key.length === 1 && key.charCodeAt(0) >= 32) {
      // Printable characters
      this.inputBuffer += key
    }
  }


}
