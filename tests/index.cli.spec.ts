import {
  describe,
  it,
  expect
} from 'vitest'
import { spawn, spawnSync } from 'child_process'
import * as fs from 'fs'
import * as net from 'net'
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

async function terminateDaemonAndWait(pid: number | null): Promise<void> {
  if (!pid || !Number.isInteger(pid)) {
    return
  }
  try {
    process.kill(pid, 'SIGTERM')
  } catch {
    return
  }
  const deadline = Date.now() + 1000
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0)
      await new Promise(resolve => setTimeout(resolve, 20))
    } catch {
      return
    }
  }
  try {
    process.kill(pid, 'SIGKILL')
  } catch {
    // already exited
  }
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
      const emptyLs = runHalCli(['--config', tmpConfigDir, 'sessions'], { env })
      expect(emptyLs.status).toBe(0)
      expect(emptyLs.stdout).toContain('No saved Hal sessions.')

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

      const activeLs = runHalCli(['--config', tmpConfigDir, 'sessions'], { env })
      expect(activeLs.status).toBe(0)
      expect(activeLs.stdout).toContain('demo-sess')
      expect(activeLs.stdout).toContain('(1 tab)')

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

      const fgSockPath = path.join(sessionsDir, 'fg-sess', 'attach.sock')
      const sockDeadline = Date.now() + 5000
      while (!fs.existsSync(fgSockPath) && Date.now() < sockDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      expect(fs.existsSync(fgSockPath)).toBe(true)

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
      await terminateDaemonAndWait(daemonPid)
      fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    }
  })

  it('supports remote SSH daemon startup, listing, profiles, and attach over hal bridge', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-cli-rem-'))
    const localConfigDir = path.join(tmpRoot, 'local-cfg')
    const remoteConfigDir = path.join(tmpRoot, 'remote-cfg')
    const remoteSessionsDir = path.join(tmpRoot, 'rs')
    const halBin = path.resolve(process.cwd(), 'node_modules/.bin/hal')
    const fakeSsh = path.join(tmpRoot, 'fake-ssh.sh')
    let daemonPid: number | null = null

    try {
      fs.mkdirSync(localConfigDir, { recursive: true })
      fs.writeFileSync(
        fakeSsh,
        [
          '#!/usr/bin/env bash',
          'set -euo pipefail',
          'cmd="${@: -1}"',
          `HAL_SESSIONS_DIR=${JSON.stringify(remoteSessionsDir)} exec bash -c "$cmd"`
        ].join('\n') + '\n',
        { mode: 0o755 }
      )

      const env = {
        HAL_SSH_BIN: fakeSsh
      }

      const emptyRemotes = runHalCli(['--config', localConfigDir, 'remotes'], { env })
      expect(emptyRemotes.status).toBe(0)
      expect(emptyRemotes.stdout).toContain('No remote hosts configured')

      fs.writeFileSync(
        path.join(localConfigDir, 'config.yaml'),
        [
          'remotes:',
          '  prod:',
          '    host: deploy@prod.example.com',
          '    port: 2222',
          `    hal_bin: ${halBin}`,
          `    config: ${remoteConfigDir}`
        ].join('\n') + '\n',
        'utf8'
      )

      const configuredRemotes = runHalCli(['--config', localConfigDir, 'remotes'], { env })
      expect(configuredRemotes.status).toBe(0)
      expect(configuredRemotes.stdout).toContain('prod')
      expect(configuredRemotes.stdout).toContain('deploy@prod.example.com:2222')

      const hostWithoutDaemon = runHalCli(['--config', localConfigDir, '--host', 'prod'], { env })
      expect(hostWithoutDaemon.status).toBe(1)
      expect(hostWithoutDaemon.stderr).toContain('--host requires --daemon')

      const emptyRemoteLs = runHalCli(['--config', localConfigDir, 'sessions', '--host', 'prod'], { env })
      expect(emptyRemoteLs.status).toBe(0)
      expect(emptyRemoteLs.stdout).toContain('No saved Hal sessions found on prod.')

      const startRes = runHalCli(
        ['--config', localConfigDir, '--daemon', '--no-attach', '--host', 'prod', '--session', 'rem-sess'],
        { env }
      )
      expect(startRes.status).toBe(0)
      expect(startRes.stdout).toContain('Started remote Hal session rem-sess on prod.')

      const pidFile = path.join(remoteSessionsDir, 'rem-sess', 'active.pid')
      if (fs.existsSync(pidFile)) {
        daemonPid = parseInt(fs.readFileSync(pidFile, 'utf8').trim(), 10)
      }

      const remoteLs = runHalCli(['--config', localConfigDir, 'sessions', '--host', 'prod'], { env })
      expect(remoteLs.status).toBe(0)
      expect(remoteLs.stdout).toContain('rem-sess')
      expect(remoteLs.stdout).toContain('(1 tab)')

      const remoteLsJson = runHalCli(['--config', localConfigDir, 'sessions', '--host', 'prod', '--json'], { env })
      expect(remoteLsJson.status).toBe(0)
      const parsedSessions = JSON.parse(remoteLsJson.stdout)
      expect(parsedSessions).toHaveLength(1)
      expect(parsedSessions[0].id).toBe('rem-sess')
      expect(parsedSessions[0].active).toBe(true)

      const ptyClient = spawnHal(['--config', localConfigDir, 'attach', 'prod:rem-sess'], { env })
      let clientOutput = ''
      const exitResult = await new Promise<{ exitCode: number }>((resolve) => {
        let sentEcho = false
        let detached = false
        ptyClient.onData((data) => {
          clientOutput += data
          if (!sentEcho && clientOutput.includes('Watching')) {
            sentEcho = true
            ptyClient.write('echo HAL_REMOTE_BRIDGE_OK\r')
          } else if (sentEcho && !detached && clientOutput.includes('HAL_REMOTE_BRIDGE_OK')) {
            detached = true
            setTimeout(() => ptyClient.write('\x1d'), 50)
          }
        })
        ptyClient.onExit((res) => resolve(res))
      })

      expect(exitResult.exitCode).toBe(0)
      expect(clientOutput).toContain('HAL_REMOTE_BRIDGE_OK')
      expect(clientOutput).toContain('Detached from remote Hal session on prod.')
    } finally {
      await terminateDaemonAndWait(daemonPid)
      fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    }
  })

  it('purges older inactive sessions via hal sessions purge CLI', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-cli-purge-'))
    const configDir = path.join(tmpRoot, 'cfg')
    const sessionsDir = path.join(tmpRoot, 'sessions')
    fs.mkdirSync(configDir, { recursive: true })
    fs.mkdirSync(sessionsDir, { recursive: true })
    const env = { HAL_SESSIONS_DIR: sessionsDir }

    const writeSession = (id: string, isoDate: string) => {
      const dir = path.join(sessionsDir, id)
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({
        id,
        createdAt: isoDate,
        updatedAt: isoDate,
        activeTabIndex: 0,
        tabs: [{ id: 'tab-1', cwd: tmpRoot }]
      }))
    }

    try {
      const oldDate = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString()
      const recentDate = new Date(Date.now() - 1 * 24 * 60 * 60 * 1000).toISOString()
      writeSession('old-cli-sess', oldDate)
      writeSession('recent-cli-sess', recentDate)

      const invalidDays = runHalCli(['--config', configDir, 'sessions', 'purge', '--days', '0'], { env })
      expect(invalidDays.status).toBe(1)
      expect(invalidDays.stderr).toContain('--days must be a positive number')

      const dryRun = runHalCli(['--config', configDir, 'sessions', 'purge', '--days', '7', '--dry-run'], { env })
      expect(dryRun.status).toBe(0)
      expect(dryRun.stdout).toContain('Would purge 1 local session(s): old-cli-sess')
      expect(fs.existsSync(path.join(sessionsDir, 'old-cli-sess'))).toBe(true)

      const purged = runHalCli(['--config', configDir, 'sessions', 'purge', '--days', '7'], { env })
      expect(purged.status).toBe(0)
      expect(purged.stdout).toContain('Purged 1 local session(s): old-cli-sess')
      expect(fs.existsSync(path.join(sessionsDir, 'old-cli-sess'))).toBe(false)
      expect(fs.existsSync(path.join(sessionsDir, 'recent-cli-sess'))).toBe(true)

      const purgedAll = runHalCli(['--config', configDir, 'sessions', 'purge', '--all'], { env })
      expect(purgedAll.status).toBe(0)
      expect(purgedAll.stdout).toContain('Purged 1 local session(s): recent-cli-sess')
      expect(fs.existsSync(path.join(sessionsDir, 'recent-cli-sess'))).toBe(false)

      // Active session is skipped and empty purge prints clear message
      writeSession('active-cli-sess', oldDate)
      fs.writeFileSync(path.join(sessionsDir, 'active-cli-sess', 'active.pid'), String(process.pid))
      const skippedRes = runHalCli(['--config', configDir, 'sessions', 'purge', '--days', '7'], { env })
      expect(skippedRes.status).toBe(0)
      expect(skippedRes.stdout).toContain('No local sessions matched purge criteria (skipped 1 active)')

      // Default retention_days applies when --days/--all are omitted
      const defaultPurge = runHalCli(['--config', configDir, 'sessions', 'purge'], { env })
      expect(defaultPurge.status).toBe(0)
      expect(defaultPurge.stdout).toContain('No local sessions matched purge criteria')

      // --remote without configured store exits 1
      const noStoreRemote = runHalCli(['--config', configDir, 'sessions', 'purge', '--remote'], { env })
      expect(noStoreRemote.status).toBe(1)
      expect(noStoreRemote.stderr).toContain('No remote session store configured')
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('validates hal notify flags and sends notify payloads over HAL_SHELL_SOCKET', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-cli-notify-'))
    const configDir = path.join(tmpRoot, 'cfg')
    const socketPath = path.join(tmpRoot, 'shell.sock')
    const received: string[] = []

    const server = net.createServer((client) => {
      let buf = ''
      client.on('data', (chunk) => {
        buf += chunk.toString()
      })
      client.on('end', () => {
        received.push(buf)
      })
    })

    try {
      await new Promise<void>((resolve) => server.listen(socketPath, resolve))

      const noSocket = runHalCli(['--config', configDir, 'notify', 'hello'])
      expect(noSocket.status).toBe(1)
      expect(noSocket.stderr).toContain('HAL_SHELL_SOCKET is not set')

      const deadSocket = runHalCli(['--config', configDir, 'notify', 'hello'], {
        env: { HAL_SHELL_SOCKET: path.join(tmpRoot, 'missing.sock') }
      })
      expect(deadSocket.status).toBe(1)
      expect(deadSocket.stderr).toContain('Failed to notify Hal shell:')

      const badColor = runHalCli(['--config', configDir, 'notify', 'hello', '--color', 'blue'], {
        env: { HAL_SHELL_SOCKET: socketPath }
      })
      expect(badColor.status).toBe(1)
      expect(badColor.stderr).toContain('Invalid color')

      const badDuration = runHalCli(['--config', configDir, 'notify', 'hello', '--duration', '-1'], {
        env: { HAL_SHELL_SOCKET: socketPath }
      })
      expect(badDuration.status).toBe(1)
      expect(badDuration.stderr).toContain('Invalid duration')

      const missingMsg = runHalCli(['--config', configDir, 'notify'], {
        env: { HAL_SHELL_SOCKET: socketPath }
      })
      expect(missingMsg.status).toBe(1)
      expect(missingMsg.stderr).toContain('Provide a message')

      const runHalCliAsync = (args: string[], env?: NodeJS.ProcessEnv) => new Promise<{ status: number | null, stdout: string, stderr: string }>((resolve, reject) => {
        const halBin = path.resolve(process.cwd(), 'node_modules/.bin/hal')
        const child = spawn(halBin, args, {
          env: getTestEnv({
            MOCK_LLM: 'true',
            MODEL: 'mock/default',
            ...env
          })
        })
        let stdout = ''
        let stderr = ''
        child.stdout.on('data', (d) => { stdout += d.toString() })
        child.stderr.on('data', (d) => { stderr += d.toString() })
        child.on('error', reject)
        child.on('close', (status) => resolve({ status, stdout, stderr }))
      })

      const okRes = await runHalCliAsync(['--config', configDir, 'notify', 'Deploy', 'finished', '-c', 'green', '-d', '5'], {
        HAL_SHELL_SOCKET: socketPath,
        HAL_SHELL_TOKEN: ''
      })
      expect(okRes.status).toBe(0)
      expect(JSON.parse(received[0])).toEqual({
        type: 'notify',
        message: 'Deploy finished',
        color: 'green',
        ttlMs: 5000
      })

      const clearRes = await runHalCliAsync(['--config', configDir, 'notify', '--clear'], {
        HAL_SHELL_SOCKET: socketPath,
        HAL_SHELL_TOKEN: ''
      })
      expect(clearRes.status).toBe(0)
      expect(JSON.parse(received[1])).toEqual({
        type: 'notify',
        message: ''
      })
    } finally {
      server.close()
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })
})
