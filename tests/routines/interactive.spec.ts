import {
  describe,
  test,
  expect
} from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { PassThrough } from 'stream'
import { TEST_TIMEOUT } from '../util'
import { setHalDir } from '../../src/config'
import { ConsoleInteractionHandler } from '../../src/interaction'
import { runRoutineCreatorInteractive } from '../../src/routines/creator'

describe('interactive', () => {
  test('starts with simple prompt "hel lets create a task", prompts user for info, and saves ROUTINE.md', async () => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-interactive-job-'))
    const prevHal = process.env.HAL_CONFIG
    const prevRules = process.env.HAL_MOCK_RULES
    process.env.HAL_CONFIG = tmpConfigDir
    setHalDir(tmpConfigDir)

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
    process.env.HAL_MOCK_RULES = JSON.stringify(rules)

    const input = new PassThrough()
    const output = new PassThrough()
    let outText = ''
    let turn = 0
    output.on('data', chunk => {
      outText += chunk.toString()
      if (turn === 0 && outText.includes('> ')) {
        turn = 1
        setImmediate(() => {
          input.write('Synthetic Endpoint Health Monitor (id: job-daily-health-check). Schedule is cron "0 8 * * 1-5", tools are bash, curl, slack_notifier. Objective is verify production synthetic endpoint uptime.\n')
        })
        return
      }
      if (turn === 1 && outText.includes('Synthetic Endpoint') && outText.lastIndexOf('> ') > outText.indexOf('Synthetic Endpoint')) {
        turn = 2
        setImmediate(() => {
          input.write('yes, save it\n')
        })
      }
    })
    const handler = new ConsoleInteractionHandler({ input, output })
    const routineFilePath = path.join(tmpConfigDir, 'routines', 'job-daily-health-check', 'ROUTINE.md')

    try {
      const saved = await runRoutineCreatorInteractive('hel lets create a task', {
        interaction: handler
      })
      expect(saved).toBe(true)
      expect(fs.existsSync(routineFilePath)).toBe(true)
      const content = fs.readFileSync(routineFilePath, 'utf8')
      expect(content).toContain('job-daily-health-check')
      expect(content).toContain('---')
      expect(content).toContain('0 8 * * 1-5')
    } finally {
      handler.close()
      if (prevHal === undefined) delete process.env.HAL_CONFIG
      else process.env.HAL_CONFIG = prevHal
      if (prevRules === undefined) delete process.env.HAL_MOCK_RULES
      else process.env.HAL_MOCK_RULES = prevRules
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
    }
  }, TEST_TIMEOUT)
})
