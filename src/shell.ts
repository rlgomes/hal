import * as pty from 'node-pty'
import headless from '@xterm/headless'
import { existsSync, unlinkSync, readFileSync, statSync } from 'fs'
import * as net from 'net'
import * as os from 'os'
import * as path from 'path'
import * as yaml from 'yaml'
import stripAnsi from 'strip-ansi'

import type { Terminal as TerminalType } from '@xterm/headless'
import chalk from 'chalk'
import { LLMOptions, LLM } from './llm'
import { Temporal } from './agents/temporal/temporal'
import { Brainstem } from './agents/brainstem/brainstem'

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
  private outputBuffer: string = ''
  private commandStartTime = new Date()
  private pendingInput: string = ''
  private pendingStartTime = new Date()
  private suppressOutput: boolean = false
  private llmOptions: LLMOptions
  private shortcutSequence: string | null = null
  private rawShortcut: string | undefined
  private ipcServer: net.Server | null = null
  private socketPath: string | null = null
  private backgroundTaskTimer?: NodeJS.Timeout
  private scheduledTasks: { command: string; intervalMs: number; lastRun: number }[] = []
  private lastMdMtime: number = 0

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

    this.setupIpcServer()

    // Spawn PTY
    this.ptyProcess = pty.spawn(shell, [], {
      name: 'xterm-256color',
      cols: process.stdout.columns || 80,
      rows: process.stdout.rows || 24,
      cwd: process.cwd(),
      env: {
        ...process.env,
        JARVIS_SHELL: '1',
        JARVIS_SHELL_SOCKET: this.socketPath || ''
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

  private setupIpcServer() {
    this.socketPath = path.join(os.tmpdir(), `jarvis-shell-${process.pid}.sock`)

    this.ipcServer = net.createServer((client) => {
      client.on('data', (data) => {
        // Write the command directly to the root terminal shell
        this.ptyProcess.write(data.toString() + '\r')
      })
    })

    this.ipcServer.listen(this.socketPath, () => { })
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

      this.outputBuffer += data
      process.stdout.write(data)
      this.terminal.write(data)
    })

    this.ptyProcess.onExit(() => {
      this.flushHistory()
      if (this.inputBuffer.replace(/[\x00-\x1F\x7F]/g, '').trim()) {
        this.pendingInput = this.inputBuffer
        this.pendingStartTime = this.commandStartTime
        this.flushHistory()
      }
      this.cleanup()
      this.terminal.dispose()
      setTimeout(() => process.exit(0), 10)
    })

    // Setup input handling
    process.stdin.setRawMode(true)
    process.stdin.resume()
    process.stdin.setEncoding('utf8')

    process.stdin.on('data', async (chunk: string) => {
      await this.handleInput(chunk)
    })

    // Start background task loop
    this.backgroundTaskTimer = setInterval(() => this.runBackgroundTasks(), 10000)
    setTimeout(() => this.runBackgroundTasks(), 5000)
  }

  private async runBackgroundTasks() {
    const jarvisDir = path.join(os.homedir(), '.jarvis')
    const mdPath = path.join(jarvisDir, 'brainstem.md')

    if (!existsSync(mdPath)) return

    const stats = statSync(mdPath)
    if (stats.mtimeMs > this.lastMdMtime) {
      this.lastMdMtime = stats.mtimeMs

      const brainstemOptions = new LLM({ agentName: 'brainstem' })
      const brainstem = new Brainstem(brainstemOptions)
      const mdContent = readFileSync(mdPath, 'utf8')
      const input = mdContent

      await brainstem.preload()
      const stream = await brainstem.process(input, { skills: {}, brainstem })
      const { parseLLMStream } = await import('./parser')
      const parsedStream = parseLLMStream(stream, { showThinking: false })

      let newTasks: { command: string, intervalMs: number }[] = []

      for await (const response of parsedStream) {
        if (response.type === 'tool_call') {
          const tc = response
          if (tc.name && tc.args) {
            try {
              const parsed = JSON.parse(tc.args)
              if (tc.name === 'register_background_tasks') {
                console.log(`parsed: ${JSON.stringify(parsed)}`)
              } else if (tc.name === 'execute_background_commands') {
                if (parsed.commands && Array.isArray(parsed.commands)) {
                  for (const cmdObj of parsed.commands) {
                    newTasks.push(cmdObj)
                    const cmd = cmdObj.command
                    if (cmd) brainstem.executeBackground(cmd)
                  }
                }
              }
            } catch (e) {
              console.error(`Error parsing tool call ${JSON.stringify(tc)}`, e)
            }
          }
        } else if (response.type === 'content' && response.value.trim()) {
          console.log(`[Jarvis Background] ${response.value}`)
        }
      }
      console.log(`newTasks ${JSON.stringify(newTasks)}`)

      const updatedSchedule: any = []
      for (const t of newTasks) {
        const existing = this.scheduledTasks.find(s => s.command === t.command)
        updatedSchedule.push({
          command: t.command,
          intervalMs: t.intervalMs || 300000,
          lastRun: existing ? existing.lastRun : 0
        })
      }
      this.scheduledTasks = updatedSchedule
    }

    const now = Date.now()
    const brainstemOptions = new LLM({ agentName: 'brainstem' })
    const brainstem = new Brainstem(brainstemOptions)

    console.log(`scheduledTasks ${JSON.stringify(this.scheduledTasks)}`)
    for (const task of this.scheduledTasks) {
      console.log(`task ${task}`)
      if (now - task.lastRun >= task.intervalMs) {
        task.lastRun = now
        brainstem.executeBackground(task.command)
      }
    }
  }

  private flushHistory() {
    const inputCleaned = this.pendingInput.replace(/[\x00-\x1F\x7F]/g, '').trim()
    if (!inputCleaned) return

    const output = stripAnsi(this.outputBuffer)
      .split(/[\r\n]/)
      .filter(line => line.replace(/[\s]+/g, '').trim() !== '')
      .join('\n')

    const entry = {
      timestamp: this.pendingStartTime.toISOString(),
      input: inputCleaned,
      output,
    }

    Temporal.logCommandHistory(entry)
  }

  private async handleInput(chunk: string) {
    if (this.shortcutSequence && chunk === this.shortcutSequence) {
      this.ptyProcess.write('jarvis ')
      return
    }

    if (chunk === '\r') {
      this.flushHistory()
      this.pendingInput = this.inputBuffer
      this.pendingStartTime = this.commandStartTime

      this.inputBuffer = ''
      this.outputBuffer = ''
      this.commandStartTime = new Date()
    } else {
      if (chunk === '\x7f' || chunk === '\b') {
        this.inputBuffer = this.inputBuffer.slice(0, -1)
      } else if (chunk !== '\x1b[A' && chunk !== '\x1b[B' && chunk !== '\x1b[C' && chunk !== '\x1b[D') {
        this.inputBuffer += chunk
      }
    }

    // Normal Passthrough (write content chunk to PTY)
    this.ptyProcess.write(chunk)
  }

  private cleanup() {
    if (this.ipcServer) {
      this.ipcServer.close()
    }
    if (this.socketPath && existsSync(this.socketPath)) {
      unlinkSync(this.socketPath)
    }
    if (this.backgroundTaskTimer) {
      clearInterval(this.backgroundTaskTimer)
    }
  }
}
