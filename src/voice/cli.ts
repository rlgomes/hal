import { Command } from 'commander'
import chalk from 'chalk'
import { VoiceClient } from './client'
import { runVoiceDaemon } from './daemon'

export async function handleVoiceStart(client?: VoiceClient): Promise<void> {
  const voiceClient = client || new VoiceClient()
  const isRunning = await voiceClient.isDaemonRunning()
  if (isRunning) {
    console.log(chalk.yellow('Hal Voice Daemon is already running.'))
    return
  }
  console.log('Starting Hal Voice Daemon in the background...')
  await voiceClient.startDaemon()
  console.log(chalk.green('Hal Voice Daemon started successfully.'))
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

export async function handleVoiceStatus(client?: VoiceClient): Promise<void> {
  const voiceClient = client || new VoiceClient()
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
  console.log(`  - Speaking: ${chalk.cyan(status.isSpeaking ? 'Yes' : 'No')}`)
  console.log(`  - Listening: ${chalk.cyan(status.isListening ? 'Yes' : 'No')}`)
  console.log(`  - Default Voice: ${chalk.cyan(status.defaultVoice)}`)
  console.log(`  - Queue Length: ${chalk.cyan(status.queueLength)}`)
}

export async function handleVoiceSpeak(
  textParts: string[],
  options: { voice?: string, interrupt?: boolean } = {},
  client?: VoiceClient
): Promise<void> {
  const text = textParts.join(' ')
  const voiceClient = client || new VoiceClient()
  await voiceClient.ensureDaemonRunning()
  console.log(chalk.gray(`Speaking: "${text}"...`))
  const response = await voiceClient.speak(text, {
    voice: options.voice,
    interrupt: options.interrupt
  })
  if (!response.success) {
    throw new Error(response.error || 'Failed to speak')
  }
}

export async function handleVoiceDaemon(options: { foreground?: boolean } = {}): Promise<void> {
  await runVoiceDaemon({ foreground: options.foreground })
}

export function registerVoiceCommands(program: Command): Command {
  const voiceCmd = program
    .command('voice')
    .description('Manage Hal background voice service')

  voiceCmd
    .command('start')
    .description('Start the background voice daemon')
    .action(async () => {
      await handleVoiceStart()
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
    .action(async () => {
      await handleVoiceStatus()
    })

  voiceCmd
    .command('speak <text...>')
    .description('Speak text using the background voice daemon')
    .option('-v, --voice <name>', 'Voice to use (e.g. bm_george, am_michael, af_heart)')
    .option('-i, --interrupt', 'Interrupt ongoing speech')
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
    .action(async (options) => {
      await handleVoiceDaemon(options)
    })

  return voiceCmd
}
