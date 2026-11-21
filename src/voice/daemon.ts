import * as net from 'net'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { performance } from 'perf_hooks'
import type { spawn } from 'child_process'
import stripAnsi from 'strip-ansi'
import {
  VoiceRequest,
  VoiceResponse,
  VoiceDaemonStatus,
  VoiceDaemonTimings,
  SpeakPayload
} from './types'
import {
  getVoiceSocketPath,
  getVoicePidPath,
  getVoiceLogPath
} from './paths'
import {
  playAudioFile,
  AudioPlaybackHandle
} from './player'
import {
  isVoiceDebugEnabled,
  roundMs,
  writeVoiceDaemonDebug,
  VoiceDaemonDebugOptions
} from './debug'

export interface VoiceDaemonOptions {
  debug?: boolean
  foreground?: boolean
  logFilePath?: string
}

interface ModelLoadDetails {
  importMs: number
  initMs: number
}

interface ModelLoadResult {
  alreadyLoaded: boolean
  totalMs: number
  importMs?: number
  initMs?: number
}

interface SpeechQueueItem {
  id: string
  payload: SpeakPayload
  receivedAt?: number
  enqueuedAt?: number
  queueDepthOnEnqueue?: number
  resolve: (res: VoiceResponse) => void
  reject: (err: Error) => void
}

export function cleanTextForSpeech(text: string): string {
  const stripped = stripAnsi(text)
  const codeBlockRegex = /```[\s\S]*?```/g
  const inlineCodeRegex = /`([^`]+)`/g
  const urlRegex = /https?:\/\/\S+/g

  return stripped
    .replace(codeBlockRegex, ' code block omitted ')
    .replace(inlineCodeRegex, '$1')
    .replace(urlRegex, ' link ')
    .replace(/[*_~#]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export class VoiceDaemon {
  private server: net.Server | null = null
  private socketPath: string
  private pidPath: string
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private ttsInstance: any = null
  private modelLoadingPromise: Promise<ModelLoadDetails> | null = null
  private queue: SpeechQueueItem[] = []
  private isProcessingQueue = false
  private currentPlayback: AudioPlaybackHandle | null = null
  private defaultVoice = 'bm_george'
  private isListening = false
  private isShuttingDown = false
  private spawnFn?: typeof spawn
  private debugOptions: VoiceDaemonDebugOptions
  private lastSpeakTimings?: VoiceDaemonTimings

  constructor(
    socketPath?: string,
    pidPath?: string,
    spawnFn?: typeof spawn,
    options: VoiceDaemonOptions = {}
  ) {
    this.socketPath = socketPath || getVoiceSocketPath()
    this.pidPath = pidPath || getVoicePidPath()
    this.spawnFn = spawnFn
    this.debugOptions = {
      enabled: Boolean(options.foreground || options.debug),
      writeToStdout: Boolean(options.foreground),
      logFilePath: options.logFilePath
    }
  }

  private debugLog(message: string, details?: Record<string, unknown>): void {
    const enabled = this.debugOptions.enabled || Boolean(this.debugOptions.logFilePath && isVoiceDebugEnabled())
    writeVoiceDaemonDebug(
      {
        enabled,
        writeToStdout: this.debugOptions.writeToStdout,
        logFilePath: this.debugOptions.logFilePath
      },
      message,
      details
    )
  }

  private async ensureModelLoaded(): Promise<ModelLoadResult> {
    if (this.ttsInstance) {
      return {
        alreadyLoaded: true,
        totalMs: 0
      }
    }

    const waitStart = performance.now()
    if (!this.modelLoadingPromise) {
      this.modelLoadingPromise = (async () => {
        const importStart = performance.now()
        this.debugLog('Loading kokoro-js module')
        const { KokoroTTS } = await import('kokoro-js')
        const importMs = performance.now() - importStart
        this.debugLog('Loaded kokoro-js module', { importMs: roundMs(importMs) })

        const initStart = performance.now()
        this.debugLog('Initializing KokoroTTS model', {
          model: 'onnx-community/Kokoro-82M-v1.0-ONNX',
          dtype: 'q8',
          device: 'cpu'
        })
        this.ttsInstance = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', {
          dtype: 'q8',
          device: 'cpu'
        })
        const initMs = performance.now() - initStart
        this.debugLog('Initialized KokoroTTS model', { initMs: roundMs(initMs) })

        return { importMs, initMs }
      })()
    }

    try {
      const details = await this.modelLoadingPromise
      const totalMs = performance.now() - waitStart
      return {
        alreadyLoaded: false,
        totalMs,
        importMs: details.importMs,
        initMs: details.initMs
      }
    } catch (error) {
      this.modelLoadingPromise = null
      throw error
    }
  }

  public getStatus(): VoiceDaemonStatus {
    return {
      running: Boolean(this.server),
      pid: process.pid,
      modelLoaded: Boolean(this.ttsInstance),
      isSpeaking: Boolean(this.currentPlayback) || this.queue.length > 0,
      isListening: this.isListening,
      queueLength: this.queue.length,
      defaultVoice: this.defaultVoice,
      ...(this.lastSpeakTimings ? { lastSpeakTimings: this.lastSpeakTimings } : {})
    }
  }

  public stopSpeaking(): void {
    const now = performance.now()
    if (this.currentPlayback) {
      this.debugLog('Stopping active playback')
      this.currentPlayback.stop()
      this.currentPlayback = null
    }

    while (this.queue.length > 0) {
      const item = this.queue.shift()
      if (item) {
        const receivedAt = item.receivedAt ?? now
        const enqueuedAt = item.enqueuedAt ?? now
        const timings: VoiceDaemonTimings = {
          queueWaitMs: Math.max(0, now - enqueuedAt),
          queueDepthOnEnqueue: item.queueDepthOnEnqueue ?? 0,
          daemonTotalMs: Math.max(0, now - receivedAt)
        }
        this.debugLog('Cancelled queued speak request', {
          id: item.id,
          queueWaitMs: roundMs(timings.queueWaitMs)
        })
        item.resolve({
          id: item.id,
          success: true,
          data: { cancelled: true },
          timings
        })
      }
    }
  }

  private async processQueue(): Promise<void> {
    if (this.isProcessingQueue) return
    this.isProcessingQueue = true

    while (this.queue.length > 0) {
      const item = this.queue.shift()
      if (!item) break

      const dequeuedAt = performance.now()
      const receivedAt = item.receivedAt ?? dequeuedAt
      const enqueuedAt = item.enqueuedAt ?? dequeuedAt
      const timings: VoiceDaemonTimings = {
        queueWaitMs: Math.max(0, dequeuedAt - enqueuedAt),
        queueDepthOnEnqueue: item.queueDepthOnEnqueue ?? 0,
        daemonTotalMs: 0
      }

      try {
        const cleanStart = performance.now()
        const cleanText = cleanTextForSpeech(item.payload.text)
        timings.textCleanMs = performance.now() - cleanStart
        timings.rawTextLength = item.payload.text.length
        timings.cleanTextLength = cleanText.length

        this.debugLog('Dequeued speak request', {
          id: item.id,
          queueWaitMs: roundMs(timings.queueWaitMs),
          queueDepthOnEnqueue: timings.queueDepthOnEnqueue,
          rawChars: timings.rawTextLength,
          cleanChars: timings.cleanTextLength,
          textCleanMs: roundMs(timings.textCleanMs)
        })

        if (!cleanText) {
          timings.daemonTotalMs = performance.now() - receivedAt
          this.lastSpeakTimings = timings
          this.debugLog('Skipped empty speak request', {
            id: item.id,
            daemonTotalMs: roundMs(timings.daemonTotalMs)
          })
          item.resolve({
            id: item.id,
            success: true,
            data: { skipped: true },
            timings
          })
          continue
        }

        const modelLoad = await this.ensureModelLoaded()
        timings.modelAlreadyLoaded = modelLoad.alreadyLoaded
        timings.modelLoadMs = modelLoad.totalMs
        if (modelLoad.importMs !== undefined) {
          timings.modelImportMs = modelLoad.importMs
        }
        if (modelLoad.initMs !== undefined) {
          timings.modelInitMs = modelLoad.initMs
        }

        const voice = item.payload.voice || this.defaultVoice
        const synthStart = performance.now()
        timings.voice = voice
        this.debugLog('Synthesizing speech', {
          id: item.id,
          voice,
          chars: cleanText.length,
          modelAlreadyLoaded: modelLoad.alreadyLoaded,
          modelLoadMs: roundMs(modelLoad.totalMs)
        })

        const audio = await this.ttsInstance.generate(cleanText, { voice })
        timings.synthesisMs = performance.now() - synthStart
        if (
          audio &&
          typeof audio.sampling_rate === 'number' &&
          audio.sampling_rate > 0 &&
          audio.audio &&
          typeof audio.audio.length === 'number'
        ) {
          timings.audioSampleRate = audio.sampling_rate
          timings.audioDurationMs = (audio.audio.length / audio.sampling_rate) * 1000
        }

        this.debugLog('Speech synthesis completed', {
          id: item.id,
          synthesisMs: roundMs(timings.synthesisMs),
          audioDurationMs: timings.audioDurationMs !== undefined ? roundMs(timings.audioDurationMs) : undefined
        })

        const tempFilePath = path.join(os.tmpdir(), `hal-speech-${Date.now()}-${Math.random().toString(36).substring(2, 8)}.wav`)
        const saveStart = performance.now()
        await audio.save(tempFilePath)
        timings.audioSaveMs = performance.now() - saveStart
        if (fs.existsSync(tempFilePath)) {
          timings.audioBytes = fs.statSync(tempFilePath).size
        }

        this.debugLog('Saved synthesized audio', {
          id: item.id,
          audioSaveMs: roundMs(timings.audioSaveMs),
          audioBytes: timings.audioBytes
        })

        const handle = playAudioFile(tempFilePath, this.spawnFn)
        this.currentPlayback = handle
        timings.playerCommand = handle.timings.command
        timings.playbackResolveCmdMs = handle.timings.resolveCommandMs
        timings.playbackSpawnMs = handle.timings.spawnMs

        this.debugLog('Started audio playback', {
          id: item.id,
          command: handle.command,
          resolveCommandMs: roundMs(handle.timings.resolveCommandMs),
          spawnMs: roundMs(handle.timings.spawnMs)
        })

        await handle.promise
        this.currentPlayback = null
        timings.playbackMs = handle.timings.playbackMs
        timings.daemonTotalMs = performance.now() - receivedAt
        this.lastSpeakTimings = timings

        this.debugLog('Speak request completed', {
          id: item.id,
          playbackMs: roundMs(timings.playbackMs),
          daemonTotalMs: roundMs(timings.daemonTotalMs)
        })

        item.resolve({
          id: item.id,
          success: true,
          data: { spoken: cleanText },
          timings
        })
      } catch (error) {
        if (this.currentPlayback && this.currentPlayback.timings) {
          timings.playerCommand = this.currentPlayback.timings.command
          timings.playbackResolveCmdMs = this.currentPlayback.timings.resolveCommandMs
          timings.playbackSpawnMs = this.currentPlayback.timings.spawnMs
          timings.playbackMs = this.currentPlayback.timings.playbackMs
        }
        this.currentPlayback = null
        timings.daemonTotalMs = performance.now() - receivedAt
        this.lastSpeakTimings = timings
        const errMsg = error instanceof Error ? error.message : String(error)
        this.debugLog('Speak request failed', {
          id: item.id,
          error: errMsg,
          daemonTotalMs: roundMs(timings.daemonTotalMs)
        })
        item.resolve({
          id: item.id,
          success: false,
          error: errMsg,
          timings
        })
      }
    }

    this.isProcessingQueue = false
  }

  private handleRequest(req: VoiceRequest): Promise<VoiceResponse> {
    const receivedAt = performance.now()
    this.debugLog('Received request', { id: req.id, action: req.action })

    return new Promise((resolve, reject) => {
      switch (req.action) {
        case 'status': {
          resolve({
            id: req.id,
            success: true,
            data: this.getStatus()
          })
          break
        }

        case 'stop': {
          this.stopSpeaking()
          resolve({
            id: req.id,
            success: true
          })
          break
        }

        case 'speak': {
          const payload = (req.payload as SpeakPayload) || { text: '' }
          if (payload.interrupt) {
            this.stopSpeaking()
          }

          const queueDepthOnEnqueue = this.queue.length
          const enqueuedAt = performance.now()
          this.debugLog('Enqueued speak request', {
            id: req.id,
            chars: payload.text.length,
            voice: payload.voice || this.defaultVoice,
            interrupt: Boolean(payload.interrupt),
            queueDepth: queueDepthOnEnqueue
          })

          this.queue.push({
            id: req.id,
            payload,
            receivedAt,
            enqueuedAt,
            queueDepthOnEnqueue,
            resolve,
            reject
          })
          this.processQueue().catch(reject)
          break
        }

        case 'listen': {
          // Future placeholder for speech-to-text
          resolve({
            id: req.id,
            success: false,
            error: 'Voice listening (speech-to-text) is not yet supported in this version.'
          })
          break
        }

        case 'stop_listening': {
          this.isListening = false
          resolve({
            id: req.id,
            success: true
          })
          break
        }

        case 'shutdown': {
          resolve({
            id: req.id,
            success: true
          })
          setImmediate(() => this.shutdown())
          break
        }

        default: {
          resolve({
            id: req.id,
            success: false,
            error: `Unknown action: ${(req as { action: string }).action}`
          })
        }
      }
    })
  }

  private handleClient(client: net.Socket): void {
    let buffer = ''

    client.on('data', async (chunk) => {
      buffer += chunk.toString()
      const lines = buffer.split('\n')
      buffer = lines.pop() || ''

      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed) continue

        try {
          const request = JSON.parse(trimmed) as VoiceRequest
          const response = await this.handleRequest(request)
          if (!client.destroyed) {
            client.write(JSON.stringify(response) + '\n')
          }
        } catch (err) {
          if (!client.destroyed) {
            const errMsg = err instanceof Error ? err.message : String(err)
            client.write(JSON.stringify({ id: 'error', success: false, error: errMsg }) + '\n')
          }
        }
      }
    })
  }

  public async start(): Promise<void> {
    if (fs.existsSync(this.socketPath)) {
      try {
        fs.unlinkSync(this.socketPath)
      } catch {
        // ignore unlink error
      }
    }

    this.server = net.createServer((socket) => this.handleClient(socket))

    await new Promise<void>((resolve, reject) => {
      if (!this.server) return reject(new Error('Server not initialized'))

      this.server.on('error', reject)
      this.server.listen(this.socketPath, () => {
        fs.writeFileSync(this.pidPath, String(process.pid))
        resolve()
      })
    })

    this.debugLog('Voice daemon listening', {
      pid: process.pid,
      socketPath: this.socketPath
    })

    const onExit = () => {
      this.shutdown()
    }

    process.once('SIGINT', onExit)
    process.once('SIGTERM', onExit)
  }

  public shutdown(): void {
    if (this.isShuttingDown) return
    this.isShuttingDown = true

    this.debugLog('Shutting down voice daemon', { pid: process.pid })
    this.stopSpeaking()

    if (this.server) {
      this.server.close()
      this.server = null
    }

    if (fs.existsSync(this.socketPath)) {
      try {
        fs.unlinkSync(this.socketPath)
      } catch {
        // ignore
      }
    }

    if (fs.existsSync(this.pidPath)) {
      try {
        fs.unlinkSync(this.pidPath)
      } catch {
        // ignore
      }
    }
  }
}

export async function runVoiceDaemon(options: { foreground?: boolean, debug?: boolean } = {}): Promise<void> {
  const debugEnabled = isVoiceDebugEnabled(options.debug)
  const logFilePath = debugEnabled ? getVoiceLogPath() : undefined
  const daemon = new VoiceDaemon(undefined, undefined, undefined, {
    foreground: options.foreground,
    debug: debugEnabled,
    logFilePath
  })
  await daemon.start()

  if (options.foreground) {
    process.stdout.write(`Hal Voice Daemon started on PID ${process.pid}\n`)
    if (logFilePath) {
      process.stdout.write(`Voice debug log: ${logFilePath}\n`)
    }
  }
}
