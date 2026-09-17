import { describe, test, expect } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import * as pty from 'node-pty'

describe('Interactive Job Creation', () => {
  test('creates a job file in jobs/<name>/JOB.md via interactive prompt and confirmation', async () => {
    return new Promise<void>((resolve, reject) => {
      const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-interactive-job-'))
      const prompt = 'create a task: id is job-daily-health-check, title is Synthetic Endpoint Health Monitor, schedule is cron "0 8 * * 1-5", tools are bash, curl, slack_notifier. objective is verify production synthetic endpoint uptime'

      let output = ''
      let inputSent = false
      let resolved = false
      const proc = pty.spawn('hal', ['--config', tmpConfigDir, prompt], {
        name: 'xterm-color',
        env: { ...process.env }
      })

      const timeout = setTimeout(() => {
        console.log('OUTPUT AT TIMEOUT:\n', output)
        proc.kill()
        fs.rmSync(tmpConfigDir, { recursive: true, force: true })
        reject(new Error('Test timed out waiting for job file'))
      }, 45000)

      proc.onData((data) => {
        output += data
        if (!inputSent && output.includes('> ')) {
          inputSent = true
          setTimeout(() => {
            proc.write('yes, save it\r')
          }, 100)
        }

        const jobFilePath = path.join(tmpConfigDir, 'jobs', 'job-daily-health-check', 'JOB.md')
        if (!resolved && (fs.existsSync(jobFilePath) || output.includes('Job saved to'))) {
          resolved = true
          clearTimeout(timeout)
          setTimeout(() => {
            proc.kill()
            expect(fs.existsSync(jobFilePath)).toBe(true)
            const content = fs.readFileSync(jobFilePath, 'utf8')
            expect(content).toContain('id: job-daily-health-check')
            expect(content).toContain('title: Synthetic Endpoint Health Monitor')
            expect(content).toContain('# Objective')
            fs.rmSync(tmpConfigDir, { recursive: true, force: true })
            resolve()
          }, 200)
        }
      })
    })
  }, 60000)
})
