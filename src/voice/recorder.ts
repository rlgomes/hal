import * as os from 'os'
import { spawn, spawnSync, ChildProcess } from 'child_process'

export const STT_SAMPLE_RATE = 16000

export interface RecorderCommand {
  command: string
  args: string[]
}

export interface UtteranceDetectorOptions {
  sampleRate?: number
  speechThreshold?: number
  silenceMs?: number
  minSpeechMs?: number
  maxDurationMs?: number
  preRollMs?: number
}

export interface AudioRecorderOptions extends UtteranceDetectorOptions {
  onUtterance: (samples: Float32Array) => void
  onError?: (err: Error) => void
  platform?: NodeJS.Platform
  spawnFn?: typeof spawn
  spawnSyncFn?: typeof spawnSync
}

export interface AudioRecorderHandle {
  stop: () => void
  flush?: () => Float32Array | null
  setMuted: (muted: boolean) => void
  command: string
}

export function pcm16ToFloat32(buffer: Buffer): Float32Array {
  const sampleCount = Math.floor(buffer.length / 2)
  const samples = new Float32Array(sampleCount)
  for (let i = 0; i < sampleCount; i++) {
    samples[i] = buffer.readInt16LE(i * 2) / 32768
  }
  return samples
}

export function computeRms(samples: Float32Array): number {
  if (samples.length === 0) return 0
  let sumSquares = 0
  for (let i = 0; i < samples.length; i++) {
    const val = samples[i]
    sumSquares += val * val
  }
  return Math.sqrt(sumSquares / samples.length)
}

export class DcBlocker {
  private prevIn = 0
  private prevOut = 0
  private readonly r: number

  constructor(r = 0.995) {
    this.r = r
  }

  public reset(): void {
    this.prevIn = 0
    this.prevOut = 0
  }

  public process(samples: Float32Array): Float32Array {
    const out = new Float32Array(samples.length)
    let prevIn = this.prevIn
    let prevOut = this.prevOut
    const r = this.r

    for (let i = 0; i < samples.length; i++) {
      const x = samples[i]
      const y = x - prevIn + r * prevOut
      out[i] = y
      prevIn = x
      prevOut = y
    }

    this.prevIn = prevIn
    this.prevOut = prevOut
    return out
  }
}

function concatFloat32Arrays(chunks: Float32Array[]): Float32Array {
  let totalLength = 0
  for (const chunk of chunks) {
    totalLength += chunk.length
  }
  const merged = new Float32Array(totalLength)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.length
  }
  return merged
}

export class UtteranceDetector {
  private sampleRate: number
  private speechThreshold: number
  private silenceSamples: number
  private minSpeechSamples: number
  private maxSamples: number
  private preRollSamples: number
  private preRollChunks: Float32Array[] = []
  private preRollLength = 0
  private activeChunks: Float32Array[] = []
  private activeLength = 0
  private speechLength = 0
  private trailingSilenceLength = 0
  private inSpeech = false
  private muted = false

  constructor(options: UtteranceDetectorOptions = {}) {
    this.sampleRate = options.sampleRate ?? STT_SAMPLE_RATE
    this.speechThreshold = options.speechThreshold ?? 0.015
    const silenceMs = options.silenceMs ?? 550
    const minSpeechMs = options.minSpeechMs ?? 250
    const maxDurationMs = options.maxDurationMs ?? 15000
    const preRollMs = options.preRollMs ?? 300

    this.silenceSamples = Math.floor((silenceMs / 1000) * this.sampleRate)
    this.minSpeechSamples = Math.floor((minSpeechMs / 1000) * this.sampleRate)
    this.maxSamples = Math.floor((maxDurationMs / 1000) * this.sampleRate)
    this.preRollSamples = Math.floor((preRollMs / 1000) * this.sampleRate)
  }

  public setMuted(muted: boolean): void {
    this.muted = muted
    if (muted) {
      this.reset()
    }
  }

  public reset(): void {
    this.preRollChunks = []
    this.preRollLength = 0
    this.activeChunks = []
    this.activeLength = 0
    this.speechLength = 0
    this.trailingSilenceLength = 0
    this.inSpeech = false
  }

  public push(samples: Float32Array): Float32Array | null {
    if (this.muted || samples.length === 0) {
      return null
    }

    const rms = computeRms(samples)
    const isVoice = rms >= this.speechThreshold

    if (!this.inSpeech) {
      if (isVoice) {
        this.inSpeech = true
        this.activeChunks = [...this.preRollChunks, samples]
        this.activeLength = this.preRollLength + samples.length
        this.speechLength = samples.length
        this.trailingSilenceLength = 0
        this.preRollChunks = []
        this.preRollLength = 0
      } else {
        this.preRollChunks.push(samples)
        this.preRollLength += samples.length
        while (this.preRollLength > this.preRollSamples && this.preRollChunks.length > 1) {
          const removed = this.preRollChunks.shift()!
          this.preRollLength -= removed.length
        }
        return null
      }
    } else {
      this.activeChunks.push(samples)
      this.activeLength += samples.length
      if (isVoice) {
        this.speechLength += samples.length
        this.trailingSilenceLength = 0
      } else {
        this.trailingSilenceLength += samples.length
      }
    }

    const reachedSilence = this.trailingSilenceLength >= this.silenceSamples
    const reachedMax = this.activeLength >= this.maxSamples
    if (reachedSilence || reachedMax) {
      return this.flush()
    }

    return null
  }

  public flush(): Float32Array | null {
    if (!this.inSpeech || this.speechLength < this.minSpeechSamples) {
      this.reset()
      return null
    }
    const utterance = concatFloat32Arrays(this.activeChunks)
    this.reset()
    return utterance
  }
}

function isBinaryAvailable(cmd: string, spawnSyncFn: typeof spawnSync): boolean {
  const check = spawnSyncFn('which', [cmd], { stdio: 'ignore' })
  return check.status === 0
}

export function resolveRecorderCommand(
  platform: NodeJS.Platform = os.platform(),
  spawnSyncFn: typeof spawnSync = spawnSync
): RecorderCommand {
  if (isBinaryAvailable('rec', spawnSyncFn)) {
    return {
      command: 'rec',
      args: ['-q', '-t', 'raw', '-r', String(STT_SAMPLE_RATE), '-c', '1', '-b', '16', '-e', 'signed-integer', '-']
    }
  }

  if (platform === 'darwin') {
    if (isBinaryAvailable('ffmpeg', spawnSyncFn)) {
      return {
        command: 'ffmpeg',
        args: ['-nostdin', '-loglevel', 'error', '-f', 'avfoundation', '-i', ':0', '-ac', '1', '-ar', String(STT_SAMPLE_RATE), '-f', 's16le', 'pipe:1']
      }
    }
    throw new Error('No microphone recording tool found on macOS. Install ffmpeg or sox (e.g. `brew install ffmpeg` or `brew install sox`).')
  }

  if (platform === 'linux') {
    if (isBinaryAvailable('arecord', spawnSyncFn)) {
      return {
        command: 'arecord',
        args: ['-q', '-f', 'S16_LE', '-r', String(STT_SAMPLE_RATE), '-c', '1', '-t', 'raw']
      }
    }
    if (isBinaryAvailable('ffmpeg', spawnSyncFn)) {
      return {
        command: 'ffmpeg',
        args: ['-nostdin', '-loglevel', 'error', '-f', 'pulse', '-i', 'default', '-ac', '1', '-ar', String(STT_SAMPLE_RATE), '-f', 's16le', 'pipe:1']
      }
    }
    throw new Error('No microphone recording tool found on Linux. Install alsa-utils (arecord), sox (rec), or ffmpeg.')
  }

  throw new Error(`Microphone recording is not supported on platform "${platform}".`)
}

export function startAudioRecorder(options: AudioRecorderOptions): AudioRecorderHandle {
  const spawnFn = options.spawnFn || spawn
  const spawnSyncFn = options.spawnSyncFn || spawnSync
  const { command, args } = resolveRecorderCommand(options.platform, spawnSyncFn)
  const detector = new UtteranceDetector(options)
  const dcBlocker = new DcBlocker()
  const child: ChildProcess = spawnFn(command, args, {
    stdio: ['ignore', 'pipe', 'pipe']
  })

  let leftoverByte: Buffer | null = null
  let stopped = false
  let stderrOutput = ''

  child.stderr?.on('data', (chunk: Buffer) => {
    stderrOutput += chunk.toString()
    if (stderrOutput.length > 2000) {
      stderrOutput = stderrOutput.slice(-2000)
    }
  })

  child.stdout?.on('data', (rawChunk: Buffer) => {
    if (stopped) return
    const chunk = leftoverByte ? Buffer.concat([leftoverByte, rawChunk]) : rawChunk
    if (chunk.length % 2 === 1) {
      leftoverByte = chunk.subarray(chunk.length - 1)
    } else {
      leftoverByte = null
    }
    const usable = chunk.length % 2 === 1 ? chunk.subarray(0, chunk.length - 1) : chunk
    if (usable.length === 0) return

    const samples = dcBlocker.process(pcm16ToFloat32(usable))
    const utterance = detector.push(samples)
    if (utterance) {
      options.onUtterance(utterance)
    }
  })

  child.on('error', (err) => {
    if (!stopped && options.onError) {
      options.onError(err)
    }
  })

  child.on('exit', (code, signal) => {
    if (!stopped && options.onError) {
      const detail = stderrOutput.trim()
      const reason = detail || (signal ? `signal ${signal}` : `exit code ${code ?? 'unknown'}`)
      options.onError(new Error(`Audio recorder "${command}" exited unexpectedly (${reason})`))
    }
  })

  return {
    command,
    flush: () => detector.flush(),
    setMuted: (muted: boolean) => {
      detector.setMuted(muted)
    },
    stop: () => {
      if (stopped) return
      stopped = true
      detector.reset()
      try {
        child.kill('SIGTERM')
      } catch {
        // already exited
      }
    }
  }
}
