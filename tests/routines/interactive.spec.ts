import {
  describe,
  test,
  expect
} from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import stripAnsi from 'strip-ansi'
import {
  spawnHal,
  TEST_TIMEOUT
} from '../util'

describe('interactive', () => {
  test('starts with simple prompt "hel lets create a task", prompts user for info, and saves ROUTINE.md', async () => {
    return new Promise<void>((resolve, reject) => {
      const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-interactive-job-'))
      const initialPrompt = 'hel lets create a task'

      let rawOutput = ''
      let turn = 0
      let resolved = false

      const rules = [
        {
          match: 'lets create a task',
          response: 'What task would you like to create? Please define the details.'
        },
        {
          match: 'Synthetic Endpoint Health Monitor',
          response: 'Here are the details you provided for the task definition:\n\n```markdown\n---\nid: job-daily-health-check\ntitle: Synthetic Endpoint Health Monitor\ncadence: `0 8 * * 1-5` (At 08:00 AM, Monday through Friday)\nobjective: verify production synthetic endpoint uptime\nsteps:\n  - bash\n  - curl\n  - slack_notifier\n---\n```\n\nWould you like to save this routine?'
        }
      ]

      const proc = spawnHal(['--config', tmpConfigDir, initialPrompt], {
        env: {
          HAL_MOCK_RULES: JSON.stringify(rules)
        }
      })

      const timeout = setTimeout(() => {
        proc.kill()
        fs.rmSync(tmpConfigDir, { recursive: true, force: true })
        reject(new Error(`Test timed out waiting for interactive routine creation (turn ${turn}). Output:\n${stripAnsi(rawOutput)}`))
      }, TEST_TIMEOUT - 5000)

      proc.onData((data) => {
        rawOutput += data
        const clean = stripAnsi(rawOutput)

        // Turn 0: Hal received simple prompt and asked for details
        if (turn === 0 && clean.includes('Hal Recurring Routine Creator') && clean.includes('> ')) {
          turn = 1
          // Verify Hal prompted the user for information
          expect(clean.toLowerCase()).toMatch(/task|define|create|details|what/i)
          proc.write('Synthetic Endpoint Health Monitor (id: job-daily-health-check). Schedule is cron "0 8 * * 1-5", tools are bash, curl, slack_notifier. Objective is verify production synthetic endpoint uptime.\r')
          return
        }

        // Turn 1: Hal presented the draft and asked for confirmation
        if (turn === 1 && (clean.includes('details you provided') || clean.includes('save') || clean.includes('Would you like to save') || clean.includes('task definition:')) && clean.lastIndexOf('> ') > clean.indexOf('Synthetic Endpoint')) {
          turn = 2
          proc.write('yes, save it\r')
          return
        }

        // Completion: Routine is saved to disk under ~/.hal/routines/[routine-id]/ROUTINE.md
        const routineFilePath = path.join(tmpConfigDir, 'routines', 'job-daily-health-check', 'ROUTINE.md')
        if (!resolved && (fs.existsSync(routineFilePath) || clean.includes('saved to'))) {
          resolved = true
          clearTimeout(timeout)
          proc.kill()
          expect(fs.existsSync(routineFilePath)).toBe(true)
          const content = fs.readFileSync(routineFilePath, 'utf8')
          expect(content).toContain('job-daily-health-check')
          expect(content).toContain('---')
          expect(content).toContain('0 8 * * 1-5')
          fs.rmSync(tmpConfigDir, { recursive: true, force: true })
          resolve()
        }
      })
    })
  }, TEST_TIMEOUT)
})
