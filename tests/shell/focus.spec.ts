import {
  describe,
  it,
  expect
} from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {
  spawnHal,
  TEST_TIMEOUT
} from '../util'
import { setHalDir } from '../../src/config'
import { queryPeerActivity } from '../../src/mcp/client'
import { SessionManifest } from '../../src/mcp/types'

describe('Hal Shell Focus Tracking', () => {
  it('enables terminal focus reporting, tracks focus in/out events, and disables reporting on exit', async () => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-focus-'))
    return new Promise<void>((resolve, reject) => {
      let output = ''
      let tested = false

      const timeout = setTimeout(() => {
        proc.kill()
        fs.rmSync(tmpConfigDir, { recursive: true, force: true })
        reject(new Error(`Test timed out. Output:\n${output}`))
      }, TEST_TIMEOUT)

      const proc = spawnHal(['--config', tmpConfigDir], {
        env: { SHELL: 'bash' }
      })

      proc.onData(async (data) => {
        output += data

        if (!tested && (output.includes('Starting Hal Shell') || output.includes('Listening') || output.includes('Idle'))) {
          tested = true

          try {
            // Verify terminal focus reporting escape sequence was emitted on startup
            expect(output).toContain('\x1b[?1004h')

            // Locate registered session manifest
            const sessionsDir = path.join(tmpConfigDir, 'sessions')
            const files = fs.readdirSync(sessionsDir).filter(f => f.endsWith('.json'))
            expect(files.length).toBeGreaterThan(0)

            const manifestPath = path.join(sessionsDir, files[0])
            const manifest: SessionManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))

            setHalDir(tmpConfigDir)

            // 1. Initial state: session should be focused
            const initialActivity = await queryPeerActivity(manifest)
            expect(initialActivity.isFocused).toBe(true)

            // 2. Send focus-out sequence \x1b[O
            proc.write('\x1b[O')

            // Wait a brief moment for the event to be processed
            await new Promise(r => setTimeout(r, 5))

            const unfocusedActivity = await queryPeerActivity(manifest)
            expect(unfocusedActivity.isFocused).toBe(false)

            // 3. Send focus-in sequence \x1b[I with a command to ensure compound input works
            proc.write('\x1b[Iecho "HAL_FOCUS_RECOVERED"\r')

            // Wait a brief moment and verify focus is restored
            await new Promise(r => setTimeout(r, 5))

            const refocusedActivity = await queryPeerActivity(manifest)
            expect(refocusedActivity.isFocused).toBe(true)

            clearTimeout(timeout)
            proc.onExit(() => {
              try {
                // Verify focus reporting disable sequence was emitted upon exit
                expect(output).toContain('\x1b[?1004l')
                fs.rmSync(tmpConfigDir, { recursive: true, force: true })
                resolve()
              } catch (err) {
                fs.rmSync(tmpConfigDir, { recursive: true, force: true })
                reject(err)
              }
            })
            proc.write('\x04')
          } catch (err) {
            clearTimeout(timeout)
            proc.kill()
            fs.rmSync(tmpConfigDir, { recursive: true, force: true })
            reject(err)
          }
        }
      })
    })
  }, TEST_TIMEOUT)
})
