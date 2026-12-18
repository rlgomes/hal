import {
  describe,
  it,
  expect
} from 'vitest'
import { spawnSync } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

import { getTestEnv, spawnHal } from './util'

function runHalCli(args: string[], options: { input?: string, env?: NodeJS.ProcessEnv } = {}) {
  const halBin = path.resolve(process.cwd(), 'node_modules/.bin/hal')
  return spawnSync(halBin, args, {
    encoding: 'utf8',
    input: options.input,
    env: getTestEnv({
      MOCK_LLM: 'true',
      MODEL: 'mock/default',
      ...options.env
    })
  })
}

describe('hal CLI index.ts coverage', () => {
  it('views and updates personality calibration via CLI options', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-cli-personality-'))
    const tmpConfigDir = path.join(tmpRoot, 'cfg')
    try {
      const viewDefault = runHalCli(['--config', tmpConfigDir, 'personality'])
      expect(viewDefault.status).toBe(0)
      expect(viewDefault.stdout).toContain('Current Personality Calibration:')
      expect(viewDefault.stdout).toContain('Humor:')

      const updatePreset = runHalCli([
        '--config', tmpConfigDir,
        'personality',
        '--preset', 'tars',
        '--humor', '80',
        '--sarcasm', '40',
        '--honesty', '90',
        '--verbosity', '30',
        '--warmth', '50'
      ])
      expect(updatePreset.status).toBe(0)
      expect(updatePreset.stdout).toContain('Updated personality calibration')

      const viewUpdated = runHalCli(['--config', tmpConfigDir, 'personality'])
      expect(viewUpdated.status).toBe(0)
      expect(viewUpdated.stdout).toContain('Preset:')
      expect(viewUpdated.stdout).toContain('tars')
      expect(viewUpdated.stdout).toContain('80%')
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('handles piped stdin input and HAL_SHELL_SOCKET connection errors', () => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-cli-pipe-'))
    try {
      const piped = runHalCli(['--config', tmpConfigDir, 'explain'], {
        input: 'hello from pipe',
        env: {
          HAL_MOCK_RULES: JSON.stringify([
            {
              match: 'hello from pipe',
              response: 'Received piped input.'
            }
          ])
        }
      })
      expect(piped.status).toBe(0)
      expect(piped.stdout).toContain('Received piped input.')

      const badSocket = runHalCli(['--config', tmpConfigDir, 'hello'], {
        env: {
          HAL_SHELL_SOCKET: path.join(tmpConfigDir, 'nonexistent.sock')
        }
      })
      expect(badSocket.status).toBe(0)
      expect(badSocket.stderr).toContain('Failed to delegate to Hal shell:')
    } finally {
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
    }
  })

  it('handles hal update --check via CLI', () => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-cli-update-'))
    try {
      const checkRes = runHalCli(['--config', tmpConfigDir, 'update', '--check'])
      expect([0, 1]).toContain(checkRes.status)
    } finally {
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
    }
  })

  it('lists sessions, validates attach targets, and supports --daemon + attach + detach', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-cli-att-'))
    const tmpConfigDir = path.join(tmpRoot, 'cfg')
    const sessionsDir = path.join(tmpRoot, 's')
    const env = { HAL_SESSIONS_DIR: sessionsDir }
    let daemonPid: number | null = null

    try {
      const emptyLs = runHalCli(['--config', tmpConfigDir, 'ls'], { env })
      expect(emptyLs.status).toBe(0)
      expect(emptyLs.stdout).toContain('No saved Hal sessions found.')

      const noActiveAttach = runHalCli(['--config', tmpConfigDir, 'attach'], { env })
      expect(noActiveAttach.status).toBe(1)
      expect(noActiveAttach.stderr).toContain('No active Hal sessions found.')

      const badIdAttach = runHalCli(['--config', tmpConfigDir, 'attach', 'bad/id'], { env })
      expect(badIdAttach.status).toBe(1)
      expect(badIdAttach.stderr).toContain('Invalid session id')

      const missingAttach = runHalCli(['--config', tmpConfigDir, 'attach', 'missing-sess'], { env })
      expect(missingAttach.status).toBe(1)
      expect(missingAttach.stderr).toContain('No active attachable Hal session')

      const daemonRes = runHalCli(
        ['--config', tmpConfigDir, '--daemon', '--no-attach', '--session', 'demo-sess'],
        { env }
      )
      expect(daemonRes.status).toBe(0)
      expect(daemonRes.stdout).toContain('Started Hal session demo-sess in background.')

      const pidFile = path.join(sessionsDir, 'demo-sess', 'active.pid')
      if (fs.existsSync(pidFile)) {
        daemonPid = parseInt(fs.readFileSync(pidFile, 'utf8').trim(), 10)
      }

      const activeLs = runHalCli(['--config', tmpConfigDir, 'ls'], { env })
      expect(activeLs.status).toBe(0)
      expect(activeLs.stdout).toContain('demo-sess')
      expect(activeLs.stdout).toContain('active')

      const ptyClient = spawnHal(['--config', tmpConfigDir, 'attach', 'demo-sess'], { env })
      let clientOutput = ''
      const exitResult = await new Promise<{ exitCode: number }>((resolve) => {
        let detached = false
        ptyClient.onData((data) => {
          clientOutput += data
          if (!detached && clientOutput.includes('Watching')) {
            detached = true
            setTimeout(() => ptyClient.write('\x1d'), 50)
          }
        })
        ptyClient.onExit((res) => resolve(res))
      })

      expect(exitResult.exitCode).toBe(0)
      expect(clientOutput).toContain('Detached from Hal session demo-sess')

      // Foreground session shared with attached client + detach leaves foreground terminal live
      const fgHal = spawnHal(['--config', tmpConfigDir, '--session', 'fg-sess'], { env })
      let fgOutput = ''
      await new Promise<void>((resolve) => {
        fgHal.onData((data) => {
          fgOutput += data
          if (fgOutput.includes('Watching')) {
            resolve()
          }
        })
      })

      const ptyAttach = spawnHal(['--config', tmpConfigDir, 'attach', 'fg-sess'], { env })
      let attachOutput = ''
      const attachExit = await new Promise<{ exitCode: number }>((resolve) => {
        let sentEcho = false
        let sentDetach = false
        ptyAttach.onData((data) => {
          attachOutput += data
          if (!sentEcho && attachOutput.includes('Watching')) {
            sentEcho = true
            ptyAttach.write('echo HAL_SHARED_OK\r')
          } else if (sentEcho && !sentDetach && attachOutput.includes('HAL_SHARED_OK')) {
            sentDetach = true
            setTimeout(() => ptyAttach.write('\x1d'), 50)
          }
        })
        ptyAttach.onExit((res) => resolve(res))
      })

      expect(attachExit.exitCode).toBe(0)
      expect(fgOutput).toContain('HAL_SHARED_OK')

      await new Promise<void>((resolve) => {
        let done = false
        const interval = setInterval(() => {
          try {
            fgHal.write('\x04')
          } catch {
            // already exited
          }
        }, 150)
        const forceTimer = setTimeout(() => {
          clearInterval(interval)
          if (!done) {
            done = true
            try {
              fgHal.kill()
            } catch {
              // ignore
            }
            resolve()
          }
        }, 4000)
        fgHal.onExit(() => {
          clearInterval(interval)
          clearTimeout(forceTimer)
          if (!done) {
            done = true
            resolve()
          }
        })
        fgHal.write('\x04')
      })
    } finally {
      if (daemonPid && Number.isInteger(daemonPid)) {
        try {
          process.kill(daemonPid, 'SIGTERM')
        } catch {
          // already exited
        }
      }
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })
})
