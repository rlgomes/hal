import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  vi
} from 'vitest'
import * as path from 'path'
import * as os from 'os'
import * as fs from 'fs'
import * as net from 'net'
import { spawn, spawnSync } from 'child_process'
import { EventEmitter } from 'events'
import { Command } from 'commander'
import {
  cleanTextForSpeech,
  VoiceDaemon,
  runVoiceDaemon
} from '../src/voice/daemon'
import { VoiceClient } from '../src/voice/client'
import { playAudioFile, resolveLinuxAudioCommand } from '../src/voice/player'
import {
  handleVoiceStart,
  handleVoiceStop,
  handleVoiceStatus,
  handleVoiceSpeak,
  handleVoiceDaemon,
  registerVoiceCommands
} from '../src/voice/cli'
import {
  buildVoiceTimingRows,
  formatVoiceDaemonLogLine,
  formatVoiceSpeakTimings,
  logVoiceSpeakTimings
} from '../src/voice/debug'
import { getVoiceTools } from '../src/tools/voice'
import { getVoiceConfig } from '../src/config'
import { executeBrainStream } from '../src/executor'
import { BrainResponse } from '../src/brain'

vi.mock('kokoro-js', () => ({
  KokoroTTS: {
    from_pretrained: vi.fn().mockResolvedValue({
      generate: vi.fn().mockResolvedValue({
        save: vi.fn().mockResolvedValue(undefined)
      })
    })
  }
}))

describe('Voice Service & Tools', () => {
  const testDir = path.join(os.tmpdir(), `hal-voice-test-${Date.now()}`)
  const testSocket = path.join(testDir, 'test-voice.sock')
  const testPid = path.join(testDir, 'test-voice.pid')
  const originalHalConfig = process.env.HAL_CONFIG
  let daemon: VoiceDaemon | null = null
  let client: VoiceClient | null = null

  beforeAll(async () => {
    fs.mkdirSync(testDir, { recursive: true })
    process.env.HAL_CONFIG = testDir
    daemon = new VoiceDaemon(testSocket, testPid)
    await daemon.start()
    client = new VoiceClient(testSocket, testPid)
  })

  afterAll(() => {
    if (originalHalConfig !== undefined) {
      process.env.HAL_CONFIG = originalHalConfig
    } else {
      delete process.env.HAL_CONFIG
    }
    if (daemon) {
      daemon.shutdown()
    }
    if (fs.existsSync(testDir)) {
      try {
        fs.rmSync(testDir, { recursive: true, force: true })
      } catch {
        // ignore
      }
    }
  })

  describe('cleanTextForSpeech', () => {
    it('strips ANSI color escape codes', () => {
      const input = '\x1b[32mHello\x1b[0m \x1b[1mWorld\x1b[0m'
      expect(cleanTextForSpeech(input)).toBe('Hello World')
    })

    it('omits markdown code blocks and keeps surrounding text', () => {
      const input = 'Here is the output:\n```bash\nnpm install kokoro-js\n```\nAll done!'
      expect(cleanTextForSpeech(input)).toBe('Here is the output: code block omitted All done!')
    })

    it('cleans inline code and urls', () => {
      const input = 'Run `git status` at https://github.com'
      expect(cleanTextForSpeech(input)).toBe('Run git status at link')
    })

    it('handles whitespace-only text', () => {
      expect(cleanTextForSpeech('   \n  \t  ')).toBe('')
    })
  })

  describe('VoiceConfig', () => {
    it('resolves default voice configuration with speakResponses false', () => {
      const config = getVoiceConfig({})
      expect(config.enabled).toBe(true)
      expect(config.speakResponses).toBe(false)
      expect(config.defaultVoice).toBe('bm_george')
      expect(config.speed).toBe(1.0)
    })

    it('enables speakResponses when set in config', () => {
      const config1 = getVoiceConfig({ voice: { speak_responses: true } })
      expect(config1.speakResponses).toBe(true)

      const config2 = getVoiceConfig({ voice: { speakResponses: true } })
      expect(config2.speakResponses).toBe(true)
    })

    it('respects custom voice and speed', () => {
      const config = getVoiceConfig({
        voice: {
          defaultVoice: 'am_michael',
          speed: 1.2
        }
      })
      expect(config.defaultVoice).toBe('am_michael')
      expect(config.speed).toBe(1.2)
    })
  })

  describe('Audio Player', () => {
    it('resolves Linux audio command with fallback to aplay', () => {
      const mockSpawnSyncSuccess = () => ({
        status: 0
      } as unknown as ReturnType<typeof spawnSync>)
      expect(resolveLinuxAudioCommand(mockSpawnSyncSuccess as unknown as typeof spawnSync)).toBe('paplay')

      const mockSpawnSyncFail = () => ({
        status: 1
      } as unknown as ReturnType<typeof spawnSync>)
      expect(resolveLinuxAudioCommand(mockSpawnSyncFail as unknown as typeof spawnSync)).toBe('aplay')

      const mockSpawnSyncThrow = () => {
        throw new Error('which error')
      }
      expect(resolveLinuxAudioCommand(mockSpawnSyncThrow as unknown as typeof spawnSync)).toBe('aplay')
    })

    it('plays audio file on linux platform', async () => {
      const tempFile = path.join(testDir, 'test-linux-audio.wav')
      fs.writeFileSync(tempFile, 'dummy audio data')

      const mockSpawn = () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const ee = new EventEmitter() as any
        ee.pid = 12345
        ee.killed = false
        ee.kill = vi.fn()
        setTimeout(() => ee.emit('close', 0), 10)
        return ee
      }

      const mockSpawnSync = () => ({
        status: 0
      } as unknown as ReturnType<typeof spawnSync>)

      const handle = playAudioFile(
        tempFile,
        mockSpawn as unknown as typeof spawn,
        mockSpawnSync as unknown as typeof spawnSync,
        'linux'
      )
      await handle.promise
      expect(fs.existsSync(tempFile)).toBe(false)
    })

    it('plays audio file successfully and cleans up file on completion', async () => {
      const tempFile = path.join(testDir, 'test-audio.wav')
      fs.writeFileSync(tempFile, 'dummy audio data')

      const mockSpawn = () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const ee = new EventEmitter() as any
        ee.pid = 12345
        ee.killed = false
        ee.kill = vi.fn()
        setTimeout(() => ee.emit('close', 0), 10)
        return ee
      }

      const handle = playAudioFile(tempFile, mockSpawn as unknown as typeof spawn)
      await handle.promise
      expect(fs.existsSync(tempFile)).toBe(false)
    })

    it('handles playback error event', async () => {
      const tempFile = path.join(testDir, 'test-err.wav')
      fs.writeFileSync(tempFile, 'data')

      const mockSpawn = () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const ee = new EventEmitter() as any
        ee.pid = 12345
        setTimeout(() => ee.emit('error', new Error('Command failed')), 10)
        return ee
      }

      const handle = playAudioFile(tempFile, mockSpawn as unknown as typeof spawn)
      await expect(handle.promise).rejects.toThrow('Failed to start audio playback command')
      if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile)
    })

    it('handles non-zero exit code', async () => {
      const tempFile = path.join(testDir, 'test-nonzero.wav')
      fs.writeFileSync(tempFile, 'data')

      const mockSpawn = () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const ee = new EventEmitter() as any
        ee.pid = 12345
        setTimeout(() => ee.emit('close', 1), 10)
        return ee
      }

      const handle = playAudioFile(tempFile, mockSpawn as unknown as typeof spawn)
      await expect(handle.promise).rejects.toThrow('exited with code 1')
      if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile)
    })

    it('stops playback when stop() is called', () => {
      const tempFile = path.join(testDir, 'test-stop.wav')
      fs.writeFileSync(tempFile, 'data')

      let killed = false
      const mockSpawn = () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const ee = new EventEmitter() as any
        ee.pid = 12345
        ee.killed = false
        ee.kill = vi.fn(() => { killed = true })
        return ee
      }

      const handle = playAudioFile(tempFile, mockSpawn as unknown as typeof spawn)
      handle.stop()
      expect(killed).toBe(true)
      expect(fs.existsSync(tempFile)).toBe(false)
    })
  })

  describe('VoiceTools', () => {
    it('exports speak and stop_speaking tools', () => {
      const tools = getVoiceTools()
      expect(tools.length).toBe(2)

      const names = tools.map((t) => t.name)
      expect(names).toContain('speak')
      expect(names).toContain('stop_speaking')
    })

    it('invokes speak tool successfully', async () => {
      const tools = getVoiceTools()
      const speakTool = tools.find((t) => t.name === 'speak')
      expect(speakTool).toBeDefined()

      const speakSpy = vi.spyOn(VoiceClient.prototype, 'speak').mockResolvedValue({
        id: 'test',
        success: true
      })

      const res = await speakTool!.invoke({ text: 'Testing speak tool' })
      expect(res).toBe('Spoke: "Testing speak tool"')
      expect(speakSpy).toHaveBeenCalledWith('Testing speak tool', { voice: undefined, interrupt: undefined })
      speakSpy.mockRestore()
    })

    it('throws error when speak tool fails', async () => {
      const tools = getVoiceTools()
      const speakTool = tools.find((t) => t.name === 'speak')
      expect(speakTool).toBeDefined()

      const speakSpy = vi.spyOn(VoiceClient.prototype, 'speak').mockResolvedValue({
        id: 'test',
        success: false,
        error: 'Synthesis error'
      })

      await expect(speakTool!.invoke({ text: 'Error test' })).rejects.toThrow('Synthesis error')
      speakSpy.mockRestore()
    })

    it('invokes stop_speaking tool successfully', async () => {
      const tools = getVoiceTools()
      const stopTool = tools.find((t) => t.name === 'stop_speaking')
      expect(stopTool).toBeDefined()

      const result = await stopTool!.invoke({})
      expect(result).toBe('Audio playback stopped.')
    })
  })

  describe('VoiceDaemon & VoiceClient IPC', () => {
    it('reports daemon status correctly via client', async () => {
      if (!client) throw new Error('Client not initialized')
      const status = await client.getStatus()

      expect(status.running).toBe(true)
      expect(status.pid).toBe(process.pid)
      expect(status.defaultVoice).toBe('bm_george')
      expect(status.isSpeaking).toBe(false)
      expect(status.queueLength).toBe(0)
    })

    it('handles stop command gracefully', async () => {
      if (!client) throw new Error('Client not initialized')
      const res = await client.stop()
      expect(res.success).toBe(true)
    })

    it('handles speak requests via queue with mocked synthesis', async () => {
      if (!daemon || !client) throw new Error('Not initialized')

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const d = daemon as any
      const mockAudio = {
        save: vi.fn().mockResolvedValue(undefined)
      }
      d.ttsInstance = {
        generate: vi.fn().mockResolvedValue(mockAudio)
      }
      d.spawnFn = () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const ee = new EventEmitter() as any
        ee.pid = 12345
        ee.killed = false
        setTimeout(() => ee.emit('close', 0), 10)
        return ee
      }

      const res = await client.speak('Hello from Hal test', { voice: 'bm_george' })
      expect(res.success).toBe(true)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((res.data as any).spoken).toBe('Hello from Hal test')
    })

    it('handles speak requests with empty text', async () => {
      if (!client) throw new Error('Not initialized')
      const res = await client.speak('   ')
      expect(res.success).toBe(true)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((res.data as any).skipped).toBe(true)
    })

    it('handles speak synthesis failure gracefully', async () => {
      if (!daemon || !client) throw new Error('Not initialized')

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const d = daemon as any
      d.ttsInstance = {
        generate: vi.fn().mockRejectedValue(new Error('Model failure'))
      }

      const res = await client.speak('Will fail')
      expect(res.success).toBe(false)
      expect(res.error).toBe('Model failure')
    })

    it('handles unsupported actions in daemon', async () => {
      if (!daemon) throw new Error('Daemon not initialized')

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const res = await (daemon as any).handleRequest({
        id: '123',
        action: 'listen'
      })
      expect(res.success).toBe(false)
      expect(res.error).toContain('not yet supported')

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const stopListenRes = await (daemon as any).handleRequest({
        id: '124',
        action: 'stop_listening'
      })
      expect(stopListenRes.success).toBe(true)

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const unknownRes = await (daemon as any).handleRequest({
        id: '125',
        action: 'unsupported_test'
      })
      expect(unknownRes.success).toBe(false)
      expect(unknownRes.error).toContain('Unknown action')
    })

    it('ensureModelLoaded loads model when ttsInstance is null', async () => {
      const freshDaemon = new VoiceDaemon(path.join(testDir, 'fresh.sock'), path.join(testDir, 'fresh.pid'))
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const d = freshDaemon as any
      expect(d.ttsInstance).toBeNull()
      await d.ensureModelLoaded()
      expect(d.ttsInstance).toBeDefined()
      // Calling again returns immediately
      await d.ensureModelLoaded()
      freshDaemon.shutdown()
    })

    it('stopSpeaking stops active playback handle', () => {
      if (!daemon) throw new Error('Not initialized')
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const d = daemon as any
      const stopMock = vi.fn()
      d.currentPlayback = { stop: stopMock, promise: Promise.resolve() }
      daemon.stopSpeaking()
      expect(stopMock).toHaveBeenCalled()
      expect(d.currentPlayback).toBeNull()
    })

    it('stopSpeaking cancels pending items in queue', () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const d = daemon as any
      const resolveMock = vi.fn()
      d.queue.push({
        id: 'q1',
        payload: { text: 'pending' },
        resolve: resolveMock,
        reject: vi.fn()
      })
      daemon!.stopSpeaking()
      expect(resolveMock).toHaveBeenCalledWith(expect.objectContaining({
        id: 'q1',
        data: { cancelled: true }
      }))
    })

    it('handles speak action with interrupt flag in daemon', async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const d = daemon as any
      const stopSpy = vi.spyOn(d, 'stopSpeaking')
      const res = await d.handleRequest({
        id: 'int-1',
        action: 'speak',
        payload: { text: '', interrupt: true }
      })
      expect(stopSpy).toHaveBeenCalled()
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((res.data as any).skipped).toBe(true)
      stopSpy.mockRestore()
    })

    it('handles shutdown action in daemon', async () => {
      const sdSocket = path.join(testDir, 'shutdown.sock')
      const sdPid = path.join(testDir, 'shutdown.pid')
      const sdDaemon = new VoiceDaemon(sdSocket, sdPid)
      await sdDaemon.start()

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const res = await (sdDaemon as any).handleRequest({
        id: 'sd-1',
        action: 'shutdown'
      })
      expect(res.success).toBe(true)
      await new Promise((r) => setTimeout(r, 50))
      expect(sdDaemon.getStatus().running).toBe(false)
    })

    it('handles malformed JSON from client connection', async () => {
      const socket = net.createConnection(testSocket)
      await new Promise<void>((resolve) => socket.once('connect', resolve))

      const dataPromise = new Promise<string>((resolve) => {
        socket.once('data', (d) => resolve(d.toString()))
      })

      socket.write('invalid-json\n')
      const responseText = await dataPromise
      const parsed = JSON.parse(responseText)
      expect(parsed.success).toBe(false)
      expect(parsed.id).toBe('error')
      socket.destroy()
    })

    it('shutdown unlinks socket and pid files', () => {
      const shutdownSock = path.join(testDir, 'shutdown-unlink.sock')
      const shutdownPid = path.join(testDir, 'shutdown-unlink.pid')
      fs.writeFileSync(shutdownSock, '')
      fs.writeFileSync(shutdownPid, '')

      const d = new VoiceDaemon(shutdownSock, shutdownPid)
      d.shutdown()
      expect(fs.existsSync(shutdownSock)).toBe(false)
      expect(fs.existsSync(shutdownPid)).toBe(false)
    })
  })

  describe('VoiceClient methods', () => {
    it('isDaemonRunning returns false when socket does not exist', async () => {
      const nonExistentClient = new VoiceClient('/tmp/non-existent-hal.sock')
      const running = await nonExistentClient.isDaemonRunning()
      expect(running).toBe(false)
    })

    it('isDaemonRunning returns false when socket file exists but refuses connection', async () => {
      const deadSocket = path.join(testDir, 'dead.sock')
      fs.writeFileSync(deadSocket, '')
      const deadClient = new VoiceClient(deadSocket)
      const running = await deadClient.isDaemonRunning()
      expect(running).toBe(false)
      if (fs.existsSync(deadSocket)) fs.unlinkSync(deadSocket)
    })

    it('ensureDaemonRunning calls startDaemon when not running', async () => {
      const offlineClient = new VoiceClient(testSocket, testPid)
      vi.spyOn(offlineClient, 'isDaemonRunning').mockResolvedValue(false)
      const startSpy = vi.spyOn(offlineClient, 'startDaemon').mockResolvedValue(undefined)

      await offlineClient.ensureDaemonRunning()
      expect(startSpy).toHaveBeenCalled()
    })

    it('ensureDaemonRunning does not call startDaemon when already running', async () => {
      if (!client) throw new Error('Not initialized')
      const startSpy = vi.spyOn(client, 'startDaemon')
      await client.ensureDaemonRunning()
      expect(startSpy).not.toHaveBeenCalled()
      startSpy.mockRestore()
    })

    it('startDaemon returns immediately if already running', async () => {
      if (!client) throw new Error('Not initialized')
      const isRunningSpy = vi.spyOn(client, 'isDaemonRunning').mockResolvedValue(true)
      await client.startDaemon()
      expect(isRunningSpy).toHaveBeenCalled()
      isRunningSpy.mockRestore()
    })

    it('stop returns success when daemon is not running', async () => {
      const offlineClient = new VoiceClient('/tmp/offline.sock')
      const res = await offlineClient.stop()
      expect(res.success).toBe(true)
    })

    it('getStatus returns stopped status when daemon is not running', async () => {
      const offlineClient = new VoiceClient('/tmp/offline.sock')
      const status = await offlineClient.getStatus()
      expect(status.running).toBe(false)
      expect(status.pid).toBe(0)
    })

    it('stopDaemon returns immediately when daemon is not running', async () => {
      const offlineClient = new VoiceClient('/tmp/offline.sock')
      await expect(offlineClient.stopDaemon()).resolves.toBeUndefined()
    })

    it('stopDaemon falls back to killing PID when shutdown request times out', async () => {
      const dummyPidPath = path.join(testDir, 'kill-test.pid')
      fs.writeFileSync(dummyPidPath, '999999')
      const mockClient = new VoiceClient(testSocket, dummyPidPath)

      vi.spyOn(mockClient, 'isDaemonRunning').mockResolvedValue(true)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(mockClient as any, 'sendRequest').mockRejectedValue(new Error('Timeout'))
      const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)

      await mockClient.stopDaemon()
      expect(killSpy).toHaveBeenCalledWith(999999, 'SIGTERM')
      killSpy.mockRestore()
    })

    it('sendRequest rejects on request timeout', async () => {
      const dummyServer = net.createServer(() => {})
      const dummySocket = path.join(testDir, 'timeout.sock')
      await new Promise<void>((resolve) => dummyServer.listen(dummySocket, resolve))

      const timeoutClient = new VoiceClient(dummySocket)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await expect((timeoutClient as any).sendRequest({ id: 'to', action: 'never' }, 50)).rejects.toThrow('timed out')

      dummyServer.close()
      if (fs.existsSync(dummySocket)) fs.unlinkSync(dummySocket)
    })

    it('startDaemon spawns process when not running', async () => {
      const mockSpawn = vi.fn().mockReturnValue({ unref: vi.fn() })
      const clientWithSpawn = new VoiceClient(testSocket, testPid, mockSpawn as unknown as typeof spawn)
      let runningCheck = 0
      vi.spyOn(clientWithSpawn, 'isDaemonRunning').mockImplementation(async () => {
        runningCheck++
        return runningCheck > 1
      })

      await clientWithSpawn.startDaemon(1000)
      expect(mockSpawn).toHaveBeenCalled()
    })

    it('startDaemon throws on timeout', async () => {
      const mockSpawn = vi.fn().mockReturnValue({ unref: vi.fn() })
      const clientWithSpawn = new VoiceClient(testSocket, testPid, mockSpawn as unknown as typeof spawn)
      vi.spyOn(clientWithSpawn, 'isDaemonRunning').mockResolvedValue(false)

      await expect(clientWithSpawn.startDaemon(50)).rejects.toThrow('Timed out')
    })

    it('getStatus throws when daemon response has error', async () => {
      const errClient = new VoiceClient(testSocket, testPid)
      vi.spyOn(errClient, 'isDaemonRunning').mockResolvedValue(true)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(errClient as any, 'sendRequest').mockResolvedValue({ id: '1', success: false, error: 'Status failure' })

      await expect(errClient.getStatus()).rejects.toThrow('Status failure')
    })

    it('sendRequest rejects on socket error and close', async () => {
      const dummySocket = path.join(testDir, 'err.sock')
      const dummyServer = net.createServer((sock) => {
        sock.on('error', () => {})
        sock.destroy(new Error('Socket failed'))
      })
      await new Promise<void>((resolve) => dummyServer.listen(dummySocket, resolve))

      const errClient = new VoiceClient(dummySocket)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await expect((errClient as any).sendRequest({ id: '1', action: 'status' })).rejects.toThrow()

      dummyServer.close()
      if (fs.existsSync(dummySocket)) fs.unlinkSync(dummySocket)
    })

    it('sendRequest rejects on socket close before response', async () => {
      const closeSocket = path.join(testDir, 'close.sock')
      const closeServer = net.createServer((sock) => {
        sock.on('error', () => {})
        sock.end()
      })
      await new Promise<void>((resolve) => closeServer.listen(closeSocket, resolve))

      const closeClient = new VoiceClient(closeSocket)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await expect((closeClient as any).sendRequest({ id: '1', action: 'status' })).rejects.toThrow('Connection closed before response received')

      closeServer.close()
      if (fs.existsSync(closeSocket)) fs.unlinkSync(closeSocket)
    })

    it('sendRequest rejects on malformed response JSON from server', async () => {
      const badJsonSocket = path.join(testDir, 'badjson.sock')
      const badServer = net.createServer((sock) => {
        sock.write('not-valid-json\n')
      })
      await new Promise<void>((resolve) => badServer.listen(badJsonSocket, resolve))

      const badClient = new VoiceClient(badJsonSocket)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await expect((badClient as any).sendRequest({ id: '1', action: 'status' })).rejects.toThrow()

      badServer.close()
      if (fs.existsSync(badJsonSocket)) fs.unlinkSync(badJsonSocket)
    })

    it('startDaemon handles TypeScript binary path', async () => {
      const mockSpawn = vi.fn().mockReturnValue({ unref: vi.fn() })
      const clientWithTs = new VoiceClient(testSocket, testPid, mockSpawn as unknown as typeof spawn)
      vi.spyOn(clientWithTs, 'isDaemonRunning').mockResolvedValueOnce(false).mockResolvedValueOnce(true)

      await clientWithTs.startDaemon(1000, 'index.ts')
      expect(mockSpawn).toHaveBeenCalledWith(
        process.execPath,
        expect.arrayContaining(['--loader', 'ts-node/esm']),
        expect.any(Object)
      )
    })

    it('startDaemon handles non-ts binary path fallback', async () => {
      const mockSpawn = vi.fn().mockReturnValue({ unref: vi.fn() })
      const clientWithFallback = new VoiceClient(testSocket, testPid, mockSpawn as unknown as typeof spawn)
      vi.spyOn(clientWithFallback, 'isDaemonRunning').mockResolvedValueOnce(false).mockResolvedValueOnce(true)

      await clientWithFallback.startDaemon(1000, '')
      expect(mockSpawn).toHaveBeenCalled()
    })
  })

  describe('Voice CLI commands', () => {
    it('handleVoiceStart reports already running when daemon is active', async () => {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
      const mockClient = {
        isDaemonRunning: vi.fn().mockResolvedValue(true),
        startDaemon: vi.fn()
      } as unknown as VoiceClient

      await handleVoiceStart(mockClient)
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('already running'))
      logSpy.mockRestore()
    })

    it('handleVoiceStart starts daemon when offline', async () => {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
      const mockClient = {
        isDaemonRunning: vi.fn().mockResolvedValue(false),
        startDaemon: vi.fn().mockResolvedValue(undefined)
      } as unknown as VoiceClient

      await handleVoiceStart(mockClient)
      expect(mockClient.startDaemon).toHaveBeenCalled()
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('started successfully'))
      logSpy.mockRestore()
    })

    it('handleVoiceStop reports not running when offline', async () => {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
      const mockClient = {
        isDaemonRunning: vi.fn().mockResolvedValue(false),
        stopDaemon: vi.fn()
      } as unknown as VoiceClient

      await handleVoiceStop(mockClient)
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('not running'))
      logSpy.mockRestore()
    })

    it('handleVoiceStop stops daemon when running', async () => {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
      const mockClient = {
        isDaemonRunning: vi.fn().mockResolvedValue(true),
        stopDaemon: vi.fn().mockResolvedValue(undefined)
      } as unknown as VoiceClient

      await handleVoiceStop(mockClient)
      expect(mockClient.stopDaemon).toHaveBeenCalled()
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('stopped'))
      logSpy.mockRestore()
    })

    it('handleVoiceStatus reports not running when offline', async () => {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
      const mockClient = {
        isDaemonRunning: vi.fn().mockResolvedValue(false),
        getStatus: vi.fn()
      } as unknown as VoiceClient

      await handleVoiceStatus(mockClient)
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('not running'))
      logSpy.mockRestore()
    })

    it('handleVoiceStatus prints status details when running', async () => {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
      const mockClient = {
        isDaemonRunning: vi.fn().mockResolvedValue(true),
        getStatus: vi.fn().mockResolvedValue({
          running: true,
          pid: 1234,
          modelLoaded: true,
          isSpeaking: false,
          isListening: false,
          defaultVoice: 'bm_george',
          queueLength: 0
        })
      } as unknown as VoiceClient

      await handleVoiceStatus(mockClient)
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Hal Voice Daemon Status:'))
      logSpy.mockRestore()
    })

    it('handleVoiceSpeak speaks text successfully', async () => {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
      const mockClient = {
        ensureDaemonRunning: vi.fn().mockResolvedValue(undefined),
        speak: vi.fn().mockResolvedValue({ success: true })
      } as unknown as VoiceClient

      await handleVoiceSpeak(['Hello', 'world'], { voice: 'bm_george' }, mockClient)
      expect(mockClient.speak).toHaveBeenCalledWith('Hello world', { voice: 'bm_george', interrupt: undefined })
      logSpy.mockRestore()
    })

    it('handleVoiceSpeak throws error when speech fails', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const mockClient = {
        ensureDaemonRunning: vi.fn().mockResolvedValue(undefined),
        speak: vi.fn().mockResolvedValue({ success: false, error: 'Voice error' })
      } as unknown as VoiceClient

      await expect(handleVoiceSpeak(['Error text'], {}, mockClient)).rejects.toThrow('Voice error')
    })

    it('handleVoiceDaemon invokes runVoiceDaemon', async () => {
      const startSpy = vi.spyOn(VoiceDaemon.prototype, 'start').mockResolvedValue(undefined)
      await handleVoiceDaemon({ foreground: false })
      expect(startSpy).toHaveBeenCalled()
      startSpy.mockRestore()
    })

    it('registerVoiceCommands registers subcommands on commander program', () => {
      const prog = new Command()
      const voiceCmd = registerVoiceCommands(prog)
      expect(voiceCmd.name()).toBe('voice')
      const subcmds = voiceCmd.commands.map((c) => c.name())
      expect(subcmds).toContain('start')
      expect(subcmds).toContain('stop')
      expect(subcmds).toContain('status')
      expect(subcmds).toContain('speak')
      expect(subcmds).toContain('daemon')
    })

    it('executes commander action callbacks', async () => {
      const prog = new Command()
      registerVoiceCommands(prog)

      const startSpy = vi.spyOn(VoiceClient.prototype, 'startDaemon').mockResolvedValue(undefined)
      vi.spyOn(VoiceClient.prototype, 'isDaemonRunning').mockResolvedValue(false)
      await prog.parseAsync(['node', 'hal', 'voice', 'start'])
      expect(startSpy).toHaveBeenCalled()

      vi.spyOn(VoiceClient.prototype, 'isDaemonRunning').mockResolvedValue(true)
      const stopSpy = vi.spyOn(VoiceClient.prototype, 'stopDaemon').mockResolvedValue(undefined)
      await prog.parseAsync(['node', 'hal', 'voice', 'stop'])
      expect(stopSpy).toHaveBeenCalled()

      const statusSpy = vi.spyOn(VoiceClient.prototype, 'getStatus').mockResolvedValue({
        running: true,
        pid: 1,
        modelLoaded: true,
        isSpeaking: false,
        isListening: false,
        defaultVoice: 'bm_george',
        queueLength: 0
      })
      await prog.parseAsync(['node', 'hal', 'voice', 'status'])
      expect(statusSpy).toHaveBeenCalled()

      const speakSpy = vi.spyOn(VoiceClient.prototype, 'speak').mockResolvedValue({ success: true })
      await prog.parseAsync(['node', 'hal', 'voice', 'speak', 'hello'])
      expect(speakSpy).toHaveBeenCalled()

      // Error branch for speak action callback
      speakSpy.mockResolvedValueOnce({ success: false, error: 'Speak failed' })
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      await prog.parseAsync(['node', 'hal', 'voice', 'speak', 'hello'])
      expect(process.exitCode).toBe(1)
      process.exitCode = 0
      errSpy.mockRestore()

      const daemonSpy = vi.spyOn(VoiceDaemon.prototype, 'start').mockResolvedValue(undefined)
      await prog.parseAsync(['node', 'hal', 'voice', 'daemon'])
      expect(daemonSpy).toHaveBeenCalled()

      startSpy.mockRestore()
      stopSpy.mockRestore()
      statusSpy.mockRestore()
      speakSpy.mockRestore()
      daemonSpy.mockRestore()
    })
  })

  describe('runVoiceDaemon', () => {
    it('starts daemon cleaning up stale socket file if present', async () => {
      const staleSocket = path.join(testDir, 'stale.sock')
      const stalePid = path.join(testDir, 'stale.pid')
      fs.writeFileSync(staleSocket, '')
      fs.writeFileSync(stalePid, '')

      const staleDaemon = new VoiceDaemon(staleSocket, stalePid)
      await staleDaemon.start()
      expect(fs.existsSync(stalePid)).toBe(true)
      staleDaemon.shutdown()
    })
    it('runs daemon in foreground logging pid', async () => {
      const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
      const startSpy = vi.spyOn(VoiceDaemon.prototype, 'start').mockResolvedValue(undefined)

      await runVoiceDaemon({ foreground: true })
      expect(stdoutSpy).toHaveBeenCalledWith(expect.stringContaining('Hal Voice Daemon started on PID'))

      startSpy.mockRestore()
      stdoutSpy.mockRestore()
    })
  })

  describe('Automatic Voice Response Execution', () => {
    it('does not voice response when speakResponses is false', async () => {
      async function* mockStream(): AsyncGenerator<BrainResponse> {
        yield { type: 'content', value: 'Hello there, Dave.' }
      }

      const speakSpy = vi.spyOn(VoiceClient.prototype, 'speak').mockResolvedValue({ id: '1', success: true })

      await executeBrainStream(mockStream(), {
        interactive: false,
        voice: { speakResponses: false }
      })

      expect(speakSpy).not.toHaveBeenCalled()
      speakSpy.mockRestore()
    })

    it('voices response when speakResponses is true and interactive', async () => {
      async function* mockStream(): AsyncGenerator<BrainResponse> {
        yield { type: 'content', value: 'I am completely operational.' }
      }

      const speakSpy = vi.spyOn(VoiceClient.prototype, 'speak').mockResolvedValue({ id: '2', success: true })

      await executeBrainStream(mockStream(), {
        interactive: true,
        voice: { speakResponses: true, defaultVoice: 'bm_george' }
      })

      expect(speakSpy).toHaveBeenCalledWith(
        'I am completely operational.',
        expect.objectContaining({ voice: 'bm_george' })
      )
      speakSpy.mockRestore()
    })
  })

  describe('Voice Debug & Timing Breakdown', () => {
    it('captures audio player timings and command name', async () => {
      const tempFile = path.join(testDir, 'test-timings.wav')
      const mockSpawn = () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const ee = new EventEmitter() as any
        ee.pid = 12345
        ee.killed = false
        ee.kill = vi.fn()
        setTimeout(() => ee.emit('close', 0), 15)
        return ee
      }
      const mockSpawnSync = () => ({
        status: 0
      } as unknown as ReturnType<typeof spawnSync>)

      fs.writeFileSync(tempFile, 'dummy audio data')
      const handle = playAudioFile(
        tempFile,
        mockSpawn as unknown as typeof spawn,
        mockSpawnSync as unknown as typeof spawnSync,
        'linux'
      )
      await handle.promise

      expect(handle.command).toBe('paplay')
      expect(handle.timings.command).toBe('paplay')
      expect(handle.timings.resolveCommandMs).toBeGreaterThanOrEqual(0)
      expect(handle.timings.spawnMs).toBeGreaterThanOrEqual(0)
      expect(handle.timings.playbackMs).toBeGreaterThanOrEqual(0)
      expect(handle.timings.totalMs).toBeGreaterThanOrEqual(handle.timings.playbackMs)
    })

    it('returns full daemon and client timing breakdown on speak', async () => {
      const timingSocket = path.join(testDir, 'timing-voice.sock')
      const timingPid = path.join(testDir, 'timing-voice.pid')
      const timingLog = path.join(testDir, 'timing-voice.log')
      const mockSpawn = () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const ee = new EventEmitter() as any
        ee.pid = 54321
        ee.killed = false
        ee.kill = vi.fn()
        setTimeout(() => ee.emit('close', 0), 10)
        return ee
      }
      const timingDaemon = new VoiceDaemon(
        timingSocket,
        timingPid,
        mockSpawn as unknown as typeof spawn,
        { debug: true, logFilePath: timingLog }
      )
      const timingClient = new VoiceClient(timingSocket, timingPid)
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

      await timingDaemon.start()

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const d = timingDaemon as any
      d.ttsInstance = {
        generate: vi.fn().mockResolvedValue({
          audio: new Float32Array(24000),
          sampling_rate: 24000,
          save: vi.fn().mockImplementation(async (filePath: string) => {
            fs.writeFileSync(filePath, 'RIFFxxxxWAVE')
          })
        })
      }

      const res = await timingClient.speak('Timing test sentence', {
        voice: 'bm_george',
        debug: true
      })

      expect(res.success).toBe(true)
      expect(res.timings).toBeDefined()
      expect(res.timings?.queueWaitMs).toBeGreaterThanOrEqual(0)
      expect(res.timings?.queueDepthOnEnqueue).toBe(0)
      expect(res.timings?.textCleanMs).toBeGreaterThanOrEqual(0)
      expect(res.timings?.rawTextLength).toBe('Timing test sentence'.length)
      expect(res.timings?.cleanTextLength).toBe('Timing test sentence'.length)
      expect(res.timings?.modelAlreadyLoaded).toBe(true)
      expect(res.timings?.modelLoadMs).toBe(0)
      expect(res.timings?.voice).toBe('bm_george')
      expect(res.timings?.synthesisMs).toBeGreaterThanOrEqual(0)
      expect(res.timings?.audioSampleRate).toBe(24000)
      expect(res.timings?.audioDurationMs).toBe(1000)
      expect(res.timings?.audioSaveMs).toBeGreaterThanOrEqual(0)
      expect(res.timings?.audioBytes).toBe(12)
      expect(res.timings?.playbackResolveCmdMs).toBeGreaterThanOrEqual(0)
      expect(res.timings?.playbackSpawnMs).toBeGreaterThanOrEqual(0)
      expect(res.timings?.playbackMs).toBeGreaterThanOrEqual(0)
      expect(res.timings?.daemonTotalMs).toBeGreaterThanOrEqual(0)

      expect(res.clientTimings).toBeDefined()
      expect(res.clientTimings?.daemonWasRunning).toBe(true)
      expect(res.clientTimings?.daemonCheckMs).toBeGreaterThanOrEqual(0)
      expect(res.clientTimings?.daemonStartMs).toBe(0)
      expect(res.clientTimings?.socketConnectMs).toBeGreaterThanOrEqual(0)
      expect(res.clientTimings?.ipcRoundTripMs).toBeGreaterThanOrEqual(0)
      expect(res.clientTimings?.ipcOverheadMs).toBeGreaterThanOrEqual(0)
      expect(res.clientTimings?.totalClientMs).toBeGreaterThanOrEqual(0)

      const status = await timingClient.getStatus()
      expect(status.lastSpeakTimings).toBeDefined()
      expect(status.lastSpeakTimings?.voice).toBe('bm_george')

      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Timing Breakdown'))
      expect(fs.existsSync(timingLog)).toBe(true)
      const logContents = fs.readFileSync(timingLog, 'utf-8')
      expect(logContents).toContain('[VOICE-DAEMON]')
      expect(logContents).toContain('Speak request completed')

      logSpy.mockRestore()
      timingDaemon.shutdown()
    })

    it('records cold model load timings when ttsInstance is initially null', async () => {
      const coldSocket = path.join(testDir, 'cold-voice.sock')
      const coldPid = path.join(testDir, 'cold-voice.pid')
      const mockSpawn = () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const ee = new EventEmitter() as any
        ee.pid = 54322
        ee.killed = false
        ee.kill = vi.fn()
        setTimeout(() => ee.emit('close', 0), 5)
        return ee
      }
      const coldDaemon = new VoiceDaemon(coldSocket, coldPid, mockSpawn as unknown as typeof spawn)
      const coldClient = new VoiceClient(coldSocket, coldPid)

      await coldDaemon.start()

      const res = await coldClient.speak('Cold load test')
      expect(res.success).toBe(true)
      expect(res.timings?.modelAlreadyLoaded).toBe(false)
      expect(res.timings?.modelLoadMs).toBeGreaterThanOrEqual(0)
      expect(res.timings?.modelImportMs).toBeGreaterThanOrEqual(0)
      expect(res.timings?.modelInitMs).toBeGreaterThanOrEqual(0)

      const res2 = await coldClient.speak('Warm load test')
      expect(res2.success).toBe(true)
      expect(res2.timings?.modelAlreadyLoaded).toBe(true)
      expect(res2.timings?.modelLoadMs).toBe(0)

      coldDaemon.shutdown()
    })

    it('formats timing rows and breakdown output for cold, skipped, cancelled, and failed responses', () => {
      const coldResponse = {
        id: 'fmt-1',
        success: true,
        data: { spoken: 'hello' },
        clientTimings: {
          daemonWasRunning: false,
          daemonCheckMs: 1.5,
          daemonStartMs: 420.5,
          daemonSpawnMs: 10.2,
          daemonReadyWaitMs: 410.3,
          daemonReadyPolls: 2,
          socketConnectMs: 0.8,
          ipcRoundTripMs: 1500,
          ipcOverheadMs: 5,
          totalClientMs: 1922
        },
        timings: {
          queueWaitMs: 0.2,
          queueDepthOnEnqueue: 0,
          textCleanMs: 0.1,
          rawTextLength: 10,
          cleanTextLength: 5,
          modelAlreadyLoaded: false,
          modelLoadMs: 800,
          modelImportMs: 100,
          modelInitMs: 700,
          synthesisMs: 250,
          voice: 'bm_george',
          audioDurationMs: 500,
          audioSampleRate: 24000,
          audioSaveMs: 2.5,
          audioBytes: 24044,
          playbackResolveCmdMs: 3.1,
          playbackSpawnMs: 1.2,
          playbackMs: 438,
          playerCommand: 'paplay',
          daemonTotalMs: 1495
        }
      }
      const rows = buildVoiceTimingRows(coldResponse.clientTimings, coldResponse.timings)
      const formatted = formatVoiceSpeakTimings(coldResponse)
      const failedFormatted = formatVoiceSpeakTimings({
        id: 'fmt-2',
        success: false,
        error: 'Synthesis boom',
        timings: { queueWaitMs: 0, queueDepthOnEnqueue: 0, daemonTotalMs: 12 }
      })
      const skippedFormatted = formatVoiceSpeakTimings({
        id: 'fmt-3',
        success: true,
        data: { skipped: true },
        timings: { queueWaitMs: 0, queueDepthOnEnqueue: 0, daemonTotalMs: 1 }
      })
      const cancelledFormatted = formatVoiceSpeakTimings({
        id: 'fmt-4',
        success: true,
        data: { cancelled: true },
        timings: { queueWaitMs: 5, queueDepthOnEnqueue: 1, daemonTotalMs: 5 }
      })
      const daemonLine = formatVoiceDaemonLogLine('Test event', { id: 'abc', ms: 12.5, skipped: undefined })

      expect(rows.some((r) => r.label === 'Client: daemon start')).toBe(true)
      expect(rows.some((r) => r.label === 'Daemon: model load')).toBe(true)
      expect(rows.some((r) => r.label === 'Daemon: TTS synthesis')).toBe(true)
      expect(formatted).toContain('cold: import 100.00ms, init 700.00ms')
      expect(formatted).toContain('0.50x RT')
      expect(formatted).toContain('paplay')
      expect(formatted).toContain('24044 bytes')
      expect(failedFormatted).toContain('failed (Synthesis boom)')
      expect(skippedFormatted).toContain('skipped (empty text)')
      expect(cancelledFormatted).toContain('cancelled')
      expect(daemonLine).toContain('[VOICE-DAEMON] Test event id="abc" ms=12.5')
      expect(daemonLine).not.toContain('skipped')
    })

    it('does not log timings when debug is disabled', () => {
      const originalDebug = process.env.DEBUG
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

      delete process.env.DEBUG
      logVoiceSpeakTimings({
        id: 'no-log',
        success: true,
        timings: { queueWaitMs: 0, queueDepthOnEnqueue: 0, daemonTotalMs: 10 }
      })

      expect(logSpy).not.toHaveBeenCalled()

      if (originalDebug !== undefined) {
        process.env.DEBUG = originalDebug
      }
      logSpy.mockRestore()
    })

    it('prints lastSpeakTimings in handleVoiceStatus when debug is enabled', async () => {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
      const mockClient = {
        isDaemonRunning: vi.fn().mockResolvedValue(true),
        getStatus: vi.fn().mockResolvedValue({
          running: true,
          pid: 1234,
          modelLoaded: true,
          isSpeaking: false,
          isListening: false,
          defaultVoice: 'bm_george',
          queueLength: 0,
          lastSpeakTimings: {
            queueWaitMs: 0.1,
            queueDepthOnEnqueue: 0,
            synthesisMs: 120,
            playbackMs: 400,
            daemonTotalMs: 525
          }
        })
      } as unknown as VoiceClient

      await handleVoiceStatus(mockClient, { debug: true })
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Timing Breakdown'))
      logSpy.mockRestore()
    })

    it('forwards debug option in handleVoiceSpeak when specified', async () => {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
      const mockClient = {
        ensureDaemonRunning: vi.fn().mockResolvedValue(undefined),
        speak: vi.fn().mockResolvedValue({ success: true })
      } as unknown as VoiceClient

      await handleVoiceSpeak(['Debug', 'speech'], { voice: 'bm_george', debug: true }, mockClient)
      expect(mockClient.ensureDaemonRunning).toHaveBeenCalledWith({ debug: true })
      expect(mockClient.speak).toHaveBeenCalledWith('Debug speech', {
        voice: 'bm_george',
        interrupt: undefined,
        debug: true
      })
      logSpy.mockRestore()
    })
  })
})
