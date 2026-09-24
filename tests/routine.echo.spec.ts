import { describe, test, expect } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import * as pty from 'node-pty'
import stripAnsi from 'strip-ansi'

describe('Echo Hello World Task Creation', () => {
  test('creates task to run echo "hello world" every 5 minutes without template placeholders', async () => {
    return new Promise<void>((resolve, reject) => {
      const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-echo-job-'))
      const initialPrompt = 'create a task to run echo "hello world" every 5 minutes'

      let rawOutput = ''
      let resolved = false

      const proc = pty.spawn('node', ['./dist/index.js', '--config', tmpConfigDir, initialPrompt], {
        name: 'xterm-color',
        env: { ...process.env }
      })

      const timeout = setTimeout(() => {
        console.log('OUTPUT AT TIMEOUT:\n', stripAnsi(rawOutput))
        proc.kill()
        fs.rmSync(tmpConfigDir, { recursive: true, force: true })
        reject(new Error('Test timed out'))
      }, 35000)

      proc.onData((data) => {
        rawOutput += data
        const clean = stripAnsi(rawOutput)

        if (clean.includes('> ') && !clean.includes('yes, save it')) {
          setTimeout(() => {
            proc.write('yes, save it\r')
          }, 200)
        }

        const routinesDir = path.join(tmpConfigDir, 'routines')
        if (fs.existsSync(routinesDir)) {
          const dirs = fs.readdirSync(routinesDir)
          for (const dir of dirs) {
            const rPath = path.join(routinesDir, dir, 'ROUTINE.md')
            if (fs.existsSync(rPath)) {
              const content = fs.readFileSync(rPath, 'utf8')
              if (content.includes('echo') && content.includes('---')) {
                if (!resolved) {
                  resolved = true
                  clearTimeout(timeout)
                  setTimeout(() => {
                    proc.kill()
                    try {
                      console.log('SAVED ROUTINE CONTENT:\n', content)
                      // Verify NO template placeholders remain
                      expect(content).not.toContain('<Descriptive Title')
                      expect(content).not.toContain('<cron-expression')
                      expect(content).not.toContain('<Clear summary')
                      expect(content).not.toContain('<kebab-case-id')
                      expect(content).not.toContain('descriptive-title-e-g-daily-morning-briefing')
                      // Verify actual details
                      expect(content).toContain('*/5 * * * *')
                      expect(content).toMatch(/echo\s+['"]hello world['"]/i)
                      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
                      resolve()
                    } catch (err) {
                      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
                      reject(err)
                    }
                  }, 200)
                }
                return
              }
            }
          }
        }
      })
    })
  }, 40000)
})
