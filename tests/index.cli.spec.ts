import {
  describe,
  it,
  expect
} from 'vitest'
import { spawnSync } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

import { getTestEnv } from './util'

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
})
