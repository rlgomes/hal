import stripAnsi from 'strip-ansi'
import * as pty from 'node-pty'
import headless from '@xterm/headless'

import type { Terminal as TerminalType } from '@xterm/headless'
import chalk from 'chalk'
import { LLMOptions } from './llm'

const { Terminal } = headless

export interface ShellOptions extends LLMOptions {
  shortcut?: string
}

function parseShortcutToSequence(shortcut?: string): string | null {
  if (!shortcut) return null

  const lower = shortcut.toLowerCase()
  if (lower.startsWith('ctrl+')) {
    const char = lower.slice(5)
    if (char.length === 1 && char >= 'a' && char <= 'z') {
      // ctrl+a maps to \x01, ctrl+z maps to \x1a
      const code = char.charCodeAt(0) - 'a'.charCodeAt(0) + 1
      return String.fromCharCode(code)
    }
  } else if (lower.startsWith('alt+')) {
    const char = lower.slice(4)
    if (char.length === 1) {
      // alt+a maps to \x1ba
      return '\x1b' + char
    }
  }
  return null
}

export class ShellSession {
  private ptyProcess: pty.IPty
  private terminal: TerminalType
  private inputBuffer: string = '' // Tracks current user input line
  private suppressOutput: boolean = false
  private llmOptions: LLMOptions
  private shortcutSequence: string | null = null
  private rawShortcut: string | undefined

  constructor(options: ShellOptions = {}) {
    this.llmOptions = options
    this.rawShortcut = options.shortcut
    this.shortcutSequence = parseShortcutToSequence(options.shortcut)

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
    let shortcutMsg = 'type "jarvis <query>"'
    if (this.rawShortcut && this.shortcutSequence) {
      shortcutMsg = `press ${this.rawShortcut} or ` + shortcutMsg
    }
    console.log(chalk.green(`Starting Jarvis Shell... (${shortcutMsg.charAt(0).toUpperCase() + shortcutMsg.slice(1)} to ask AI)`))

    // Pipe PTY output to stdout and headless terminal
    this.ptyProcess.onData((data) => {
      if (this.suppressOutput) return

      process.stdout.write(data)
      this.terminal.write(data)
    })

    this.ptyProcess.onExit(() => {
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
    if (this.shortcutSequence && chunk === this.shortcutSequence) {
      this.ptyProcess.write('jarvis ')
      return
    }

    // Normal Passthrough (write content chunk to PTY)
    this.ptyProcess.write(chunk)
  }
}
