import stripAnsi from 'strip-ansi'
import * as pty from 'node-pty'
import headless from '@xterm/headless'
import { Writable } from 'stream'

import type { Terminal as TerminalType } from '@xterm/headless'
import chalk from 'chalk'
import { askLLM, LLMOptions } from './llm.js'
import { HistoryManager } from './history.js'
import { SkillManager } from './skills.js'

const { Terminal } = headless

type ShellMode = 'SHELL' | 'CONFIRM_COMMAND'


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
  private skillManager: SkillManager
  private mode: ShellMode = 'SHELL'
  private pendingCommand: string | null = null
  private abortController: AbortController | null = null

  constructor(options: ShellOptions = {}) {
    this.llmOptions = options
    this.historyManager = new HistoryManager(options.historyLength)
    this.skillManager = new SkillManager()
    this.skillManager.loadSkills()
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
    if (this.mode === 'CONFIRM_COMMAND') {
      await this.handleConfirmationInput(chunk)
      return
    }

    // Default SHELL mode logic
    // Iterate over characters to handle pasting/chunks
    for (const char of chunk) {
      // Handle Ctrl+C (End of Text)
      if (char === '\u0003') {
        if (this.abortController) {
          this.abortController.abort()
          this.abortController = null
          process.stdout.write(chalk.red('^C Cancelled.\n'))
          return
        }
        // If not thinking, let Ctrl+C pass through to PTY (below)
      }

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

  private async handleConfirmationInput(chunk: string) {
    const char = chunk[0].toLowerCase() // Simple check for first char

    if (char === 'y' || char === '\r' || char === '\n') {
      if (this.pendingCommand) {
        process.stdout.write(chalk.green('Executing...\n'))
        // Execute command
        this.ptyProcess.write(this.pendingCommand + '\n')
        // We also want to track this in history as if the user typed it?
        // The pty echo will handle the display, but for our historyManager:
        this.historyManager.addEntry(this.pendingCommand)
        // Reset
        this.inputBuffer = ''
      }
    } else {
      process.stdout.write(chalk.yellow('Cancelled.\n'))
      // We need to restore the shell prompt.
      // Sending an empty enter might do it, or just relying on the user to press enter.
      // Let's send a newline to the PTY to get a fresh prompt.
      this.ptyProcess.write('\n')
      this.inputBuffer = ''
    }

    this.mode = 'SHELL'
    this.pendingCommand = null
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
      const historyContext = this.historyManager.getHistoryContext()
      const startTime = Date.now()
      this.abortController = new AbortController()

      let proposedCommand: string | null = null
      try {
        proposedCommand = await this.executeAIQuery(query, historyContext, process.stdout, this.abortController.signal)
      } catch (err: any) {
        if (err.name === 'AbortError' || this.abortController?.signal.aborted) {
          // Already handled in handleInput or just return
          // Reset PTY
          this.suppressOutput = false
          this.ptyProcess.write('\r')
          this.inputBuffer = ''
          this.abortController = null
          return
        }
        console.error(chalk.red('Error during AI query:'), err)
      } finally {
        this.abortController = null
      }

      const duration = (Date.now() - startTime) / 1000

      if (proposedCommand) {
        // If a command is proposed, ask for confirmation
        process.stdout.write(chalk.blue(`\nresponse in ${duration.toFixed(2)}s\n`))
        process.stdout.write(chalk.bold.yellow(`\n> Should I execute: `) + chalk.cyan(proposedCommand) + chalk.bold.yellow(` ? (Y/n) `))
        this.mode = 'CONFIRM_COMMAND'
        this.pendingCommand = proposedCommand
        this.suppressOutput = false
        return
      } else {
        process.stdout.write(chalk.blue(`\nresponse in ${duration.toFixed(2)}s\n`))
      }

    } else {
      console.log(chalk.yellow('Usage: jarvis <question>'))
    }

    // 4. Reset PTY to a fresh prompt (only if NOT entering confirmation mode)
    this.suppressOutput = false
    this.ptyProcess.write('\r') // Trigger prompt redisplay

    this.inputBuffer = ''
  }

  public dispose() {
    this.ptyProcess.kill()
  }

  public async executeAIQuery(query: string, history: string, output: Writable, signal?: AbortSignal): Promise<string | null> {
    const skills = this.skillManager.getRelevantSkills(query)
    const skillsMap = skills.length > 0
      ? skills.map((s: { name: string; instructions: string }) => `## ${s.name}\n${s.instructions}`).join('\n\n')
      : ''

    const systemPrompt = `
# Role
You are a precision command line assistant. Your goal is to answer questions
using the provided <terminal_history> FIRST. Only if the answer is not contained
in the terminal history should you suggest a command to execute.

# Context
<terminal_history>
${history}
</terminal_history>

# Skills
${skillsMap}

# Response Logic
 1. Try to find the answer by using ONLY the <terminal_history>.
    * If found: Provide a succinct, exact answer (e.g., "42" or "filename.txt").
    * DO NOT suggest a command an EXECUTE:.
    * DO NOT look at the step 2.

 2. If (and only if) the history does not contain the answer, and the user is asking "how to", "can you", or "how do I":
    * Provide the exact command line required.
    * Prefix this response with 'EXECUTE: ', when returning a command.
    * If a Skill provides a command to satisfy the request, you MUST also use the 'EXECUTE: ' prefix for that command.

# Response Constraints
  * Zero conversational prose. No "Based on the history..." or "You can try...".
  * If asked "how many," provide only the exact number.
  * If asked "what name," provide only the name.
  * Response in as succint a manner as possible.
`
    try {
      const stream = await askLLM(query, {
        ...this.llmOptions,
        systemPrompt,
        signal
      })

      let bufferedContent = ''
      let isExecution = false
      let isStreaming = false

      for await (const chunk of stream) {
        const content = Array.isArray(chunk.content)
          ? chunk.content.map(c => typeof c === 'string' ? c : '').join('')
          : chunk.content

        if (isStreaming) {
          output.write(content as string)
          continue
        }

        bufferedContent += content

        if (isExecution) {
          continue
        }

        const trimmed = bufferedContent.trimStart()
        const matchPrefix = 'EXECUTE:'

        // 1. Full match detected
        if (trimmed.startsWith(matchPrefix)) {
          isExecution = true
          isStreaming = false
          continue
        }

        // 2. Partial match (could still be EXECUTE:)
        // Check if trimmed is a prefix of matchPrefix (e.g. "EXE")
        // Or if trimmed is empty (just whitespace so far)
        if (matchPrefix.startsWith(trimmed)) {
          // Wait for more data
          continue
        }

        // 3. Mismatch detected
        isStreaming = true
        isExecution = false
        output.write(bufferedContent)
        bufferedContent = ''
      }

      if (isExecution) {
        const command = bufferedContent.replace(/^\s*EXECUTE:\s*/, '').trim()
        return command
      } else {
        // If we finished the stream and were still buffering (e.g. "EX"), flush it
        if (!isStreaming && bufferedContent.length > 0) {
          output.write(bufferedContent)
        }
        return null
      }

    } catch (error) {
      const err = error as Error
      if (err.name === 'AbortError' || signal?.aborted) {
        throw err
      }
      output.write(chalk.red(`\nError querying LLM: ${err.message}\n`))
      return null
    }
  }
}
