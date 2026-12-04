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
    expect(defaults.wakeWord).toBe('hey hal')
    expect(defaults.sttModel).toBe('onnx-community/whisper-tiny.en')
    expect(defaults.silenceMs).toBe(900)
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

    // Feed odd-length chunk to exercise leftoverByte handling
    const speech = makePcmBuffer(0.4, 2400)
    fakeStdout.write(speech.subarray(0, 1001))
    fakeStdout.write(speech.subarray(1001))
    fakeStdout.write(Buffer.alloc(3200)) // 100ms silence
    expect(utterances).toHaveLength(1)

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

    expect(extractWakeWordCommand('Hey Hal, update my packages')).toEqual({
      matched: true,
      command: 'update my packages'
    })
    expect(extractWakeWordCommand('Hey hall check disk space')).toEqual({
      matched: true,
      command: 'check disk space'
    })
    expect(extractWakeWordCommand('Hey Hal.')).toEqual({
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
      emitRecorderError!(new Error('temporary audio glitch'))

      await new Promise((r) => setTimeout(r, 120))

      const commands = receivedEvents.filter(e => e.type === 'voice_command')
      const wakes = receivedEvents.filter(e => e.type === 'wake_word_detected')
      const errs = receivedEvents.filter(e => e.type === 'listen_error')

      expect(commands).toHaveLength(2)
      expect(commands[0]).toMatchObject({ type: 'voice_command', command: 'check disk space' })
      expect(commands[1]).toMatchObject({ type: 'voice_command', command: 'list running containers' })
      expect(wakes).toHaveLength(1)
      expect(errs).toHaveLength(1)

      // CLI status & listen handlers
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
      try {
        await handleVoiceStatus(client)
        await handleVoiceListen({ stop: true }, client)
        await handleVoiceListen({ wakeWord: 'hey hal' }, client)
        const logs = logSpy.mock.calls.flat().join('\n')
        expect(logs).toContain('STT Model Loaded')
        expect(logs).toContain('Wake Word')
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
})
