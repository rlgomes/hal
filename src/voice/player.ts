import * as os from 'os'
import * as fs from 'fs'
import { performance } from 'perf_hooks'
import { spawn, spawnSync, ChildProcess } from 'child_process'

export interface AudioPlaybackTimings {
  command: string
  resolveCommandMs: number
  spawnMs: number
  playbackMs: number
  totalMs: number
}

export interface AudioPlaybackHandle {
  stop: () => void
  promise: Promise<void>
  command: string
  timings: AudioPlaybackTimings
}

export interface TrimSilenceOptions {
  threshold?: number
  padStartMs?: number
  padEndMs?: number
}

export interface TrimSilenceResult {
  samples: Float32Array
  trimmedMs: number
}

let cachedLinuxAudioCommand: string | null = null

export function resetCachedLinuxAudioCommand(): void {
  cachedLinuxAudioCommand = null
}

export function trimAudioSilence(
  samples: Float32Array,
  sampleRate: number,
  options: TrimSilenceOptions = {}
): TrimSilenceResult {
  const threshold = options.threshold ?? 0.008
  const padStartMs = options.padStartMs ?? 20
  const padEndMs = options.padEndMs ?? 60
  const length = samples.length
  let firstNonSilent = -1
  let lastNonSilent = -1

  if (length === 0 || sampleRate <= 0) {
    return { samples, trimmedMs: 0 }
  }

  for (let i = 0; i < length; i++) {
    if (Math.abs(samples[i]) > threshold) {
      firstNonSilent = i
      break
    }
  }

  if (firstNonSilent === -1) {
    return { samples, trimmedMs: 0 }
  }

  for (let i = length - 1; i >= firstNonSilent; i--) {
    if (Math.abs(samples[i]) > threshold) {
      lastNonSilent = i
      break
    }
  }

  const padStartSamples = Math.floor((padStartMs / 1000) * sampleRate)
  const padEndSamples = Math.floor((padEndMs / 1000) * sampleRate)
  const start = Math.max(0, firstNonSilent - padStartSamples)
  const end = Math.min(length, lastNonSilent + 1 + padEndSamples)

  if (start === 0 && end === length) {
    return { samples, trimmedMs: 0 }
  }

  const trimmedSamples = samples.subarray(start, end)
  const trimmedCount = length - trimmedSamples.length
  const trimmedMs = (trimmedCount / sampleRate) * 1000

  return {
    samples: trimmedSamples,
    trimmedMs
  }
}

export function resolveLinuxAudioCommand(spawnSyncFn: typeof spawnSync = spawnSync): string {
  const useCache = spawnSyncFn === spawnSync
  const candidates = ['paplay', 'aplay', 'pw-play']
  let resolved = 'aplay'

  if (useCache && cachedLinuxAudioCommand) {
    return cachedLinuxAudioCommand
  }

  for (const cmd of candidates) {
    try {
      const result = spawnSyncFn('which', [cmd], { stdio: 'ignore' })
      if (result.status === 0) {
        resolved = cmd
        break
      }
    } catch {
      // try next candidate
    }
  }

  if (useCache) {
    cachedLinuxAudioCommand = resolved
  }

  return resolved
}

export function playAudioFile(
  filePath: string,
  spawnFn: typeof spawn = spawn,
  spawnSyncFn: typeof spawnSync = spawnSync,
  platform: string = os.platform()
): AudioPlaybackHandle {
  const totalStart = performance.now()
  const command = platform === 'darwin' ? 'afplay' : resolveLinuxAudioCommand(spawnSyncFn)
  const resolveCommandMs = performance.now() - totalStart
  const args = [filePath]
  const timings: AudioPlaybackTimings = {
    command,
    resolveCommandMs,
    spawnMs: 0,
    playbackMs: 0,
    totalMs: 0
  }
  let child: ChildProcess | null = null
  let stopped = false

  const promise = new Promise<void>((resolve, reject) => {
    const spawnStart = performance.now()
    child = spawnFn(command, args, { stdio: 'ignore' })
    const spawnEnd = performance.now()
    timings.spawnMs = spawnEnd - spawnStart

    child.on('error', (err) => {
      const now = performance.now()
      timings.playbackMs = now - spawnEnd
      timings.totalMs = now - totalStart
      if (!stopped) {
        reject(new Error(`Failed to start audio playback command "${command}": ${err.message}`))
      }
    })

    child.on('close', (code) => {
      const now = performance.now()
      timings.playbackMs = now - spawnEnd
      timings.totalMs = now - totalStart
      try {
        if (fs.existsSync(filePath)) {
          fs.unlinkSync(filePath)
        }
      } catch {
        // cleanup file
      }

      if (stopped || code === 0 || code === null) {
        resolve()
      } else {
        reject(new Error(`Audio playback command "${command}" exited with code ${code}`))
      }
    })
  })

  const stop = () => {
    stopped = true
    if (child && child.pid && !child.killed) {
      try {
        child.kill('SIGTERM')
      } catch {
        // process may have already exited
      }
    }
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath)
      }
    } catch {
      // cleanup file
    }
  }

  return {
    stop,
    promise,
    command,
    timings
  }
}
