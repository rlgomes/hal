import { Command } from 'commander'
import chalk from 'chalk'
import { performance } from 'perf_hooks'
import { VoiceClient } from './client'
import { runVoiceDaemon } from './daemon'
import { getVoiceLogPath } from './paths'
import { getVoiceConfig, loadConfig } from '../config'
import {
  STT_SAMPLE_RATE,
  startAudioRecorder
} from './recorder'
import { WhisperTranscriber } from './transcriber'
import {
  VALID_VOICE_DTYPES,
  VoiceDtype,
  isVoiceDtype
} from './types'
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
  if (status.sttModelLoaded !== undefined) {
    console.log(`  - STT Model Loaded: ${chalk.cyan(status.sttModelLoaded ? 'Yes' : 'No')}`)
  }
  if (status.dtype) {
    console.log(`  - Model Dtype: ${chalk.cyan(status.dtype)}`)
  }
  console.log(`  - Speaking: ${chalk.cyan(status.isSpeaking ? 'Yes' : 'No')}`)
  console.log(`  - Listening: ${chalk.cyan(status.isListening ? 'Yes' : 'No')}`)
  if (status.wakeWord) {
    console.log(`  - Wake Word: ${chalk.cyan(status.wakeWord)}`)
  }
  if (typeof status.utteranceCount === 'number' && status.utteranceCount > 0) {
    console.log(`  - Utterances Heard: ${chalk.cyan(status.utteranceCount)}`)
  }
  if (status.lastTranscript) {
    console.log(`  - Last Transcript: ${chalk.cyan(status.lastTranscript)}`)
  }
  if (status.lastListenError) {
    console.log(`  - Last Listen Error: ${chalk.red(status.lastListenError)}`)
  }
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

export async function handleVoiceListen(
  options: { stop?: boolean, wakeWord?: string, model?: string } = {},
  client?: VoiceClient
): Promise<void> {
  const voiceClient = client || new VoiceClient()

  if (options.stop) {
    const res = await voiceClient.stopListening()
    if (!res.success) {
      throw new Error(res.error || 'Failed to stop voice listening')
    }
    console.log(chalk.green('Stopped Hal voice listening.'))
    return
  }

  const res = await voiceClient.startListening({
    wakeWord: options.wakeWord,
    sttModel: options.model
  })
  if (!res.success) {
    throw new Error(res.error || 'Failed to start voice listening')
  }
  const wakeWord = res.data?.wakeWord || options.wakeWord || 'hal'
  console.log(chalk.green(`Hal is now listening for "${wakeWord}" in the background.`))
}

export interface VoiceTranscribeOptions {
  model?: string
  silenceMs?: number | string
  threshold?: number | string
  transcriber?: WhisperTranscriber
  recorderFactory?: typeof startAudioRecorder
  waitForStop?: (onStop: () => void) => Promise<void>
}

export async function handleVoiceTranscribe(options: VoiceTranscribeOptions = {}): Promise<void> {
  const voiceConfig = getVoiceConfig(loadConfig())
  const model = options.model?.trim() || voiceConfig.sttModel
  const parsedSilence = options.silenceMs !== undefined ? Number(options.silenceMs) : voiceConfig.silenceMs
  const silenceMs = Number.isFinite(parsedSilence) && parsedSilence > 0 ? parsedSilence : voiceConfig.silenceMs
  const parsedThreshold = options.threshold !== undefined ? Number(options.threshold) : voiceConfig.speechThreshold
  const speechThreshold = Number.isFinite(parsedThreshold) && parsedThreshold > 0 ? parsedThreshold : voiceConfig.speechThreshold
  const transcriber = options.transcriber || new WhisperTranscriber(model)
  const recorderFactory = options.recorderFactory || startAudioRecorder
  let chain: Promise<void> = Promise.resolve()

  console.log(chalk.gray(`Loading Whisper STT model (${model})...`))
  const loadStart = performance.now()
  await transcriber.ensureLoaded()
  const loadMs = Math.round(performance.now() - loadStart)
  console.log(chalk.green(`STT model ready in ${loadMs}ms.`))

  const recorder = recorderFactory({
    silenceMs,
    speechThreshold,
    onUtterance: (samples) => {
      const audioSec = (samples.length / STT_SAMPLE_RATE).toFixed(1)
      chain = chain.then(async () => {
        const start = performance.now()
        const text = await transcriber.transcribe(samples)
        const sttMs = Math.round(performance.now() - start)
        const time = new Date().toLocaleTimeString('en-US', { hour12: false })
        const meta = chalk.gray(`[${time}] (audio ${audioSec}s | stt ${sttMs}ms)`)
        if (text) {
          console.log(`${meta} ${chalk.white(text)}`)
        } else {
          console.log(`${meta} ${chalk.dim('<no speech>')}`)
        }
      }).catch((err) => {
        console.error(chalk.red(`Transcription error: ${err instanceof Error ? err.message : String(err)}`))
      })
    },
    onError: (err) => {
      console.error(chalk.red(`Recorder error: ${err.message}`))
    }
  })

  console.log(chalk.cyan(`Listening via ${recorder.command} (silence=${silenceMs}ms, threshold=${speechThreshold}). Speak anytime, press Ctrl+C to stop.`))

  const stop = () => {
    recorder.stop()
  }

  if (options.waitForStop) {
    await options.waitForStop(stop)
    await chain
    return
  }

  await new Promise<void>((resolve) => {
    const onSignal = () => {
      process.off('SIGINT', onSignal)
      process.off('SIGTERM', onSignal)
      stop()
      console.log(chalk.gray('\nStopped listening.'))
      resolve()
    }
    process.once('SIGINT', onSignal)
    process.once('SIGTERM', onSignal)
  })
  await chain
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

export function registerVoiceCommands(program: Command): Command {
  const voiceCmd = program
    .command('voice')
    .description('Live voice transcription & background voice service')
    .option('-m, --model <model>', 'Local Whisper ONNX model ID')
    .option('--silence-ms <ms>', 'End-of-speech silence duration in ms')
    .option('--threshold <n>', 'VAD RMS speech threshold (default: 0.015)')
    .action(async (options) => {
      try {
        await handleVoiceTranscribe(options)
      } catch (err) {
        console.error(chalk.red(`Error: ${err instanceof Error ? err.message : String(err)}`))
        process.exitCode = 1
      }
    })

  voiceCmd
    .command('transcribe')
    .description('Listen to your microphone and print live transcriptions with latency')
    .option('-m, --model <model>', 'Local Whisper ONNX model ID')
    .option('--silence-ms <ms>', 'End-of-speech silence duration in ms')
    .option('--threshold <n>', 'VAD RMS speech threshold (default: 0.015)')
    .action(async (options) => {
      try {
        await handleVoiceTranscribe(options)
      } catch (err) {
        console.error(chalk.red(`Error: ${err instanceof Error ? err.message : String(err)}`))
        process.exitCode = 1
      }
    })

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
    .command('listen')
    .description('Start or stop always-on wake-word voice listening')
    .option('--stop', 'Stop listening')
    .option('-w, --wake-word <phrase>', 'Wake word phrase (default: "hal")')
    .option('-m, --model <model>', 'Local Whisper ONNX model ID')
    .action(async (options) => {
      try {
        await handleVoiceListen(options)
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

  return voiceCmd
}
