import {
  describe,
  it,
  expect,
  vi
} from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { PassThrough } from 'stream'

import {
  getEffectiveConfig,
  getRemotesConfig,
  resolveRemoteTarget
} from '../../src/config'
import {
  AttachServer,
  attachToStream,
  bridgeSessionToStdio
} from '../../src/shell/attach'
import {
  attachToRemoteSession,
  buildSshArgs,
  listRemoteSessions,
  parseRemoteAttachSpec,
  runSshCommand,
  shellQuote,
  startRemoteDaemon
} from '../../src/shell/remote'
import { MemoryTerminalTransport } from '../../src/shell/transport'

function createFakeSshScript(dir: string, scriptBody: string): string {
  const scriptPath = path.join(dir, 'fake-ssh.sh')
  fs.writeFileSync(scriptPath, `#!/bin/bash\nset -euo pipefail\n${scriptBody}\n`, { mode: 0o755 })
  return scriptPath
}

describe('remote SSH daemon support', () => {
  describe('config remotes & target resolution', () => {
    it('normalizes configured remote profiles and expands home paths', () => {
      const remotes = getRemotesConfig({
        remotes: {
          prod: {
            host: 'prod.example.com',
            user: 'deploy',
            port: 2222,
            identity_file: '~/.ssh/id_ed25519',
            hal_bin: '~/.local/bin/hal',
            config: '/etc/hal',
            ssh_options: ['-o', 'ServerAliveInterval=30', '']
          },
          camel: {
            host: 'ops@box',
            user: 'ignored',
            port: '2200',
            identityFile: '~',
            halBin: '/usr/local/bin/hal',
            sshOptions: ['-J', 'bastion']
          },
          invalidPort: {
            host: 'plain-host',
            port: 99999
          },
          missingHost: {
            user: 'nobody'
          }
        }
      })

      expect(remotes.prod).toEqual({
        name: 'prod',
        host: 'deploy@prod.example.com',
        port: 2222,
        identityFile: path.join(os.homedir(), '.ssh/id_ed25519'),
        halBin: '~/.local/bin/hal',
        config: '/etc/hal',
        sshOptions: ['-o', 'ServerAliveInterval=30']
      })
      expect(remotes.camel).toEqual({
        name: 'camel',
        host: 'ops@box',
        port: 2200,
        identityFile: os.homedir(),
        halBin: '/usr/local/bin/hal',
        sshOptions: ['-J', 'bastion']
      })
      expect(remotes.invalidPort).toEqual({
        name: 'invalidPort',
        host: 'plain-host',
        halBin: 'hal',
        sshOptions: []
      })
      expect(remotes.missingHost).toBeUndefined()
    })

    it('resolves named profiles, ssh:// URLs, and raw destinations', () => {
      const config = {
        remotes: {
          dev: {
            host: 'alice@dev.local',
            port: 2222
          }
        }
      }

      expect(resolveRemoteTarget('dev', config)).toEqual({
        name: 'dev',
        host: 'alice@dev.local',
        port: 2222,
        halBin: 'hal',
        sshOptions: []
      })
      expect(resolveRemoteTarget('ssh://bob@10.0.0.5:2202', config)).toEqual({
        host: 'bob@10.0.0.5',
        port: 2202,
        halBin: 'hal',
        sshOptions: []
      })
      expect(resolveRemoteTarget('carol@example.org', config)).toEqual({
        host: 'carol@example.org',
        halBin: 'hal',
        sshOptions: []
      })
      expect(() => resolveRemoteTarget('   ', config)).toThrow('Remote target cannot be empty.')
      expect(() => resolveRemoteTarget('ssh://', config)).toThrow()
    })

    it('includes remotes in getEffectiveConfig', () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-remote-cfg-'))
      try {
        const cfgPath = path.join(tmpDir, 'config.yaml')
        fs.writeFileSync(cfgPath, 'remotes:\n  lab:\n    host: me@lab.local\n', 'utf8')
        const effective = getEffectiveConfig(cfgPath)
        expect(effective.remotes).toEqual({
          lab: {
            name: 'lab',
            host: 'me@lab.local',
            halBin: 'hal',
            sshOptions: []
          }
        })
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })
  })

  describe('SSH command building & target spec parsing', () => {
    it('quotes shell arguments safely and builds ssh args', () => {
      expect(shellQuote('hal')).toBe('hal')
      expect(shellQuote('my session')).toBe('\'my session\'')
      expect(shellQuote('a\'b')).toBe('\'a\'\\\'\'b\'')

      const args = buildSshArgs(
        {
          name: 'prod',
          host: 'deploy@prod.example.com',
          port: 2222,
          identityFile: '/keys/id_ed25519',
          halBin: '/opt/hal/bin/hal',
          config: '/srv/hal config',
          sshOptions: ['-o', 'BatchMode=yes']
        },
        ['bridge', 'work']
      )

      expect(args).toEqual([
        '-T',
        '-p', '2222',
        '-i', '/keys/id_ed25519',
        '-o', 'BatchMode=yes',
        '--',
        'deploy@prod.example.com',
        '/opt/hal/bin/hal --config \'/srv/hal config\' bridge work'
      ])

      const defaultBinArgs = buildSshArgs(
        {
          name: 'localhost',
          host: 'localhost',
          halBin: 'hal',
          sshOptions: []
        },
        ['sessions', '--json']
      )
      expect(defaultBinArgs).toEqual([
        '-T',
        '--',
        'localhost',
        'export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$HOME/.volta/bin:/opt/homebrew/bin:/home/linuxbrew/.linuxbrew/bin:/usr/local/bin:$PATH" && exec hal sessions --json'
      ])

      expect(() => buildSshArgs(
        { name: 'bad', host: '-oProxyCommand=evil', halBin: 'hal', sshOptions: [] },
        ['sessions']
      )).toThrow(/Invalid SSH host/)
    })

    it('parses local vs remote attach target specs unambiguously', () => {
      const remotes = getRemotesConfig({
        remotes: {
          prod: { host: 'deploy@prod.example.com' },
          shared: { host: 'deploy@shared.example.com' }
        }
      })

      expect(parseRemoteAttachSpec(undefined, undefined, undefined, remotes)).toEqual({})
      expect(parseRemoteAttachSpec('work', undefined, undefined, remotes)).toEqual({ sessionId: 'work' })
      expect(parseRemoteAttachSpec('user@host', undefined, undefined, remotes)).toEqual({ remoteTarget: 'user@host' })
      expect(parseRemoteAttachSpec('user@host:work', undefined, undefined, remotes)).toEqual({
        remoteTarget: 'user@host',
        sessionId: 'work'
      })
      expect(parseRemoteAttachSpec('prod:work', undefined, undefined, remotes)).toEqual({
        remoteTarget: 'prod',
        sessionId: 'work'
      })
      expect(parseRemoteAttachSpec('ssh://user@host:2222', undefined, undefined, remotes)).toEqual({
        remoteTarget: 'ssh://user@host:2222'
      })
      expect(parseRemoteAttachSpec('prod', undefined, undefined, remotes)).toEqual({ remoteTarget: 'prod' })
      expect(
        parseRemoteAttachSpec('shared', undefined, undefined, remotes, (id) => id === 'shared')
      ).toEqual({ sessionId: 'shared' })
      expect(parseRemoteAttachSpec('user@host', 'work', undefined, remotes)).toEqual({
        remoteTarget: 'user@host',
        sessionId: 'work'
      })
      expect(parseRemoteAttachSpec('work', undefined, 'prod', remotes)).toEqual({
        remoteTarget: 'prod',
        sessionId: 'work'
      })
      expect(parseRemoteAttachSpec(undefined, undefined, 'prod', remotes)).toEqual({
        remoteTarget: 'prod'
      })
    })
  })

  describe('stream attach and stdio bridge', () => {
    it('bridges stdio streams transparently to a local AttachServer socket', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-bridge-test-'))
      const socketPath = path.join(tmpDir, 'attach.sock')
      const receivedInput: string[] = []
      let server: AttachServer | null = null

      try {
        server = new AttachServer(socketPath, {
          onClientAttach: (client) => {
            client.setRawMode(true)
            client.resumeInput()
            client.write('BRIDGE_WELCOME')
            client.onData((data) => {
              receivedInput.push(data)
              client.write(`ECHO:${data}`)
            })
          },
          onClientDetach: () => {}
        })
        await server.start()

        const clientToBridge = new PassThrough()
        const bridgeToClient = new PassThrough()
        const bridgePromise = bridgeSessionToStdio(socketPath, clientToBridge, bridgeToClient)

        const transport = new MemoryTerminalTransport({ cols: 100, rows: 30 })
        const attachPromise = attachToStream(
          {
            input: bridgeToClient,
            output: clientToBridge,
            close: () => {
              clientToBridge.end()
            }
          },
          transport
        )

        await new Promise((resolve) => setTimeout(resolve, 40))
        expect(transport.getOutput()).toContain('BRIDGE_WELCOME')
        expect(transport.isRaw).toBe(true)
        expect(transport.inputResumed).toBe(true)

        transport.emitData('ping')
        await new Promise((resolve) => setTimeout(resolve, 40))
        expect(receivedInput).toEqual(['ping'])
        expect(transport.getOutput()).toContain('ECHO:ping')

        transport.emitData('\x1d')
        const result = await attachPromise
        await bridgePromise

        expect(result.detached).toBe(true)
      } finally {
        server?.close(0)
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })
  })

  describe('SSH remote operations via mock ssh binary', () => {
    it('lists remote sessions, starts a remote daemon, and reports errors cleanly', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-remote-ssh-'))
      try {
        const listSsh = createFakeSshScript(tmpDir, [
          'echo \'[{"id":"work","active":true,"tabs":2,"cwd":"/srv/app"}]\''
        ].join('\n'))
        const sessions = await listRemoteSessions(
          { host: 'user@remote', halBin: 'hal', sshOptions: [] },
          { sshBin: listSsh }
        )
        expect(sessions).toEqual([{ id: 'work', active: true, tabs: 2, cwd: '/srv/app' }])

        const emptySsh = createFakeSshScript(tmpDir, 'exit 0')
        expect(await listRemoteSessions(
          { host: 'user@remote', halBin: 'hal', sshOptions: [] },
          { sshBin: emptySsh }
        )).toEqual([])

        const badListSsh = createFakeSshScript(tmpDir, 'echo \'{"not":"array"}\'')
        await expect(listRemoteSessions(
          { host: 'user@remote', halBin: 'hal', sshOptions: [] },
          { sshBin: badListSsh }
        )).rejects.toThrow('Unexpected response')

        const startSsh = createFakeSshScript(tmpDir, 'echo \'{"id":"remote-1"}\'')
        const started = await startRemoteDaemon(
          { host: 'user@remote', halBin: 'hal', sshOptions: [] },
          { session: 'remote-1', restore: true, sshBin: startSsh }
        )
        expect(started).toEqual({ id: 'remote-1' })

        const badStartSsh = createFakeSshScript(tmpDir, 'echo \'{}\'')
        await expect(startRemoteDaemon(
          { host: 'user@remote', halBin: 'hal', sshOptions: [] },
          { sshBin: badStartSsh }
        )).rejects.toThrow('Unexpected response')

        const failSsh = createFakeSshScript(tmpDir, 'echo "Permission denied" >&2; exit 255')
        await expect(runSshCommand(
          { host: 'user@remote', halBin: 'hal', sshOptions: [] },
          ['ls'],
          { sshBin: failSsh }
        )).rejects.toThrow('Permission denied')

        await expect(runSshCommand(
          { host: 'user@remote', halBin: 'hal', sshOptions: [] },
          ['ls'],
          { sshBin: path.join(tmpDir, 'nonexistent-ssh-bin') }
        )).rejects.toThrow('Failed to launch ssh')
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })

    it('attaches over SSH bridge to a session and propagates remote attach failures', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-remote-attach-'))
      const socketPath = path.join(tmpDir, 'attach.sock')
      let server: AttachServer | null = null

      try {
        server = new AttachServer(socketPath, {
          onClientAttach: (client) => {
            client.setRawMode(true)
            client.resumeInput()
            client.write('REMOTE_HELLO')
            client.onData((data) => {
              if (data === 'bye') {
                client.sendExit(0)
              } else {
                client.write(`REMOTE_ECHO:${data}`)
              }
            })
          },
          onClientDetach: () => {}
        })
        await server.start()

        const bridgeScript = path.join(tmpDir, 'bridge.mjs')
        fs.writeFileSync(
          bridgeScript,
          [
            'import net from "net"',
            `const sock = net.createConnection(${JSON.stringify(socketPath)})`,
            'process.stdin.pipe(sock)',
            'sock.pipe(process.stdout)',
            'sock.on("close", () => process.exit(0))'
          ].join('\n'),
          'utf8'
        )
        const sshBridge = createFakeSshScript(tmpDir, `exec "${process.execPath}" "${bridgeScript}"`)

        const transport = new MemoryTerminalTransport({ cols: 90, rows: 25 })
        const attachPromise = attachToRemoteSession(
          { host: 'user@remote', halBin: 'hal', sshOptions: [] },
          'work',
          transport,
          { sshBin: sshBridge }
        )

        await Promise.race([
          attachPromise.then(() => { throw new Error('attachPromise resolved early') }),
          vi.waitFor(() => {
            expect(transport.getOutput()).toContain('REMOTE_HELLO')
          }, { timeout: 3000 })
        ])

        transport.emitData('hi')
        await vi.waitFor(() => {
          expect(transport.getOutput()).toContain('REMOTE_ECHO:hi')
        }, { timeout: 3000 })

        transport.emitData('\x1d')
        const detachResult = await attachPromise
        expect(detachResult.detached).toBe(true)

        const failSsh = createFakeSshScript(tmpDir, 'exec 0<&-; echo "No active attachable Hal session" >&2; exit 1')
        const failTransport = new MemoryTerminalTransport()
        await expect(attachToRemoteSession(
          { host: 'user@remote', halBin: 'hal', sshOptions: [] },
          'missing',
          failTransport,
          { sshBin: failSsh }
        )).rejects.toThrow('No active attachable Hal session')
      } finally {
        server?.close(0)
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })
  })
})
