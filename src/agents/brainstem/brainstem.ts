import { Agent, type IterableAIStream } from '../base'
import { LLM, type ChatContext } from '../../llm'
import { spawn } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import chalk from 'chalk'
import * as crypto from 'crypto'
import prettyMilliseconds from 'pretty-ms'
import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import Table from 'cli-table3'

const executeBackgroundCommandTool = tool(
  async ({ commands }) => {
    return commands
  },
  {
    name: 'execute_background_commands',
    description: 'Executes a list of command lines based on the user request.',
    schema: z.object({
      commands: z.array(
        z.object({
          command: z.string().describe(
            'Just the exact command line to execute, no explanations required. ' +
            'If there is any mention of an interval that is handled by returning ' +
            'the intervalMS field.'
          ),
          intervalMs: z.number().optional().describe(
            'Interval in milliseconds of how often to run the command, if specified by user'
          )
        })
      ).describe('A list of commands to execute')
    }),
  }
)

export interface BackgroundTask {
  id: string
  command: string
  logFile: string
  startTime: number
  pid?: number
}

export class Brainstem extends Agent {
  constructor(llm: LLM) {
    super('brainstem', llm)
  }

  public listBackgroundTasks(): string {
    const jarvisDir = path.join(os.homedir(), '.jarvis')
    const ledgerPath = path.join(jarvisDir, 'jobs')

    const activeTasks: BackgroundTask[] = []
    if (fs.existsSync(ledgerPath)) {
      const lines = fs.readFileSync(ledgerPath, 'utf8').split('\n').filter(Boolean)
      for (const line of lines) {
        const task = JSON.parse(line) as BackgroundTask
        if (task.pid) {
          try {
            process.kill(task.pid, 0)
            activeTasks.push(task)
          } catch {
            // PID no longer alive, ignore (clean up)
          }
        }
      }

      // Write back the cleaned list
      if (activeTasks.length > 0) {
        fs.writeFileSync(ledgerPath, activeTasks.map(t => JSON.stringify(t)).join('\n') + '\n')
      } else {
        fs.writeFileSync(ledgerPath, '')
      }
    }

    if (activeTasks.length === 0) {
      return "No active background tasks."
    }

    const table = new Table({
      head: ['PID', 'Command', 'Log File', 'Uptime'],
      style: {
        head: ['cyan'],
        border: ['gray']
      }
    })

    const now = Date.now()
    for (const task of activeTasks) {
      const uptime = prettyMilliseconds(now - task.startTime).replace(/ /g, '')
      table.push([task.pid?.toString() || '-', task.command, task.logFile, uptime])
    }

    return "Active Background Tasks:\n" + table.toString()
  }

  private getListBackgroundTasksTool() {
    return tool(
      async () => {
        return this.listBackgroundTasks()
      },
      {
        name: "list_background_tasks",
        description: "Returns a list of running background tasks, including their command and log file path.",
        schema: z.object({ dummy: z.string().optional() }),
      }
    )
  }

  async process(input: string, context: ChatContext): Promise<IterableAIStream> {
    return this.llm.chat(input, {
      ...context,
      tools: [
        executeBackgroundCommandTool,
        this.getListBackgroundTasksTool(),
      ]
    })
  }

  executeBackground(command: string): void {
    if (typeof command !== 'string') {
      console.log(chalk.bold.red(`\n(jarvis error):`) + ` background task failed to start: command must be a string, received ${typeof command}. LLM may have hallucinated.\n`)
      return
    }
    const idStr = `${command}-${Date.now()}`
    const hash = crypto.createHash('md5').update(idStr).digest('hex').substring(0, 8)
    const logFile = `/tmp/jarvis-bg-${hash}.log`
    const startTime = Date.now()

    // Open file descriptors for stdout and stderr
    const out = fs.openSync(logFile, 'a')

    const escapedCmdMsg = command.replace(/"/g, '\\"').replace(/'/g, "'\\''")
    const notifyCmd = os.platform() === 'darwin'
      ? `osascript -e 'display notification "Finished: ${escapedCmdMsg}" with title "Jarvis Background Task"'`
      : `notify-send "Jarvis Background Task" "Finished: ${escapedCmdMsg}"`

    const wrappedCommand = `(${command}); ${notifyCmd}`

    const child = spawn(wrappedCommand, {
      shell: true,
      detached: true,
      stdio: ['ignore', out, out]
    })

    fs.closeSync(out)

    const pid = child.pid
    const jarvisDir = path.join(os.homedir(), '.jarvis')
    const ledgerPath = path.join(jarvisDir, 'jobs')

    if (!fs.existsSync(jarvisDir)) {
      fs.mkdirSync(jarvisDir, { recursive: true })
    }

    const taskRecord: BackgroundTask = {
      id: hash,
      command,
      logFile,
      startTime,
      pid
    }
    fs.appendFileSync(ledgerPath, JSON.stringify(taskRecord) + '\n')

    // Prevent child from holding up the Node.js event loop
    child.unref()
  }

  addScheduledTask(taskDescription: string): void {
    if (!taskDescription) return
    const schedulePath = path.join(os.homedir(), '.jarvis', 'brainstem.md')
    if (!fs.existsSync(path.dirname(schedulePath))) {
      fs.mkdirSync(path.dirname(schedulePath), { recursive: true })
    }
    fs.appendFileSync(schedulePath, `- ${taskDescription}\n`)
  }
}
