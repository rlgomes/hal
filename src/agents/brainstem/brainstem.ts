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
import * as yaml from 'yaml'

const executeBackgroundCommandTool = tool(
  async ({ command }) => {
    return command
  },
  {
    name: "execute_background_command",
    description: "Executes a command line in the background based on the user request. Best for long-running tasks.",
    schema: z.object({
      command: z.string().describe("Just the exact command line to execute, no explanations required."),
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

  private getReadScheduleTool() {
    return tool(
      async () => {
        const schedulePath = path.join(os.homedir(), '.jarvis', 'brainstem.yaml')
        if (!fs.existsSync(schedulePath)) {
          return "No schedule found. Defaulting to 3600000 ms (1 hour)."
        }
        const content = fs.readFileSync(schedulePath, 'utf8')
        try {
          const parsed = yaml.parse(content)
          return `Current schedule:\n${yaml.stringify(parsed)}`
        } catch {
          return `Raw schedule content:\n${content}`
        }
      },
      {
        name: "read_schedule",
        description: "Reads the current schedule configuration for Brainstem background tasks.",
        schema: z.object({}),
      }
    )
  }

  private getUpdateScheduleTool() {
    return tool(
      async ({ intervalMs }) => {
        const schedulePath = path.join(os.homedir(), '.jarvis', 'brainstem.yaml')
        let data: any = {}
        if (fs.existsSync(schedulePath)) {
          try {
            data = yaml.parse(fs.readFileSync(schedulePath, 'utf8')) || {}
          } catch {
            data = {}
          }
        }
        data.intervalMs = intervalMs
        fs.mkdirSync(path.dirname(schedulePath), { recursive: true })
        fs.writeFileSync(schedulePath, yaml.stringify(data))
        return `Schedule updated successfully to ${intervalMs} ms.`
      },
      {
        name: "update_schedule",
        description: "Updates the interval for Brainstem periodic background tasks.",
        schema: z.object({
          intervalMs: z.number().describe("The new interval in milliseconds (e.g. 60000 for 1 minute)."),
        }),
      }
    )
  }

  async process(input: string, context: ChatContext): Promise<IterableAIStream> {
    return this.llm.chat(input, {
      ...context,
      tools: [
        executeBackgroundCommandTool,
        this.getListBackgroundTasksTool(),
        this.getReadScheduleTool(),
        this.getUpdateScheduleTool(),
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
