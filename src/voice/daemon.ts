import * as net from 'net'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { performance } from 'perf_hooks'
import type { spawn } from 'child_process'
import {
  VoiceRequest,
  VoiceResponse,
  VoiceDaemonStatus,
  VoiceDaemonTimings,
  VoiceDtype,
  VoiceEvent,
  SpeakPayload,
  ListenPayload,
  isVoiceDtype
} from './types'
import {
  AudioRecorderHandle,
  startAudioRecorder
} from './recorder'
import {
  WhisperTranscriber,
  extractWakeWordCommand
} from './transcriber'
import {
  getVoiceConfig,
  loadConfig
} from '../config'
import {
  getVoiceSocketPath,
  getVoicePidPath,
  getVoiceLogPath
} from './paths'
import {
  playAudioFile,
  trimAudioSilence,
  AudioPlaybackHandle
} from './player'
import {
  cleanSpeechFragment,
  splitTextIntoSpeechChunks
} from './chunker'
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
  dtype?: VoiceDtype
  transcriber?: WhisperTranscriber
  recorderFactory?: typeof startAudioRecorder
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

interface SynthesizedChunk {
  chunkIndex: number
  text: string
  tempFilePath: string
  synthesisMs: number
  audioSaveMs: number
  audioDurationMs?: number
  audioSampleRate?: number
  audioBytes?: number
  trimmedSilenceMs: number
}

type PrefetchResult =
  | { ok: true, chunk: SynthesizedChunk }
  | { ok: false, error: unknown }

interface PrefetchedQueueItem {
  itemId: string
  generation: number
  chunkPromise: Promise<PrefetchResult>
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

function cleanupTempFile(filePath: string): void {
  if (!fs.existsSync(filePath)) return
  try {
    fs.unlinkSync(filePath)
  } catch {
    // ignore cleanup error
  }
}

function discardPrefetch(prefetchPromise: Promise<PrefetchResult> | null): void {
  if (!prefetchPromise) return
  prefetchPromise.then((result) => {
    if (result.ok) {
      cleanupTempFile(result.chunk.tempFilePath)
    }
  })
}

export function cleanTextForSpeech(text: string): string {
  return cleanSpeechFragment(text)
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
  private isSynthesizing = false
  private playbackGeneration = 0
  private prefetchedItem: PrefetchedQueueItem | null = null
  private currentPlayback: AudioPlaybackHandle | null = null
  private defaultVoice = 'bm_george'
  private dtype: VoiceDtype
  private isListening = false
  private wakeWord = 'hal'
  private sttModel = 'onnx-community/whisper-tiny.en'
  private silenceMs = 550
  private speechThreshold = 0.015
  private transcriber: WhisperTranscriber
  private recorderFactory: typeof startAudioRecorder
  private recorder: AudioRecorderHandle | null = null
  private listenOnce = false
  private wakeWordArmedUntil = 0
  private transcriptionChain: Promise<void> = Promise.resolve()
  private utteranceCount = 0
  private lastTranscript?: string
  private lastListenError?: string
  private subscribers: Set<net.Socket> = new Set()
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
    const voiceConfig = getVoiceConfig(loadConfig())
    this.socketPath = socketPath || getVoiceSocketPath()
    this.pidPath = pidPath || getVoicePidPath()
    this.spawnFn = spawnFn
    this.defaultVoice = voiceConfig.defaultVoice
    this.dtype = isVoiceDtype(options.dtype) ? options.dtype : voiceConfig.dtype
    this.wakeWord = voiceConfig.wakeWord
    this.sttModel = voiceConfig.sttModel
    this.silenceMs = voiceConfig.silenceMs
    this.speechThreshold = voiceConfig.speechThreshold
    this.transcriber = options.transcriber || new WhisperTranscriber(this.sttModel)
    this.recorderFactory = options.recorderFactory || startAudioRecorder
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
          dtype: this.dtype,
          device: 'cpu'
        })
        this.ttsInstance = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', {
          dtype: this.dtype,
          device: 'cpu'
        })
        const initMs = performance.now() - initStart
        this.debugLog('Initialized KokoroTTS model', {
          dtype: this.dtype,
          initMs: roundMs(initMs)
        })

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
      sttModelLoaded: this.transcriber.isLoaded(),
      isSpeaking: Boolean(this.currentPlayback) || this.queue.length > 0,
      isListening: this.isListening,
      wakeWord: this.wakeWord,
      utteranceCount: this.utteranceCount,
      ...(this.lastTranscript ? { lastTranscript: this.lastTranscript } : {}),
      ...(this.lastListenError ? { lastListenError: this.lastListenError } : {}),
      queueLength: this.queue.length,
      defaultVoice: this.defaultVoice,
      dtype: this.dtype,
      ...(this.lastSpeakTimings ? { lastSpeakTimings: this.lastSpeakTimings } : {})
    }
  }

  private broadcastEvent(event: VoiceEvent): void {
    const serialized = JSON.stringify(event) + '\n'
    for (const sub of this.subscribers) {
      if (sub.destroyed) {
        this.subscribers.delete(sub)
        continue
      }
      try {
        sub.write(serialized)
      } catch {
        this.subscribers.delete(sub)
      }
    }
  }

  private enqueueUtterance(samples: Float32Array, forceOnce = false): void {
    this.transcriptionChain = this.transcriptionChain.then(async () => {
      if ((!this.isListening && !forceOnce) || this.isShuttingDown) return
      this.utteranceCount++
      try {
        const transcript = await this.transcriber.transcribe(samples)
        this.lastListenError = undefined
        if (!transcript) return
        this.lastTranscript = transcript
        this.debugLog('Transcribed utterance', { transcript, wakeWord: this.wakeWord })

        const wakeMatch = extractWakeWordCommand(transcript, this.wakeWord)
        if (this.listenOnce || forceOnce) {
          const command = wakeMatch.matched
            ? (wakeMatch.command || transcript)
            : transcript
          this.listenOnce = false
          this.wakeWordArmedUntil = 0
          this.broadcastEvent({
            type: 'voice_command',
            command,
            transcript,
            wakeWord: this.wakeWord
          })
          if (this.isListening) {
            this.stopListening()
          }
        } else if (wakeMatch.matched && wakeMatch.command) {
          this.wakeWordArmedUntil = 0
          this.broadcastEvent({
            type: 'voice_command',
            command: wakeMatch.command,
            transcript,
            wakeWord: this.wakeWord
          })
        } else if (wakeMatch.matched) {
          this.wakeWordArmedUntil = Date.now() + 8000
          this.broadcastEvent({
            type: 'wake_word_detected',
            wakeWord: this.wakeWord
          })
        } else if (Date.now() < this.wakeWordArmedUntil) {
          this.wakeWordArmedUntil = 0
          this.broadcastEvent({
            type: 'voice_command',
            command: transcript,
            transcript,
            wakeWord: this.wakeWord
          })
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err)
        this.lastListenError = errMsg
        this.debugLog('Transcription error', { error: errMsg })
        this.broadcastEvent({ type: 'listen_error', error: errMsg })
      }
    })
  }

  public startListening(payload: ListenPayload = {}): void {
    if (payload.wakeWord && payload.wakeWord.trim()) {
      this.wakeWord = payload.wakeWord.trim()
    }
    if (typeof payload.silenceMs === 'number' && payload.silenceMs > 0) {
      this.silenceMs = payload.silenceMs
    }
    if (typeof payload.speechThreshold === 'number' && payload.speechThreshold > 0) {
      this.speechThreshold = payload.speechThreshold
    }
    if (payload.sttModel && payload.sttModel.trim() && payload.sttModel.trim() !== this.sttModel) {
      this.sttModel = payload.sttModel.trim()
      this.transcriber = new WhisperTranscriber(this.sttModel)
    }

    this.listenOnce = Boolean(payload.once)

    if (this.recorder) {
      this.isListening = true
      this.broadcastEvent({ type: 'listening_state', isListening: true, wakeWord: this.wakeWord })
      return
    }

    this.lastListenError = undefined
    this.recorder = this.recorderFactory({
      silenceMs: this.silenceMs,
      speechThreshold: this.speechThreshold,
      onUtterance: (samples) => this.enqueueUtterance(samples),
      onError: (err) => {
        this.lastListenError = err.message
        this.debugLog('Recorder error', { error: err.message })
        this.broadcastEvent({ type: 'listen_error', error: err.message })
      }
    })
    this.isListening = true
    if (this.currentPlayback) {
      this.recorder.setMuted(true)
    }
    this.debugLog('Started wake-word listening', {
      wakeWord: this.wakeWord,
      recorderCommand: this.recorder.command,
      sttModel: this.sttModel
    })
    this.broadcastEvent({ type: 'listening_state', isListening: true, wakeWord: this.wakeWord })

    // Warm up the STT model in the background so the first utterance transcribes quickly
    this.transcriber.ensureLoaded().catch((err) => {
      const errMsg = err instanceof Error ? err.message : String(err)
      this.lastListenError = errMsg
      this.debugLog('STT model preload failed', { error: errMsg })
      this.broadcastEvent({ type: 'listen_error', error: errMsg })
    })
  }

  public stopListening(): void {
    const wasOnce = this.listenOnce
    const pendingUtterance = wasOnce && this.recorder?.flush ? this.recorder.flush() : null
    this.listenOnce = false
    this.wakeWordArmedUntil = 0
    if (this.recorder) {
      this.recorder.stop()
      this.recorder = null
    }
    if (pendingUtterance && !this.isShuttingDown) {
      this.enqueueUtterance(pendingUtterance, true)
    }
    if (this.isListening) {
      this.isListening = false
      this.broadcastEvent({ type: 'listening_state', isListening: false })
    }
  }

  public stopSpeaking(): void {
    const now = performance.now()
    this.playbackGeneration++

    if (this.prefetchedItem) {
      discardPrefetch(this.prefetchedItem.chunkPromise)
      this.prefetchedItem = null
    }

    if (this.currentPlayback) {
      this.debugLog('Stopping active playback')
      this.currentPlayback.stop()
      this.currentPlayback = null
      this.recorder?.setMuted(false)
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

  private async synthesizeChunk(
    chunkText: string,
    voice: string,
    speed: number | undefined,
    itemId: string,
    chunkIndex: number,
    chunkCount: number
  ): Promise<SynthesizedChunk> {
    const generateOptions = speed !== undefined ? { voice, speed } : { voice }
    const synthStart = performance.now()
    const tempFilePath = path.join(
      os.tmpdir(),
      `hal-speech-${Date.now()}-${chunkIndex}-${Math.random().toString(36).substring(2, 8)}.wav`
    )
    let audioDurationMs: number | undefined
    let audioSampleRate: number | undefined
    let audioBytes: number | undefined
    let trimmedSilenceMs = 0

    this.isSynthesizing = true
    try {
      this.debugLog('Synthesizing speech chunk', {
        id: itemId,
        chunk: `${chunkIndex + 1}/${chunkCount}`,
        voice,
        speed,
        chars: chunkText.length
      })

      const audio = await this.ttsInstance.generate(chunkText, generateOptions)
      const synthesisMs = performance.now() - synthStart

      if (
        audio &&
        typeof audio.sampling_rate === 'number' &&
        audio.sampling_rate > 0 &&
        audio.audio instanceof Float32Array
      ) {
        const trimResult = trimAudioSilence(audio.audio, audio.sampling_rate)
        audio.audio = trimResult.samples
        trimmedSilenceMs = trimResult.trimmedMs
        audioSampleRate = audio.sampling_rate
        audioDurationMs = (audio.audio.length / audio.sampling_rate) * 1000
      } else if (
        audio &&
        typeof audio.sampling_rate === 'number' &&
        audio.sampling_rate > 0 &&
        audio.audio &&
        typeof audio.audio.length === 'number'
      ) {
        audioSampleRate = audio.sampling_rate
        audioDurationMs = (audio.audio.length / audio.sampling_rate) * 1000
      }

      const saveStart = performance.now()
      await audio.save(tempFilePath)
      const audioSaveMs = performance.now() - saveStart
      if (fs.existsSync(tempFilePath)) {
        audioBytes = fs.statSync(tempFilePath).size
      }

      this.debugLog('Speech chunk ready', {
        id: itemId,
        chunk: `${chunkIndex + 1}/${chunkCount}`,
        synthesisMs: roundMs(synthesisMs),
        audioDurationMs: audioDurationMs !== undefined ? roundMs(audioDurationMs) : undefined,
        trimmedSilenceMs: trimmedSilenceMs > 0 ? roundMs(trimmedSilenceMs) : undefined,
        audioSaveMs: roundMs(audioSaveMs),
        audioBytes
      })

      return {
        chunkIndex,
        text: chunkText,
        tempFilePath,
        synthesisMs,
        audioSaveMs,
        audioDurationMs,
        audioSampleRate,
        audioBytes,
        trimmedSilenceMs
      }
    } finally {
      this.isSynthesizing = false
    }
  }

  private startChunkPrefetch(
    chunkText: string,
    voice: string,
    speed: number | undefined,
    itemId: string,
    chunkIndex: number,
    chunkCount: number
  ): Promise<PrefetchResult> {
    return this.synthesizeChunk(chunkText, voice, speed, itemId, chunkIndex, chunkCount).then(
      (chunk) => ({ ok: true as const, chunk }),
      (error) => ({ ok: false as const, error })
    )
  }

  private maybePrefetchNextQueueItem(): void {
    if (!this.currentPlayback) return
    if (this.isSynthesizing) return
    if (this.prefetchedItem) return
    if (!this.ttsInstance) return
    if (this.queue.length === 0) return

    const nextItem = this.queue[0]
    const cleanText = cleanTextForSpeech(nextItem.payload.text)
    if (!cleanText) return

    const chunks = splitTextIntoSpeechChunks(cleanText)
    if (chunks.length === 0) return

    const voice = nextItem.payload.voice || this.defaultVoice
    const speed = nextItem.payload.speed
    const generation = this.playbackGeneration
    const chunkPromise = this.startChunkPrefetch(chunks[0], voice, speed, nextItem.id, 0, chunks.length)

    this.debugLog('Prefetching next queued speak request', {
      id: nextItem.id,
      chunks: chunks.length,
      firstChunkChars: chunks[0].length
    })

    this.prefetchedItem = {
      itemId: nextItem.id,
      generation,
      chunkPromise
    }
  }

  private async processQueue(): Promise<void> {
    if (this.isProcessingQueue) return
    this.isProcessingQueue = true

    while (this.queue.length > 0) {
      const item = this.queue.shift()
      if (!item) break

      const runGeneration = this.playbackGeneration
      const dequeuedAt = performance.now()
      const receivedAt = item.receivedAt ?? dequeuedAt
      const enqueuedAt = item.enqueuedAt ?? dequeuedAt
      const timings: VoiceDaemonTimings = {
        queueWaitMs: Math.max(0, dequeuedAt - enqueuedAt),
        queueDepthOnEnqueue: item.queueDepthOnEnqueue ?? 0,
        daemonTotalMs: 0
      }
      let nextChunkPromise: Promise<PrefetchResult> | null = null

      try {
        const cleanStart = performance.now()
        const cleanText = cleanTextForSpeech(item.payload.text)
        const chunks = cleanText ? splitTextIntoSpeechChunks(cleanText) : []
        timings.textCleanMs = performance.now() - cleanStart
        timings.rawTextLength = item.payload.text.length
        timings.cleanTextLength = cleanText.length
        timings.chunkCount = chunks.length

        this.debugLog('Dequeued speak request', {
          id: item.id,
          queueWaitMs: roundMs(timings.queueWaitMs),
          queueDepthOnEnqueue: timings.queueDepthOnEnqueue,
          rawChars: timings.rawTextLength,
          cleanChars: timings.cleanTextLength,
          chunks: chunks.length,
          textCleanMs: roundMs(timings.textCleanMs)
        })

        if (!cleanText || chunks.length === 0) {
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
        const speed = item.payload.speed
        let cancelled = false
        timings.voice = voice
        timings.dtype = this.dtype
        timings.synthesisMs = 0
        timings.audioSaveMs = 0
        timings.playbackResolveCmdMs = 0
        timings.playbackSpawnMs = 0
        timings.playbackMs = 0

        if (chunks.length > 1) {
          this.debugLog('Adaptive chunking enabled', {
            id: item.id,
            chunks: chunks.length,
            firstChunkChars: chunks[0].length
          })
        }

        if (
          this.prefetchedItem &&
          this.prefetchedItem.itemId === item.id &&
          this.prefetchedItem.generation === runGeneration
        ) {
          nextChunkPromise = this.prefetchedItem.chunkPromise
          this.prefetchedItem = null
        } else {
          if (this.prefetchedItem) {
            discardPrefetch(this.prefetchedItem.chunkPromise)
            this.prefetchedItem = null
          }
          nextChunkPromise = this.startChunkPrefetch(chunks[0], voice, speed, item.id, 0, chunks.length)
        }

        for (let i = 0; i < chunks.length; i++) {
          if (runGeneration !== this.playbackGeneration || !nextChunkPromise) {
            cancelled = true
            break
          }

          const synthResult = await nextChunkPromise
          nextChunkPromise = null

          if (!synthResult.ok) {
            throw synthResult.error
          }

          const ready = synthResult.chunk

          if (runGeneration !== this.playbackGeneration) {
            cleanupTempFile(ready.tempFilePath)
            cancelled = true
            break
          }

          timings.synthesisMs += ready.synthesisMs
          timings.audioSaveMs += ready.audioSaveMs
          if (i === 0) {
            timings.firstChunkSynthesisMs = ready.synthesisMs
          }
          if (ready.audioDurationMs !== undefined) {
            timings.audioDurationMs = (timings.audioDurationMs ?? 0) + ready.audioDurationMs
          }
          if (ready.audioSampleRate !== undefined) {
            timings.audioSampleRate = ready.audioSampleRate
          }
          if (ready.audioBytes !== undefined) {
            timings.audioBytes = (timings.audioBytes ?? 0) + ready.audioBytes
          }
          if (ready.trimmedSilenceMs > 0) {
            timings.trimmedSilenceMs = (timings.trimmedSilenceMs ?? 0) + ready.trimmedSilenceMs
          }

          const handle = playAudioFile(ready.tempFilePath, this.spawnFn)
          this.currentPlayback = handle
          this.recorder?.setMuted(true)
          timings.playerCommand = handle.timings.command
          timings.playbackResolveCmdMs += handle.timings.resolveCommandMs
          timings.playbackSpawnMs += handle.timings.spawnMs

          if (i === 0) {
            timings.timeToFirstAudioMs = performance.now() - receivedAt
          }

          this.debugLog('Started audio playback', {
            id: item.id,
            chunk: `${i + 1}/${chunks.length}`,
            command: handle.command,
            timeToFirstAudioMs: i === 0 && timings.timeToFirstAudioMs !== undefined
              ? roundMs(timings.timeToFirstAudioMs)
              : undefined,
            resolveCommandMs: roundMs(handle.timings.resolveCommandMs),
            spawnMs: roundMs(handle.timings.spawnMs)
          })

          if (i + 1 < chunks.length) {
            nextChunkPromise = this.startChunkPrefetch(chunks[i + 1], voice, speed, item.id, i + 1, chunks.length)
          } else {
            this.maybePrefetchNextQueueItem()
          }

          await handle.promise
          this.currentPlayback = null
          this.recorder?.setMuted(false)
          timings.playbackMs += handle.timings.playbackMs

          if (runGeneration !== this.playbackGeneration) {
            cancelled = true
            break
          }
        }

        if (nextChunkPromise) {
          discardPrefetch(nextChunkPromise)
          nextChunkPromise = null
        }

        timings.daemonTotalMs = performance.now() - receivedAt
        this.lastSpeakTimings = timings

        if (cancelled) {
          this.debugLog('Speak request cancelled during playback', {
            id: item.id,
            daemonTotalMs: roundMs(timings.daemonTotalMs)
          })
          item.resolve({
            id: item.id,
            success: true,
            data: { cancelled: true },
            timings
          })
          continue
        }

        this.debugLog('Speak request completed', {
          id: item.id,
          chunks: chunks.length,
          timeToFirstAudioMs: timings.timeToFirstAudioMs !== undefined
            ? roundMs(timings.timeToFirstAudioMs)
            : undefined,
          synthesisMs: roundMs(timings.synthesisMs),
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
        if (nextChunkPromise) {
          discardPrefetch(nextChunkPromise)
          nextChunkPromise = null
        }
        if (this.currentPlayback && this.currentPlayback.timings) {
          timings.playerCommand = this.currentPlayback.timings.command
          timings.playbackMs = (timings.playbackMs ?? 0) + this.currentPlayback.timings.playbackMs
        }
        this.currentPlayback = null
        this.recorder?.setMuted(false)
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
          this.maybePrefetchNextQueueItem()
          break
        }

        case 'listen': {
          const payload = (req.payload as ListenPayload) || {}
          try {
            this.startListening(payload)
            resolve({
              id: req.id,
              success: true,
              data: this.getStatus()
            })
          } catch (err) {
            const errMsg = err instanceof Error ? err.message : String(err)
            resolve({
              id: req.id,
              success: false,
              error: errMsg
            })
          }
          break
        }

        case 'stop_listening': {
          this.stopListening()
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
          if (request.action === 'subscribe') {
            this.subscribers.add(client)
            const removeSub = () => {
              this.subscribers.delete(client)
            }
            client.once('close', removeSub)
            client.once('error', removeSub)
            if (!client.destroyed) {
              client.write(JSON.stringify({ id: request.id, success: true, data: this.getStatus() }) + '\n')
            }
            continue
          }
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
    this.stopListening()
    this.stopSpeaking()

    for (const sub of this.subscribers) {
      try {
        sub.destroy()
      } catch {
        // ignore
      }
    }
    this.subscribers.clear()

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

export async function runVoiceDaemon(
  options: { foreground?: boolean, debug?: boolean, dtype?: VoiceDtype } = {}
): Promise<void> {
  const debugEnabled = isVoiceDebugEnabled(options.debug)
  const logFilePath = debugEnabled ? getVoiceLogPath() : undefined
  const daemon = new VoiceDaemon(undefined, undefined, undefined, {
    foreground: options.foreground,
    debug: debugEnabled,
    logFilePath,
    dtype: options.dtype
  })
  await daemon.start()

  if (options.foreground) {
    const status = daemon.getStatus()
    process.stdout.write(`Hal Voice Daemon started on PID ${process.pid} (dtype=${status.dtype})\n`)
    if (logFilePath) {
      process.stdout.write(`Voice debug log: ${logFilePath}\n`)
    }
  }
}
