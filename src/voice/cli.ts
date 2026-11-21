import { Command } from 'commander'
import chalk from 'chalk'
import { VoiceClient } from './client'
import { runVoiceDaemon } from './daemon'
import { getVoiceLogPath } from './paths'
import {
  VALID_VOICE_DTYPES,
  VoiceDtype,
  isVoiceDtype
} from './types'
import {
  DEFAULT_BENCHMARK_TEXT,
  benchmarkVoiceDtypes,
  formatBenchmarkReport,
  parseBenchmarkDtypes
} from './benchmark'
import {
  isVoiceDebugEnabled,
  logVoiceDaemonTimings
} from './debug'

function validateDtypeOption(dtype?: string): VoiceDtype | undefined {
  if (dtype === undefined) return undefined
  const normalized = dtype.trim().toLowerCase()
  if (!isVoiceDtype(normalized)) {
    throw new Error(`Invalid dtype "${dtype}". Valid options: ${VALID_VOICE_DTYPES.join(', ')}`)
  }
  return normalized
}

export async function handleVoiceStart(
  client?: VoiceClient,
  options: { debug?: boolean, dtype?: string } = {}
): Promise<void> {
  const voiceClient = client || new VoiceClient()
  const debugEnabled = isVoiceDebugEnabled(options.debug)
  const validatedDtype = validateDtypeOption(options.dtype)
  const isRunning = await voiceClient.isDaemonRunning()

  if (isRunning) {
    console.log(chalk.yellow('Hal Voice Daemon is already running.'))
    return
  }

  if (options.debug && !process.env.DEBUG) {
    process.env.DEBUG = 'true'
  }
  if (validatedDtype) {
    process.env.HAL_VOICE_DTYPE = validatedDtype
  }

  console.log('Starting Hal Voice Daemon in the background...')
  await voiceClient.startDaemon()
  console.log(chalk.green('Hal Voice Daemon started successfully.'))
  if (validatedDtype) {
    console.log(chalk.gray(`Voice model dtype: ${validatedDtype}`))
  }
  if (debugEnabled) {
    console.log(chalk.gray(`Voice debug log: ${getVoiceLogPath()}`))
  }
}

export async function handleVoiceStop(client?: VoiceClient): Promise<void> {
  const voiceClient = client || new VoiceClient()
  const isRunning = await voiceClient.isDaemonRunning()
  if (!isRunning) {
    console.log(chalk.yellow('Hal Voice Daemon is not running.'))
    return
  }
  await voiceClient.stopDaemon()
  console.log(chalk.green('Hal Voice Daemon stopped.'))
}

export async function handleVoiceStatus(
  client?: VoiceClient,
  options: { debug?: boolean } = {}
): Promise<void> {
  const voiceClient = client || new VoiceClient()
  const debugEnabled = isVoiceDebugEnabled(options.debug)
  const isRunning = await voiceClient.isDaemonRunning()
  if (!isRunning) {
    console.log(chalk.yellow('Hal Voice Daemon is not running.'))
    return
  }
  const status = await voiceClient.getStatus()
  console.log(chalk.green('Hal Voice Daemon Status:'))
  console.log(`  - Status: ${chalk.cyan(status.running ? 'Running' : 'Stopped')}`)
  console.log(`  - PID: ${chalk.cyan(status.pid)}`)
  console.log(`  - Model Loaded: ${chalk.cyan(status.modelLoaded ? 'Yes' : 'No')}`)
  if (status.dtype) {
    console.log(`  - Model Dtype: ${chalk.cyan(status.dtype)}`)
  }
  console.log(`  - Speaking: ${chalk.cyan(status.isSpeaking ? 'Yes' : 'No')}`)
  console.log(`  - Listening: ${chalk.cyan(status.isListening ? 'Yes' : 'No')}`)
  console.log(`  - Default Voice: ${chalk.cyan(status.defaultVoice)}`)
  console.log(`  - Queue Length: ${chalk.cyan(status.queueLength)}`)
  if (debugEnabled && status.lastSpeakTimings) {
    logVoiceDaemonTimings(status.lastSpeakTimings, options.debug)
  }
}

export async function handleVoiceSpeak(
  textParts: string[],
  options: { voice?: string, interrupt?: boolean, debug?: boolean } = {},
  client?: VoiceClient
): Promise<void> {
  const text = textParts.join(' ')
  const voiceClient = client || new VoiceClient()
  const speakOptions = {
    voice: options.voice,
    interrupt: options.interrupt,
    ...(options.debug !== undefined ? { debug: options.debug } : {})
  }

  if (options.debug !== undefined) {
    await voiceClient.ensureDaemonRunning({ debug: options.debug })
  } else {
    await voiceClient.ensureDaemonRunning()
  }

  console.log(chalk.gray(`Speaking: "${text}"...`))
  const response = await voiceClient.speak(text, speakOptions)
  if (!response.success) {
    throw new Error(response.error || 'Failed to speak')
  }
}

export async function handleVoiceDaemon(
  options: { foreground?: boolean, debug?: boolean, dtype?: string } = {}
): Promise<void> {
  const validatedDtype = validateDtypeOption(options.dtype)
  await runVoiceDaemon({
    foreground: options.foreground,
    debug: options.debug,
    dtype: validatedDtype
  })
}

export async function handleVoiceBenchmark(
  options: { dtypes?: string, runs?: string | number, text?: string, voice?: string, play?: boolean } = {}
): Promise<void> {
  const dtypes = parseBenchmarkDtypes(options.dtypes)
  const parsedRuns = options.runs !== undefined ? parseInt(String(options.runs), 10) : 3
  const runs = !isNaN(parsedRuns) && parsedRuns > 0 ? parsedRuns : 3
  const text = options.text && options.text.trim() ? options.text.trim() : DEFAULT_BENCHMARK_TEXT
  const voice = options.voice || 'bm_george'

  console.log(chalk.cyan(`Benchmarking Kokoro TTS dtypes on CPU: ${dtypes.join(', ')} (${runs} runs each)...`))
  const results = await benchmarkVoiceDtypes({
    dtypes,
    runs,
    text,
    voice,
    play: Boolean(options.play),
    onProgress: (msg) => console.log(chalk.gray(`  ${msg}`))
  })
  console.log('')
  console.log(formatBenchmarkReport(results, { text, voice, runs }))
}

export function registerVoiceCommands(program: Command): Command {
  const voiceCmd = program
    .command('voice')
    .description('Manage Hal background voice service')

  voiceCmd
    .command('start')
    .description('Start the background voice daemon')
    .option('-d, --debug', 'Enable debug logging for the voice daemon')
    .option('--dtype <dtype>', `Model quantization dtype (${VALID_VOICE_DTYPES.join(', ')})`)
    .action(async (options) => {
      await handleVoiceStart(undefined, options)
    })

  voiceCmd
    .command('stop')
    .description('Stop the background voice daemon')
    .action(async () => {
      await handleVoiceStop()
    })

  voiceCmd
    .command('status')
    .description('Check the status of the background voice daemon')
    .option('-d, --debug', 'Show debug timing breakdown from the last speak request')
    .action(async (options) => {
      await handleVoiceStatus(undefined, options)
    })

  voiceCmd
    .command('speak <text...>')
    .description('Speak text using the background voice daemon')
    .option('-v, --voice <name>', 'Voice to use (e.g. bm_george, am_michael, af_heart)')
    .option('-i, --interrupt', 'Interrupt ongoing speech')
    .option('-d, --debug', 'Show detailed timing breakdown for speech request')
    .action(async (textParts, options) => {
      try {
        await handleVoiceSpeak(textParts, options)
      } catch (err) {
        console.error(chalk.red(`Error: ${err instanceof Error ? err.message : String(err)}`))
        process.exitCode = 1
      }
    })

  voiceCmd
    .command('daemon')
    .description('Run the voice daemon process')
    .option('-f, --foreground', 'Keep running in foreground with logging')
    .option('-d, --debug', 'Enable verbose debug timing logs')
    .option('--dtype <dtype>', `Model quantization dtype (${VALID_VOICE_DTYPES.join(', ')})`)
    .action(async (options) => {
      await handleVoiceDaemon(options)
    })

  voiceCmd
    .command('benchmark')
    .description('Benchmark Kokoro TTS model dtypes (fp32, q8, q4, q4f16) on your CPU')
    .option('--dtypes <list>', 'Comma-separated list of dtypes to test (default: fp32,q8,q4,q4f16)')
    .option('-r, --runs <count>', 'Measured synthesis runs per dtype', '3')
    .option('-v, --voice <name>', 'Voice to use during benchmark', 'bm_george')
    .option('-t, --text <text>', 'Sample text to synthesize')
    .option('--play', 'Play the synthesized audio for each dtype to compare quality')
    .action(async (options) => {
      try {
        await handleVoiceBenchmark(options)
      } catch (err) {
        console.error(chalk.red(`Error: ${err instanceof Error ? err.message : String(err)}`))
        process.exitCode = 1
      }
    })

  return voiceCmd
}
