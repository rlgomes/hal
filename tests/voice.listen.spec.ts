import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach
} from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { EventEmitter } from 'events'
import { PassThrough } from 'stream'
import type { spawn, spawnSync } from 'child_process'
import {
  STT_SAMPLE_RATE,
  DcBlocker,
  UtteranceDetector,
  computeRms,
  pcm16ToFloat32,
  resolveRecorderCommand,
  startAudioRecorder
} from '../src/voice/recorder'
import {
  WhisperTranscriber,
  cleanTranscript,
  extractWakeWordCommand
} from '../src/voice/transcriber'
import { VoiceDaemon } from '../src/voice/daemon'
import { VoiceClient } from '../src/voice/client'
import { Command } from 'commander'
import {
  handleVoiceListen,
  handleVoiceStatus,
  handleVoiceTranscribe,
  registerVoiceCommands
} from '../src/voice/cli'
import { VoiceEvent } from '../src/voice/types'
import { getVoiceConfig } from '../src/config'

function makePcmBuffer(amplitude: number, sampleCount: number): Buffer {
  const buf = Buffer.alloc(sampleCount * 2)
  const intVal = Math.max(-32768, Math.min(32767, Math.round(amplitude * 32767)))
  for (let i = 0; i < sampleCount; i++) {
    buf.writeInt16LE(intVal, i * 2)
  }
  return buf
}

function makeSinePcmBuffer(amplitude: number, sampleCount: number, freqHz = 440, dcOffset = 0): Buffer {
  const buf = Buffer.alloc(sampleCount * 2)
  for (let i = 0; i < sampleCount; i++) {
    const sample = dcOffset + amplitude * Math.sin((2 * Math.PI * freqHz * i) / STT_SAMPLE_RATE)
    const intVal = Math.max(-32768, Math.min(32767, Math.round(sample * 32767)))
    buf.writeInt16LE(intVal, i * 2)
  }
  return buf
}

describe('voice listening (STT & wake word)', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-voice-listen-'))
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('resolves voice listening config defaults and snake_case overrides', () => {
    const defaults = getVoiceConfig({})
    expect(defaults.listenEnabled).toBe(false)
    expect(defaults.wakeWord).toBe('hal')
    expect(defaults.sttModel).toBe('onnx-community/whisper-tiny.en')
    expect(defaults.silenceMs).toBe(550)
    expect(defaults.speechThreshold).toBe(0.015)

    const custom = getVoiceConfig({
      voice: {
        listen_enabled: true,
        wake_word: 'ok computer',
        stt_model: 'onnx-community/whisper-base.en',
        silence_ms: 1200,
        speech_threshold: 0.02
      }
    })
    expect(custom.listenEnabled).toBe(true)
    expect(custom.wakeWord).toBe('ok computer')
    expect(custom.sttModel).toBe('onnx-community/whisper-base.en')
    expect(custom.silenceMs).toBe(1200)
    expect(custom.speechThreshold).toBe(0.02)
  })

  it('converts PCM16 to Float32, computes RMS, and detects utterances with pre-roll and muting', () => {
    expect(computeRms(new Float32Array(0))).toBe(0)
    const loudBuf = makePcmBuffer(0.5, 1600)
    const loud = pcm16ToFloat32(loudBuf)
    expect(loud.length).toBe(1600)
    expect(computeRms(loud)).toBeCloseTo(0.5, 2)

    const silence = new Float32Array(1600) // 100ms at 16kHz
    const detector = new UtteranceDetector({
      sampleRate: STT_SAMPLE_RATE,
      speechThreshold: 0.05,
      silenceMs: 200,
      minSpeechMs: 150,
      maxDurationMs: 500,
      preRollMs: 100
    })

    // Pre-roll silence chunks
    expect(detector.push(silence)).toBeNull()
    expect(detector.push(silence)).toBeNull()

    // Speech chunks (200ms)
    expect(detector.push(loud)).toBeNull()
    expect(detector.push(loud)).toBeNull()

    // Trailing silence triggers utterance flush
    expect(detector.push(silence)).toBeNull()
    const utterance = detector.push(silence)
    expect(utterance).not.toBeNull()
    expect(utterance!.length).toBeGreaterThanOrEqual(4800)

    // Short spike below minSpeechMs is discarded
    expect(detector.push(loud)).toBeNull()
    expect(detector.push(silence)).toBeNull()
    expect(detector.push(silence)).toBeNull()

    // Max duration forces flush
    expect(detector.push(loud)).toBeNull()
    expect(detector.push(loud)).toBeNull()
    expect(detector.push(loud)).toBeNull()
    expect(detector.push(loud)).toBeNull()
    const maxFlush = detector.push(loud)
    expect(maxFlush).not.toBeNull()

    // Muted detector ignores incoming audio
    detector.setMuted(true)
    expect(detector.push(loud)).toBeNull()
    expect(detector.flush()).toBeNull()
    detector.setMuted(false)
  })

  it('resolves platform recorder commands and streams audio into UtteranceDetector', () => {
    const mockWhich = (available: string[]): typeof spawnSync => {
      return ((_cmd: string, args: string[]) => ({
        status: available.includes(args[0]) ? 0 : 1
      })) as unknown as typeof spawnSync
    }

    expect(resolveRecorderCommand('darwin', mockWhich(['rec'])).command).toBe('rec')
    expect(resolveRecorderCommand('darwin', mockWhich(['ffmpeg'])).command).toBe('ffmpeg')
    expect(() => resolveRecorderCommand('darwin', mockWhich([]))).toThrow('No microphone recording tool found on macOS')

    expect(resolveRecorderCommand('linux', mockWhich(['arecord'])).command).toBe('arecord')
    expect(resolveRecorderCommand('linux', mockWhich(['ffmpeg'])).command).toBe('ffmpeg')
    expect(() => resolveRecorderCommand('linux', mockWhich([]))).toThrow('No microphone recording tool found on Linux')
    expect(() => resolveRecorderCommand('win32', mockWhich([]))).toThrow('not supported')

    const fakeStdout = new PassThrough()
    const fakeChild = Object.assign(new EventEmitter(), {
      stdout: fakeStdout,
      stderr: new PassThrough(),
      kill: vi.fn()
    })
    const utterances: Float32Array[] = []
    const errors: Error[] = []

    const handle = startAudioRecorder({
      platform: 'darwin',
      silenceMs: 100,
      minSpeechMs: 100,
      speechThreshold: 0.05,
      spawnSyncFn: mockWhich(['ffmpeg']),
      spawnFn: (() => fakeChild) as unknown as typeof spawn,
      onUtterance: (u) => utterances.push(u),
      onError: (e) => errors.push(e)
    })

    // Feed odd-length chunk to exercise leftoverByte handling (with DC offset on silence & speech)
    const speech = makeSinePcmBuffer(0.4, 2400, 440, -0.25)
    const dcSilence = makePcmBuffer(-0.25, 2400)
    fakeStdout.write(dcSilence) // settle DC blocker
    fakeStdout.write(speech.subarray(0, 1001))
    fakeStdout.write(speech.subarray(1001))
    fakeStdout.write(dcSilence) // silence with -0.25 DC bias still flushes utterance
    expect(utterances).toHaveLength(1)

    // Verify DcBlocker strips constant DC bias while preserving AC voice signal
    const blocker = new DcBlocker()
    blocker.process(pcm16ToFloat32(makePcmBuffer(-0.25, 4000)))
    const settled = blocker.process(pcm16ToFloat32(makePcmBuffer(-0.25, 2000)))
    expect(computeRms(settled)).toBeLessThan(0.001)
    const tone = blocker.process(pcm16ToFloat32(makeSinePcmBuffer(0.3, 2000, 440, -0.25)))
    expect(computeRms(tone)).toBeGreaterThan(0.18)
    blocker.reset()

    handle.setMuted(true)
    fakeChild.emit('error', new Error('mic unplugged'))
    expect(errors).toHaveLength(1)

    handle.stop()
    handle.stop() // idempotent
    expect(fakeChild.kill).toHaveBeenCalledTimes(1)
  })

  it('cleans Whisper transcripts, extracts wake-word commands, and caches WhisperTranscriber', async () => {
    expect(cleanTranscript('[BLANK_AUDIO]')).toBe('')
    expect(cleanTranscript('  (music) ...  ')).toBe('')
    expect(cleanTranscript('Hey Hal, [cough] list my files')).toBe('Hey Hal, list my files')

    expect(extractWakeWordCommand('')).toEqual({
      matched: false,
      command: ''
    })

    expect(extractWakeWordCommand('Hal, update my packages')).toEqual({
      matched: true,
      command: 'update my packages'
    })
    expect(extractWakeWordCommand('Hey Hal, update my packages')).toEqual({
      matched: true,
      command: 'update my packages'
    })
    expect(extractWakeWordCommand('Hall check disk space')).toEqual({
      matched: true,
      command: 'check disk space'
    })
    expect(extractWakeWordCommand('Hal.')).toEqual({
      matched: true,
      command: ''
    })
    expect(extractWakeWordCommand('just talking normally')).toEqual({
      matched: false,
      command: ''
    })
    expect(extractWakeWordCommand('Ok computer, run tests', 'ok computer')).toEqual({
      matched: true,
      command: 'run tests'
    })

    const loader = vi.fn()
      .mockRejectedValueOnce(new Error('transient load error'))
      .mockResolvedValueOnce(async () => ({ text: 'Hey Hal, check status' }))
    const transcriber = new WhisperTranscriber('onnx-community/whisper-tiny.en', loader)
    expect(transcriber.getModel()).toBe('onnx-community/whisper-tiny.en')
    expect(transcriber.isLoaded()).toBe(false)

    await expect(transcriber.transcribe(new Float32Array(160))).rejects.toThrow('transient load error')
    expect(transcriber.isLoaded()).toBe(false)

    const text = await transcriber.transcribe(new Float32Array(160))
    expect(text).toBe('Hey Hal, check status')
    expect(transcriber.isLoaded()).toBe(true)

    // Array output from pipeline
    const arrayTranscriber = new WhisperTranscriber('custom-model', async () => async () => [{ text: 'hello' }, { text: 'world' }])
    expect(await arrayTranscriber.transcribe(new Float32Array(160))).toBe('hello world')
  })

  it('streams wake-word commands from VoiceDaemon to subscribed VoiceClient', async () => {
    const socketPath = path.join(tmpDir, 'voice.sock')
    const pidPath = path.join(tmpDir, 'voice.pid')
    let emitUtterance: ((samples: Float32Array) => void) | null = null
    let emitRecorderError: ((err: Error) => void) | null = null
    const stopSpy = vi.fn()
    const muteSpy = vi.fn()

    const transcripts = [
      'random background chatter',
      'Hey Hal, check disk space',
      'Hey Hal',
      'list running containers'
    ]
    let transcriptIdx = 0
    const mockTranscriber = new WhisperTranscriber('mock-whisper', async () => async () => ({
      text: transcripts[transcriptIdx++] || ''
    }))

    const daemon = new VoiceDaemon(socketPath, pidPath, undefined, {
      transcriber: mockTranscriber,
      recorderFactory: (opts) => {
        emitUtterance = opts.onUtterance
        emitRecorderError = opts.onError || null
        return {
          command: 'mock-rec',
          setMuted: muteSpy,
          stop: stopSpy
        }
      }
    })

    await daemon.start()
    const client = new VoiceClient(socketPath, pidPath)
    const receivedEvents: VoiceEvent[] = []
    const unsubscribe = client.subscribe((evt) => receivedEvents.push(evt))

    try {
      // Wait briefly for subscription socket to connect
      await new Promise((r) => setTimeout(r, 40))

      const startRes = await client.startListening({ wakeWord: 'hey hal', silenceMs: 500, speechThreshold: 0.02 })
      expect(startRes.success).toBe(true)
      expect(startRes.data?.isListening).toBe(true)

      // Calling startListening again while already active stays healthy
      const startAgain = await client.startListening({ wakeWord: 'hey hal' })
      expect(startAgain.success).toBe(true)

      // Feed 4 utterances: chatter (ignored), one-shot wake+command, wake-only (arms), follow-up command
      emitUtterance!(new Float32Array(1600))
      emitUtterance!(new Float32Array(1600))
      emitUtterance!(new Float32Array(1600))
      emitUtterance!(new Float32Array(1600))

      await new Promise((r) => setTimeout(r, 120))
      emitRecorderError!(new Error('temporary audio glitch'))
      await new Promise((r) => setTimeout(r, 40))

      const commands = receivedEvents.filter(e => e.type === 'voice_command')
      const wakes = receivedEvents.filter(e => e.type === 'wake_word_detected')
      const errs = receivedEvents.filter(e => e.type === 'listen_error')

      expect(commands).toHaveLength(2)
      expect(commands[0]).toMatchObject({ type: 'voice_command', command: 'check disk space' })
      expect(commands[1]).toMatchObject({ type: 'voice_command', command: 'list running containers' })
      expect(wakes).toHaveLength(1)
      expect(errs).toHaveLength(1)

      const status = await client.getStatus()
      expect(status.utteranceCount).toBe(4)
      expect(status.lastTranscript).toBe('list running containers')
      expect(status.lastListenError).toBe('temporary audio glitch')

      // CLI status & listen handlers
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
      try {
        await handleVoiceStatus(client)
        await handleVoiceListen({ stop: true }, client)
        await handleVoiceListen({ wakeWord: 'hey hal' }, client)
        const logs = logSpy.mock.calls.flat().join('\n')
        expect(logs).toContain('STT Model Loaded')
        expect(logs).toContain('Wake Word')
        expect(logs).toContain('Utterances Heard')
        expect(logs).toContain('Last Transcript')
        expect(logs).toContain('Last Listen Error')
        expect(logs).toContain('Stopped Hal voice listening')
        expect(logs).toContain('Hal is now listening for "hey hal"')
      } finally {
        logSpy.mockRestore()
      }

      const stopRes = await client.stopListening()
      expect(stopRes.success).toBe(true)
      expect(stopSpy).toHaveBeenCalled()
    } finally {
      unsubscribe()
      daemon.shutdown()
    }

    // Client stopListening when daemon is not running & subscribe error handler
    const offlineClient = new VoiceClient(path.join(tmpDir, 'missing.sock'), path.join(tmpDir, 'missing.pid'))
    expect((await offlineClient.stopListening()).success).toBe(true)
    const subErrPromise = new Promise<Error>((resolve) => {
      const unsub = offlineClient.subscribe(() => {}, (err) => {
        unsub()
        resolve(err)
      })
    })
    expect(await subErrPromise).toBeInstanceOf(Error)

    // CLI listen error handling & commander wiring
    const failingClient = {
      startListening: vi.fn().mockResolvedValue({ id: '1', success: false, error: 'mic failed' }),
      stopListening: vi.fn().mockResolvedValue({ id: '2', success: false, error: 'stop failed' })
    } as unknown as VoiceClient
    await expect(handleVoiceListen({}, failingClient)).rejects.toThrow('mic failed')
    await expect(handleVoiceListen({ stop: true }, failingClient)).rejects.toThrow('stop failed')

    const program = new Command()
    const voiceCmd = registerVoiceCommands(program)
    expect(voiceCmd.commands.map(c => c.name())).toContain('listen')
  })

  it('reports unexpected audio recorder exit with stderr details via onError', () => {
    const child = new EventEmitter() as unknown as ReturnType<typeof spawn>
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const errors: Error[] = []

    Object.assign(child, { stdout, stderr, kill: vi.fn() })

    const handle = startAudioRecorder({
      platform: 'linux',
      spawnSyncFn: ((_cmd: string, args: string[]) => ({
        status: args[0] === 'arecord' ? 0 : 1
      })) as unknown as typeof spawnSync,
      spawnFn: (() => child) as unknown as typeof spawn,
      onUtterance: () => {},
      onError: (err) => errors.push(err)
    })

    stderr.write('arecord: audio open error: Device or resource busy\n')
    child.emit('exit', 1, null)

    expect(errors).toHaveLength(1)
    expect(errors[0].message).toContain('arecord')
    expect(errors[0].message).toContain('Device or resource busy')

    handle.stop()
  })

  it('captures a single command without requiring a wake word when once is true', async () => {
    const socketPath = path.join(tmpDir, 'voice-once.sock')
    const pidPath = path.join(tmpDir, 'voice-once.pid')
    let emitUtterance: ((samples: Float32Array) => void) | null = null
    let pendingFlush: Float32Array | null = null
    const stopSpy = vi.fn()
    const mockTranscriber = new WhisperTranscriber('mock-whisper', async () => async () => ({
      text: 'what is the weather today'
    }))

    const daemon = new VoiceDaemon(socketPath, pidPath, undefined, {
      transcriber: mockTranscriber,
      recorderFactory: (opts) => {
        emitUtterance = opts.onUtterance
        return {
          command: 'mock-rec',
          flush: () => {
            const out = pendingFlush
            pendingFlush = null
            return out
          },
          setMuted: vi.fn(),
          stop: stopSpy
        }
      }
    })

    await daemon.start()
    const client = new VoiceClient(socketPath, pidPath)
    const receivedEvents: VoiceEvent[] = []
    const unsubscribe = client.subscribe((evt) => receivedEvents.push(evt))

    try {
      await new Promise((r) => setTimeout(r, 40))
      const res = await client.startListening({ once: true })
      expect(res.success).toBe(true)

      emitUtterance!(new Float32Array(1600))
      await new Promise((r) => setTimeout(r, 80))

      const commands = receivedEvents.filter(e => e.type === 'voice_command')
      expect(commands).toHaveLength(1)
      expect(commands[0]).toMatchObject({ type: 'voice_command', command: 'what is the weather today' })
      expect(stopSpy).toHaveBeenCalled()
      expect((await client.getStatus()).isListening).toBe(false)

      // Also verify clicking stop mid-utterance flushes buffered speech and delivers voice_command
      const res2 = await client.startListening({ once: true })
      expect(res2.success).toBe(true)
      pendingFlush = new Float32Array(1600)
      await client.stopListening()
      await new Promise((r) => setTimeout(r, 80))
      const commandsAfterFlush = receivedEvents.filter(e => e.type === 'voice_command')
      expect(commandsAfterFlush).toHaveLength(2)
    } finally {
      unsubscribe()
      daemon.shutdown()
    }
  })

  it('streams live transcriptions with audio duration and STT latency in handleVoiceTranscribe', async () => {
    let emitUtterance: ((samples: Float32Array) => void) | null = null
    const stopSpy = vi.fn()
    const outputs = ['testing one two three', '[BLANK_AUDIO]']
    let idx = 0
    const mockTranscriber = new WhisperTranscriber('mock-whisper', async () => async () => ({
      text: outputs[idx++] || ''
    }))
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    try {
      await handleVoiceTranscribe({
        model: 'mock-whisper',
        silenceMs: 400,
        threshold: 0.02,
        transcriber: mockTranscriber,
        recorderFactory: (opts) => {
          emitUtterance = opts.onUtterance
          return {
            command: 'mock-arecord',
            setMuted: vi.fn(),
            stop: stopSpy
          }
        },
        waitForStop: async (stop) => {
          emitUtterance!(new Float32Array(16000))
          emitUtterance!(new Float32Array(8000))
          await new Promise((r) => setTimeout(r, 40))
          stop()
        }
      })

      const logs = logSpy.mock.calls.flat().join('\n')
      expect(logs).toContain('STT model ready in')
      expect(logs).toContain('Listening via mock-arecord')
      expect(logs).toContain('audio 1.0s')
      expect(logs).toContain('testing one two three')
      expect(logs).toContain('<no speech>')
      expect(stopSpy).toHaveBeenCalledTimes(1)
    } finally {
      logSpy.mockRestore()
    }
  })

  it('handles SIGINT stop, recorder errors, transcription errors, and daemon STT failures', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const stopSpy = vi.fn()
    let emitUtterance: ((samples: Float32Array) => void) | null = null
    let emitRecErr: ((err: Error) => void) | null = null
    const failingTranscriber = new WhisperTranscriber('mock-err', async () => async () => {
      throw new Error('decode failed')
    })

    try {
      const runPromise = handleVoiceTranscribe({
        transcriber: failingTranscriber,
        recorderFactory: (opts) => {
          emitUtterance = opts.onUtterance
          emitRecErr = opts.onError || null
          return {
            command: 'mock-rec',
            setMuted: vi.fn(),
            stop: stopSpy
          }
        }
      })

      await new Promise((r) => setTimeout(r, 40))
      emitUtterance!(new Float32Array(8000))
      emitRecErr!(new Error('mic disconnected'))
      await new Promise((r) => setTimeout(r, 40))
      process.emit('SIGINT', 'SIGINT')
      await runPromise

      const errLogs = errSpy.mock.calls.flat().join('\n')
      expect(errLogs).toContain('Transcription error: decode failed')
      expect(errLogs).toContain('Recorder error: mic disconnected')
      expect(stopSpy).toHaveBeenCalledTimes(1)
    } finally {
      errSpy.mockRestore()
      logSpy.mockRestore()
    }

    // Exercise VoiceDaemon STT preload failure & transcription error reporting + recorder flush & stderr cap
    const socketPath = path.join(tmpDir, 'voice-err.sock')
    const pidPath = path.join(tmpDir, 'voice-err.pid')
    let daemonEmitUtterance: ((samples: Float32Array) => void) | null = null
    const preloadFailTranscriber = new WhisperTranscriber('mock-preload-fail', async () => {
      throw new Error('onnx preload failed')
    })

    const daemon = new VoiceDaemon(socketPath, pidPath, undefined, {
      transcriber: preloadFailTranscriber,
      recorderFactory: (opts) => {
        daemonEmitUtterance = opts.onUtterance
        return {
          command: 'mock-rec',
          setMuted: vi.fn(),
          stop: vi.fn()
        }
      }
    })

    await daemon.start()
    const client = new VoiceClient(socketPath, pidPath)
    const receivedEvents: VoiceEvent[] = []
    const unsubscribe = client.subscribe((evt) => receivedEvents.push(evt))

    try {
      await new Promise((r) => setTimeout(r, 40))
      await client.startListening({ wakeWord: 'hal' })
      daemonEmitUtterance!(new Float32Array(1600))
      await new Promise((r) => setTimeout(r, 80))

      const listenErrors = receivedEvents.filter(e => e.type === 'listen_error')
      expect(listenErrors.length).toBeGreaterThanOrEqual(1)
      expect((await client.getStatus()).lastListenError).toContain('onnx preload failed')
    } finally {
      unsubscribe()
      daemon.shutdown()
    }

    // Exercise startAudioRecorder flush() and stderr truncation (> 2000 chars)
    const fakeStdout = new PassThrough()
    const fakeStderr = new PassThrough()
    const fakeChild = Object.assign(new EventEmitter(), {
      stdout: fakeStdout,
      stderr: fakeStderr,
      kill: vi.fn()
    })
    const recErrors: Error[] = []
    const recHandle = startAudioRecorder({
      platform: 'linux',
      minSpeechMs: 50,
      silenceMs: 500,
      speechThreshold: 0.05,
      spawnSyncFn: ((_cmd: string, args: string[]) => ({
        status: args[0] === 'arecord' ? 0 : 1
      })) as unknown as typeof spawnSync,
      spawnFn: (() => fakeChild) as unknown as typeof spawn,
      onUtterance: () => {},
      onError: (e) => recErrors.push(e)
    })

    fakeStdout.write(makeSinePcmBuffer(0.4, 2400))
    const flushed = recHandle.flush?.()
    expect(flushed).not.toBeNull()
    fakeStderr.write('x'.repeat(2500))
    fakeChild.emit('exit', 1, null)
    expect(recErrors).toHaveLength(1)
    recHandle.stop()
  })
})
