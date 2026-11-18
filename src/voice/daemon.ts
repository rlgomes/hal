import * as net from 'net'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import stripAnsi from 'strip-ansi'
import {
  VoiceRequest,
  VoiceResponse,
  VoiceDaemonStatus,
  SpeakPayload
} from './types'
import {
  getVoiceSocketPath,
  getVoicePidPath
} from './paths'
import {
  playAudioFile,
  AudioPlaybackHandle
} from './player'

interface SpeechQueueItem {
  id: string
  payload: SpeakPayload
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
  private modelLoadingPromise: Promise<void> | null = null
  private queue: SpeechQueueItem[] = []
  private isProcessingQueue = false
  private currentPlayback: AudioPlaybackHandle | null = null
  private defaultVoice = 'bm_george'
  private isListening = false
  private isShuttingDown = false
  private spawnFn?: typeof spawn

  constructor(socketPath?: string, pidPath?: string, spawnFn?: typeof spawn) {
    this.socketPath = socketPath || getVoiceSocketPath()
    this.pidPath = pidPath || getVoicePidPath()
    this.spawnFn = spawnFn
  }

  private async ensureModelLoaded(): Promise<void> {
    if (this.ttsInstance) return

    if (!this.modelLoadingPromise) {
      this.modelLoadingPromise = (async () => {
        const { KokoroTTS } = await import('kokoro-js')
        this.ttsInstance = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', {
          dtype: 'q8',
          device: 'cpu'
        })
      })()
    }

    await this.modelLoadingPromise
  }

  public getStatus(): VoiceDaemonStatus {
    return {
      running: Boolean(this.server),
      pid: process.pid,
      modelLoaded: Boolean(this.ttsInstance),
      isSpeaking: Boolean(this.currentPlayback) || this.queue.length > 0,
      isListening: this.isListening,
      queueLength: this.queue.length,
      defaultVoice: this.defaultVoice
    }
  }

  public stopSpeaking(): void {
    if (this.currentPlayback) {
      this.currentPlayback.stop()
      this.currentPlayback = null
    }

    while (this.queue.length > 0) {
      const item = this.queue.shift()
      if (item) {
        item.resolve({
          id: item.id,
          success: true,
          data: { cancelled: true }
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

      try {
        const cleanText = cleanTextForSpeech(item.payload.text)
        if (!cleanText) {
          item.resolve({ id: item.id, success: true, data: { skipped: true } })
          continue
        }

        await this.ensureModelLoaded()

        const voice = item.payload.voice || this.defaultVoice
        const audio = await this.ttsInstance.generate(cleanText, { voice })
        const tempFilePath = path.join(os.tmpdir(), `hal-speech-${Date.now()}-${Math.random().toString(36).substring(2, 8)}.wav`)

        await audio.save(tempFilePath)

        const handle = playAudioFile(tempFilePath, this.spawnFn)
        this.currentPlayback = handle

        await handle.promise
        this.currentPlayback = null

        item.resolve({
          id: item.id,
          success: true,
          data: { spoken: cleanText }
        })
      } catch (error) {
        this.currentPlayback = null
        const errMsg = error instanceof Error ? error.message : String(error)
        item.resolve({
          id: item.id,
          success: false,
          error: errMsg
        })
      }
    }

    this.isProcessingQueue = false
  }

  private handleRequest(req: VoiceRequest): Promise<VoiceResponse> {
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

          this.queue.push({
            id: req.id,
            payload,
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

    const onExit = () => {
      this.shutdown()
    }

    process.once('SIGINT', onExit)
    process.once('SIGTERM', onExit)
  }

  public shutdown(): void {
    if (this.isShuttingDown) return
    this.isShuttingDown = true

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

export async function runVoiceDaemon(options: { foreground?: boolean } = {}): Promise<void> {
  const daemon = new VoiceDaemon()
  await daemon.start()

  if (options.foreground) {
    process.stdout.write(`Hal Voice Daemon started on PID ${process.pid}\n`)
  }
}
