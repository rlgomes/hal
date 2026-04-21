import { spawn } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import chalk from 'chalk'
import * as crypto from 'crypto'
import prettyMilliseconds from 'pretty-ms'
import Table from 'cli-table3'
import { getJarvisDir } from './config'

export interface BackgroundTask {
  id: string
  command: string
  logFile: string
  startTime: number
  pid?: number
}

export class BackgroundTaskManager {
  public listBackgroundTasks(): string {
    const jarvisDir = getJarvisDir()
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

  executeBackground(command: string, intervalMs?: number): void {
    if (typeof command !== 'string') {
      console.log(chalk.bold.red(`\n(jarvis error):`) + ` background task failed to start: command must be a string, received ${typeof command}. LLM may have hallucinated.\n`)
      return
    }

    let finalCommand = command
    if (intervalMs && intervalMs > 0) {
       const sleepSecs = Math.max(1, Math.floor(intervalMs / 1000))
       finalCommand = `while true; do ${command}; sleep ${sleepSecs}; done`
    }

    const idStr = `${finalCommand}-${Date.now()}`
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
    const jarvisDir = getJarvisDir()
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
    const schedulePath = path.join(getJarvisDir(), 'brainstem.md')
    if (!fs.existsSync(path.dirname(schedulePath))) {
      fs.mkdirSync(path.dirname(schedulePath), { recursive: true })
    }
    fs.appendFileSync(schedulePath, `- ${taskDescription}\n`)
  }
}
