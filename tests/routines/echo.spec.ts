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

describe('Echo Task Creation', () => {
  test('creates task to run echo "hello world" every 5 minutes without template placeholders', async () => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-echo-job-'))
    const prevHal = process.env.HAL_CONFIG
    process.env.HAL_CONFIG = tmpConfigDir
    setHalDir(tmpConfigDir)

    const input = new PassThrough()
    const output = new PassThrough()
    let outText = ''
    let confirmed = false
    output.on('data', chunk => {
      outText += chunk.toString()
      if (!confirmed && outText.includes('> ')) {
        confirmed = true
        setImmediate(() => input.write('yes, save it\n'))
      }
    })
    const handler = new ConsoleInteractionHandler({ input, output })

    try {
      const saved = await runRoutineCreatorInteractive('create a task to run echo "hello world" every 5 minutes', {
        interaction: handler
      })
      expect(saved).toBe(true)

      const routinesDir = path.join(tmpConfigDir, 'routines')
      expect(fs.existsSync(routinesDir)).toBe(true)
      const dirs = fs.readdirSync(routinesDir)
      expect(dirs.length).toBeGreaterThan(0)
      const rPath = path.join(routinesDir, dirs[0], 'ROUTINE.md')
      expect(fs.existsSync(rPath)).toBe(true)
      const content = fs.readFileSync(rPath, 'utf8')
      expect(content).toContain('echo')
      expect(content).toContain('---')
      expect(content).not.toContain('<Descriptive Title')
      expect(content).not.toContain('<cron-expression')
      expect(content).not.toContain('<Clear summary')
      expect(content).not.toContain('<kebab-case-id')
      expect(content).not.toContain('descriptive-title-e-g-daily-morning-briefing')
      expect(content).toContain('*/5 * * * *')
      expect(content).toMatch(/echo\s+['"]hello world['"]/i)
    } finally {
      handler.close()
      if (prevHal === undefined) delete process.env.HAL_CONFIG
      else process.env.HAL_CONFIG = prevHal
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
    }
  }, TEST_TIMEOUT)
})
