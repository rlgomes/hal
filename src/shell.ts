import * as pty from 'node-pty'
import headless from '@xterm/headless'
import type { Terminal as TerminalType } from '@xterm/headless'
const { Terminal } = headless
import { exec } from 'child_process'
import { promisify } from 'util'
import chalk from 'chalk'
import { createLLMStream, LLMOptions } from './llm.js'

const execAsync = promisify(exec)

export class ShellSession {
    private ptyProcess: pty.IPty
    private terminal: TerminalType
    private buffer: string = ''
    private inputBuffer: string = '' // Tracks current user input line
    private isMagicMode: boolean = false
    private magicBuffer: string = '' // Buffer for magic command input
    private llmOptions: LLMOptions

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
            env: process.env as any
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
        console.log(chalk.green('Starting Jarvis Shell... (Type "? <query>" to ask AI)'))

        // Pipe PTY output to stdout and headless terminal
        this.ptyProcess.onData((data) => {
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

        process.stdin.on('data', async (key: string) => {
            // Handle Magic Mode (Input Hijacking)
            if (this.isMagicMode) {
                await this.handleMagicInput(key)
                return
            }

            // Heuristic Check: Start of Magic Mode?
            if (key.startsWith('?')) {
                this.isMagicMode = true

                if (await this.shouldEnterMagicMode()) {
                    this.enterMagicMode()

                    // If the chunk contained more than just '?', feed it to magic handler
                    const remaining = key.slice(1)
                    if (remaining.length > 0) {
                        await this.handleMagicInput(remaining)
                    }
                    return // return without writing to pty or resuming yet (handleMagicInput handles logic)
                }
            }

            // Normal Passthrough
            this.ptyProcess.write(key)
        })
    }

    private async shouldEnterMagicMode(): Promise<boolean> {
        // 1. Must be 'safe' (only shell running)
        // 2. Ideally should be start of line, but that's hard to track perfectly.
        //    We'll rely on the process check being the main guard.
        return await this.isOnlyShellRunning()
    }

    private enterMagicMode() {
        this.isMagicMode = true
        this.magicBuffer = '?'
        process.stdout.write('?') // Local echo
    }

    private async handleMagicInput(key: string) {
        // Handle Backspace
        if (key === '\u007f' || key === '\b') {
            if (this.magicBuffer.length > 0) {
                this.magicBuffer = this.magicBuffer.slice(0, -1)
                // Erase char from screen
                process.stdout.write('\b \b')

                // If buffer empty, exit magic mode
                if (this.magicBuffer.length === 0) {
                    this.isMagicMode = false
                }
            }
            return
        }

        // Handle Enter
        if (key === '\r' || key === '\n') {
            process.stdout.write('\r\n') // Newline
            await this.executeMagicCommand()
            this.isMagicMode = false
            // We need to return the user to a clean prompt.
            // Since we hijacked, the shell didn't see anything.
            // It is still sitting at the prompt.
            // We don't need to do anything, the prompt is still there visually above our output.
            // But we might want to force a redraw of the prompt?
            // Sending Ctrl+L or nothing?
            // Actually, after we print our output, the cursor is at the bottom left.
            // The shell thinks the cursor is after the prompt.
            // We have desynced the display!

            // Fix:
            // 1. We printed a newline, so we moved down.
            // 2. We print AI output.
            // 3. We print another newline.
            // 4. Now we need to tell the shell to repaint.
            // We can send Ctrl+L to PTY? Or Ctrl+C to reset prompt?
            // Sending '\r' (empty enter) to PTY is usually safe, it just prints a new prompt.
            this.ptyProcess.write('\b\r')
            return
        }

        // Handle Normal Char
        if (key.length === 1 && key.charCodeAt(0) >= 32) {
            this.magicBuffer += key
            process.stdout.write(key)
        }
    }

    private async executeMagicCommand() {
        const query = this.magicBuffer.substring(1).trim() // Remove '?'
        if (!query) return

        console.log(chalk.blue('Thinking...'))

        try {
            // Get history from terminal
            // We want the last N lines of "content".
            // terminal.buffer.active
            const history = this.getHistoryContext()

            const fullPrompt = `
Context (Recent Terminal Output):
${history}

User Question: ${query}

Provide a helpful, concise answer/command.
`

            const stream = await createLLMStream(fullPrompt, this.llmOptions)

            // We need to stream the output to stdout directly
            for await (const chunk of stream) {
                const content = Array.isArray(chunk.content)
                    ? chunk.content.map(c => typeof c === 'string' ? c : '').join('')
                    : chunk.content
                process.stdout.write(content as string)
            }
            process.stdout.write('\n')

        } catch (err: unknown) {
            const error = err as Error
            console.error(chalk.red('Error generating response:'), error.message)
        }
    }

    private getHistoryContext(): string {
        const buffer = this.terminal.buffer.active
        const lines: string[] = []
        // Capture last 50 lines
        const start = Math.max(0, buffer.baseY + buffer.cursorY - 50)
        const end = buffer.baseY + buffer.cursorY

        for (let i = start; i <= end; i++) {
            const line = buffer.getLine(i)
            if (line) {
                lines.push(line.translateToString(true))
            }
        }
        return lines.join('\n')
    }

    private async isOnlyShellRunning(): Promise<boolean> {
        try {
            // Check children of the PTY
            const pid = this.ptyProcess.pid
            // ps --ppid <pid> -o comm=
            const { stdout } = await execAsync(`ps --ppid ${pid} -o comm=`)
            const children = stdout.trim().split('\n').filter(s => s)

            // If no children, it's just the shell (or ps failed).
            // Actually, ps --ppid shows children.
            // If the shell (zsh) is the direct child of pty, fine.
            // If zsh has children, then THOSE are the foreground tasks.
            // Wait, node-pty spawns the shell. So the shell IS the child of pty.
            // We want to check if the SHELL has children.
            // But we don't easily know the shell PID from node-pty (it gives pty pid or shell pid? It gives process.pid).

            // node-pty:
            // "The returned object ... has a property pid which is the process ID of the spawned process."
            // So `this.ptyProcess.pid` IS the shell (e.g. bash/zsh).

            // So we check children of `this.ptyProcess.pid`.
            const { stdout: childrenStdout } = await execAsync(`ps --ppid ${pid} -o comm=`)
            const childProcs = childrenStdout.trim().split('\n').filter(s => s && s !== 'ps')

            // If there are running children (like vim, nano, python), return false.
            if (childProcs.length > 0) {
                return false
            }
            return true
        } catch (e) {
            // ps failed? Assume safe? Or unsafe?
            // If ps fails, we might be on a system without ps or something weird.
            // Assume safe to allow usage, or unsafe to prevent breakage?
            // Let's assume unsafe to be conservative.
            return false
        }
    }
}
