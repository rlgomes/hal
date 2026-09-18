import { describe, test, expect } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import * as pty from 'node-pty'
import stripAnsi from 'strip-ansi'

describe('Interactive Job Creation', () => {
  test('starts with simple prompt "hel lets create a task", prompts user for info, and saves JOB.md', async () => {
    return new Promise<void>((resolve, reject) => {
      const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-interactive-job-'))
      const initialPrompt = 'hel lets create a task'

      let rawOutput = ''
      let turn = 0
      let resolved = false

      const proc = pty.spawn('hal', ['--config', tmpConfigDir, initialPrompt], {
        name: 'xterm-color',
        env: { ...process.env }
      })

      const timeout = setTimeout(() => {
        console.log('OUTPUT AT TIMEOUT (turn ' + turn + '):\n', stripAnsi(rawOutput))
        proc.kill()
        fs.rmSync(tmpConfigDir, { recursive: true, force: true })
        reject(new Error('Test timed out waiting for interactive job creation'))
      }, 50000)

      proc.onData((data) => {
        rawOutput += data
        const clean = stripAnsi(rawOutput)

        // Turn 0: Hal received simple prompt and asked for details
        if (turn === 0 && clean.includes('Hal Task & Job Creator') && clean.includes('> ')) {
          turn = 1
          // Verify Hal prompted the user for information
          expect(clean.toLowerCase()).toMatch(/task|define|create|details|what/i)
          setTimeout(() => {
            proc.write('Synthetic Endpoint Health Monitor (id: job-daily-health-check). Schedule is cron "0 8 * * 1-5", tools are bash, curl, slack_notifier. Objective is verify production synthetic endpoint uptime.\r')
          }, 150)
          return
        }

        // Turn 1: Hal presented the draft and asked for confirmation
        if (turn === 1 && (clean.includes('Would you like to save') || clean.includes('task definition:')) && clean.lastIndexOf('> ') > clean.indexOf('Synthetic Endpoint')) {
          turn = 2
          setTimeout(() => {
            proc.write('yes, save it\r')
          }, 150)
          return
        }

        // Completion: Job is saved to disk
        const jobFilePath = path.join(tmpConfigDir, 'jobs', 'job-daily-health-check', 'JOB.md')
        if (!resolved && (fs.existsSync(jobFilePath) || clean.includes('Job saved to'))) {
          resolved = true
          clearTimeout(timeout)
          setTimeout(() => {
            proc.kill()
            expect(fs.existsSync(jobFilePath)).toBe(true)
            const content = fs.readFileSync(jobFilePath, 'utf8')
            expect(content).toContain('id: job-daily-health-check')
            expect(content).toContain('title: ')
            expect(content).toContain('cron: "0 8 * * 1-5"')
            expect(content).toContain('# Objective')
            fs.rmSync(tmpConfigDir, { recursive: true, force: true })
            resolve()
          }, 200)
        }
      })
    })
  }, 60000)
})
