import chalk from 'chalk'
import { spawnSync } from 'child_process'
import { BrainResponse } from './brain'
import {
  loadConfig,
  isCommandAllowed,
  PermissionsConfig,
  SecurityConfig,
  VoiceConfig,
  getVoiceConfig,
  addAllowedCommand,
  addBlockedCommand
} from './config'
import {
  checkCommandSecurity,
  formatSecurityAlert
} from './security'
import { SpeechChunkBuffer } from './voice/chunker'

export interface ExecutorOptions {
  interactive?: boolean
  socketPath?: string
  permissions?: PermissionsConfig
  security?: SecurityConfig
  voice?: VoiceConfig
}

export async function executeBrainStream(
  stream: AsyncGenerator<BrainResponse>,
  options: ExecutorOptions = {}
): Promise<boolean> {
  const config = loadConfig()
  const permissions = options.permissions ?? config.permissions
  const security = options.security ?? config.security
  const voiceConfig = getVoiceConfig(options.voice ?? config.voice)
  const shouldSpeak = Boolean(options.interactive && voiceConfig.enabled && voiceConfig.speakResponses)
  const speechChunkBuffer = shouldSpeak ? new SpeechChunkBuffer() : null
  const pendingSpeaks: Promise<void>[] = []
  let voiceClientPromise: Promise<InstanceType<typeof import('./voice/client').VoiceClient>> | null = null
  let dispatchChain: Promise<void> = Promise.resolve()
  let firstSpeakError: unknown = null
  let failure = false

  const enqueueSpeechChunk = (chunk: string) => {
    const trimmed = chunk.trim()
    if (!trimmed) return

    dispatchChain = dispatchChain.then(async () => {
      if (!voiceClientPromise) {
        voiceClientPromise = import('./voice/client').then(({ VoiceClient }) => new VoiceClient())
      }
      const voiceClient = await voiceClientPromise
      const trackedSpeak = voiceClient.speak(trimmed, {
        voice: voiceConfig.defaultVoice,
        speed: voiceConfig.speed
      }).then(
        () => undefined,
        (err: unknown) => {
          if (firstSpeakError === null) {
            firstSpeakError = err
          }
        }
      )
      pendingSpeaks.push(trackedSpeak)
    })
  }

  for await (const response of stream) {
    switch (response.type) {
      case 'content':
      case 'output':
        if (options.interactive) {
          process.stdout.write(response.value)
        }
        if (speechChunkBuffer) {
          const readyChunks = speechChunkBuffer.push(response.value)
          for (const chunk of readyChunks) {
            enqueueSpeechChunk(chunk)
          }
        }
        break

      case 'command': {
        const command = response.value
        if (options.interactive && process.stdin.isTTY) {
          const securityCheck = checkCommandSecurity(command, security)
          const isHarmful = !securityCheck.isSafe
          const autoAllowed = !isHarmful && isCommandAllowed(command, permissions)
          let confirm = autoAllowed

          if (isHarmful) {
            process.stdout.write(formatSecurityAlert(command, securityCheck) + '\n')
            const isCorrected = Boolean(securityCheck.normalizedCommand && securityCheck.normalizedCommand !== command)
            const promptText = isCorrected
              ? 'Do you want to proceed with executing the corrected command? (y/N) '
              : 'Do you want to proceed with executing this command? (y/N) '
            process.stdout.write(promptText)
            confirm = await new Promise<boolean>((resolve) => {
              const wasRaw = process.stdin.isRaw
              process.stdin.setRawMode(true)
              process.stdin.resume()
              process.stdin.once('data', (data) => {
                process.stdin.setRawMode(wasRaw)
                process.stdin.pause()
                const key = data.toString().toLowerCase()
                if (key === '\u0003') { // Ctrl+C
                  process.stdout.write('^C\n')
                  process.exit(0)
                }
                const isYes = key === 'y'
                process.stdout.write(isYes ? 'y\n' : 'n\n')
                resolve(isYes)
              })
            })
          } else if (!autoAllowed) {
            console.log(chalk.bold.yellow('\n> Execute: ') + chalk.cyan(command) + chalk.bold.yellow(' ?'))
            process.stdout.write('Do you want to run this command? (y/n/always/block) ')
            confirm = await new Promise<boolean>((resolve) => {
              const wasRaw = process.stdin.isRaw
              process.stdin.setRawMode(true)
              process.stdin.resume()
              process.stdin.once('data', (data) => {
                process.stdin.setRawMode(wasRaw)
                process.stdin.pause()
                const key = data.toString().toLowerCase()
                if (key === '\u0003') { // Ctrl+C
                  process.stdout.write('^C\n')
                  process.exit(0)
                }
                if (key === 'a') {
                  process.stdout.write('always\n')
                  addAllowedCommand(command)
                  console.log(chalk.green(`Added "${command}" to the allowed commands list.`))
                  resolve(true)
                  return
                }
                if (key === 'b') {
                  process.stdout.write('block\n')
                  addBlockedCommand(command)
                  console.log(chalk.red(`Added "${command}" to the blocked commands list.`))
                  resolve(false)
                  return
                }
                const isNo = key === 'n'
                process.stdout.write(isNo ? 'n\n' : 'y\n')
                resolve(!isNo)
              })
            })
          } else {
            console.log(chalk.bold.yellow('\n> Auto-executing: ') + chalk.cyan(command))
          }

          if (confirm) {
            const commandToRun = (securityCheck.normalizedCommand && securityCheck.normalizedCommand !== command)
              ? securityCheck.normalizedCommand
              : command
            const socketPath = options.socketPath || process.env.HAL_SHELL_SOCKET
            if (socketPath) {
              // If running inside hal shell, send command to the outer PTY via IPC
              const net = await import('net')
              await new Promise<void>((resolve) => {
                const client = net.createConnection(socketPath, () => {
                  client.write(commandToRun)
                  client.end()
                })
                client.on('error', (err) => {
                  console.error(chalk.red(`\nFailed to inject command to shell: ${err.message}`))
                  spawnSync(commandToRun, { shell: true, stdio: 'inherit' })
                })
                client.on('close', () => {
                  process.exit(0)
                  resolve()
                })
              })
            } else {
              // Not in shell session, spawn directly
              spawnSync(commandToRun, { shell: true, stdio: 'inherit' })
            }
          }
        } else {
          // If not interactive (or not TTY), just output command
          if (options.interactive) {
            process.stdout.write(command)
          } else {
            // In non-interactive mode, maybe we don't do anything or we log it
            console.log(`[Hal Background] Command requested: ${command}`)
          }
        }
        break
      }

      case 'stats':
        if (options.interactive && process.env.DEBUG) {
          const timeSec = (response.timeMs / 1000).toFixed(1)
          console.log(chalk.gray(`\n[ hal spent ${response.tokensIn} tokens in, ${response.tokensOut} tokens out and took ${timeSec}s to respond ]`))
        }
        break

      case 'error':
        failure = true
        if (options.interactive) {
          process.stderr.write(response.value)
        } else {
          console.error(`[Hal Background] Error: ${response.value}`)
        }
        break
    }
  }

  if (options.interactive) {
    process.stdout.write('\n')
  }

  if (speechChunkBuffer) {
    const remainingChunks = speechChunkBuffer.flush()
    for (const chunk of remainingChunks) {
      enqueueSpeechChunk(chunk)
    }
    await dispatchChain
    if (pendingSpeaks.length > 0) {
      await Promise.all(pendingSpeaks)
    }
    if (firstSpeakError !== null) {
      throw firstSpeakError
    }
  }

  return !failure
}
