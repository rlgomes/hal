import * as os from 'os'
import * as path from 'path'
import { performance } from 'perf_hooks'
import chalk from 'chalk'
import type { GenerateOptions } from 'kokoro-js'
import {
  VALID_VOICE_DTYPES,
  VoiceDtype,
  isVoiceDtype
} from './types'
import { playAudioFile } from './player'

export const DEFAULT_BENCHMARK_DTYPES: VoiceDtype[] = ['fp32', 'q8', 'q4', 'q4f16']
export const DEFAULT_BENCHMARK_TEXT = 'I checked the build logs, and it looks like everything compiled cleanly.'

export interface VoiceBenchmarkOptions {
  dtypes?: VoiceDtype[]
  runs?: number
  text?: string
  voice?: string
  speed?: number
  play?: boolean
  playAudioFn?: typeof playAudioFile
  onProgress?: (message: string) => void
}

export interface VoiceDtypeBenchmarkResult {
  dtype: VoiceDtype
  loadMs: number
  warmupMs: number
  runsMs: number[]
  avgSynthMs: number
  minSynthMs: number
  maxSynthMs: number
  audioDurationMs?: number
  rtf?: number
  rssMb: number
}

export function parseBenchmarkDtypes(input?: string): VoiceDtype[] {
  if (!input || !input.trim()) {
    return [...DEFAULT_BENCHMARK_DTYPES]
  }

  const rawParts = input
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean)
  const invalid = rawParts.filter((part) => !isVoiceDtype(part))

  if (invalid.length > 0) {
    throw new Error(
      `Invalid dtype(s): ${invalid.join(', ')}. Valid options: ${VALID_VOICE_DTYPES.join(', ')}`
    )
  }

  return [...new Set(rawParts)] as VoiceDtype[]
}

export async function benchmarkVoiceDtypes(
  options: VoiceBenchmarkOptions = {}
): Promise<VoiceDtypeBenchmarkResult[]> {
  const dtypes = options.dtypes && options.dtypes.length > 0
    ? options.dtypes
    : [...DEFAULT_BENCHMARK_DTYPES]
  const runs = Math.max(1, Math.floor(options.runs ?? 3))
  const text = options.text && options.text.trim() ? options.text.trim() : DEFAULT_BENCHMARK_TEXT
  const voice = options.voice || 'bm_george'
  const generateOptions: GenerateOptions = options.speed !== undefined
    ? { voice: voice as GenerateOptions['voice'], speed: options.speed }
    : { voice: voice as GenerateOptions['voice'] }
  const results: VoiceDtypeBenchmarkResult[] = []
  const { KokoroTTS } = await import('kokoro-js')

  for (const dtype of dtypes) {
    options.onProgress?.(`Loading model with dtype=${dtype}...`)
    const loadStart = performance.now()
    const tts = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', {
      dtype,
      device: 'cpu'
    })
    const loadMs = performance.now() - loadStart

    options.onProgress?.(`Running warmup for dtype=${dtype}...`)
    const warmupStart = performance.now()
    await tts.generate('Hi.', generateOptions)
    const warmupMs = performance.now() - warmupStart

    const runsMs: number[] = []
    let audioDurationMs: number | undefined
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let lastAudio: any = null

    for (let i = 0; i < runs; i++) {
      options.onProgress?.(`Synthesizing dtype=${dtype} (run ${i + 1}/${runs})...`)
      const synthStart = performance.now()
      const audio = await tts.generate(text, generateOptions)
      const synthMs = performance.now() - synthStart
      runsMs.push(synthMs)
      lastAudio = audio

      if (
        audio &&
        typeof audio.sampling_rate === 'number' &&
        audio.sampling_rate > 0 &&
        audio.audio &&
        typeof audio.audio.length === 'number'
      ) {
        audioDurationMs = (audio.audio.length / audio.sampling_rate) * 1000
      }
    }

    if (options.play && lastAudio && typeof lastAudio.save === 'function') {
      const tempFile = path.join(os.tmpdir(), `hal-bench-${dtype}-${Date.now()}.wav`)
      const player = options.playAudioFn || playAudioFile
      await lastAudio.save(tempFile)
      const handle = player(tempFile)
      await handle.promise
    }

    const totalRunMs = runsMs.reduce((sum, ms) => sum + ms, 0)
    const avgSynthMs = totalRunMs / runsMs.length
    const minSynthMs = Math.min(...runsMs)
    const maxSynthMs = Math.max(...runsMs)
    const rtf = audioDurationMs && audioDurationMs > 0 ? avgSynthMs / audioDurationMs : undefined
    const rssMb = process.memoryUsage().rss / (1024 * 1024)

    results.push({
      dtype,
      loadMs,
      warmupMs,
      runsMs,
      avgSynthMs,
      minSynthMs,
      maxSynthMs,
      audioDurationMs,
      rtf,
      rssMb
    })
  }

  return results.sort((a, b) => a.avgSynthMs - b.avgSynthMs)
}

export function formatBenchmarkReport(
  results: VoiceDtypeBenchmarkResult[],
  meta: { text: string, voice: string, runs: number }
): string {
  const cpus = os.cpus()
  const cpuModel = cpus.length > 0 ? cpus[0].model.trim() : 'Unknown CPU'
  const header = [
    'Dtype'.padEnd(8),
    'Avg Synth'.padStart(11),
    'Min Synth'.padStart(11),
    'Warmup'.padStart(10),
    'Load'.padStart(11),
    'Audio'.padStart(10),
    'RTF'.padStart(9),
    'RSS'.padStart(9)
  ].join('  ')
  const separator = '-'.repeat(header.length)
  const lines: string[] = [
    chalk.cyan('=== Hal Voice CPU Dtype Benchmark ==='),
    chalk.gray(`CPU: ${cpuModel} (${cpus.length} threads)`),
    chalk.gray(`Voice: ${meta.voice} | Runs: ${meta.runs} | Text (${meta.text.length} chars): "${meta.text}"`),
    '',
    chalk.bold(header),
    chalk.gray(separator)
  ]

  results.forEach((res, idx) => {
    const row = [
      res.dtype.padEnd(8),
      `${res.avgSynthMs.toFixed(1)}ms`.padStart(11),
      `${res.minSynthMs.toFixed(1)}ms`.padStart(11),
      `${res.warmupMs.toFixed(1)}ms`.padStart(10),
      `${res.loadMs.toFixed(0)}ms`.padStart(11),
      (res.audioDurationMs !== undefined ? `${res.audioDurationMs.toFixed(0)}ms` : 'n/a').padStart(10),
      (res.rtf !== undefined ? `${res.rtf.toFixed(2)}x` : 'n/a').padStart(9),
      `${res.rssMb.toFixed(0)}MB`.padStart(9)
    ].join('  ')

    lines.push(idx === 0 ? chalk.green(`${row}  <- fastest`) : row)
  })

  if (results.length > 0) {
    const winner = results[0]
    lines.push('')
    lines.push(chalk.green(`Fastest dtype on this CPU: ${winner.dtype} (${winner.avgSynthMs.toFixed(1)}ms avg)`))
    lines.push(chalk.gray('To use it, add to ~/.hal/config.yaml:'))
    lines.push(chalk.cyan(`  voice:\n    dtype: ${winner.dtype}`))
    lines.push(chalk.gray(`Or test immediately: hal voice stop && hal voice start --dtype ${winner.dtype} -d`))
  }

  return lines.join('\n')
}
