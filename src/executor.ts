import chalk from 'chalk'
import { spawnSync } from 'child_process'
import { BrainResponse } from './brain'

export interface ExecutorOptions {
  interactive?: boolean
  socketPath?: string
}

export async function executeBrainStream(
  stream: AsyncGenerator<BrainResponse>,
  options: ExecutorOptions = {}
): Promise<boolean> {
  let failure = false

  for await (const response of stream) {
    switch (response.type) {
      case 'content':
        if (options.interactive) {
          process.stdout.write(response.value)
        }
        break

      case 'command': {
        const command = response.value
        if (options.interactive && process.stdin.isTTY) {
          console.log(chalk.bold.yellow(`\n> Execute: `) + chalk.cyan(command) + chalk.bold.yellow(` ?`))
          process.stdout.write('Do you want to run this command? (Y/n) ')
          const confirm = await new Promise<boolean>((resolve) => {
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
              const isNo = key === 'n'
              process.stdout.write(isNo ? 'n\n' : 'y\n')
              resolve(!isNo)
            })
          })

          if (confirm) {
            const socketPath = options.socketPath || process.env.JARVIS_SHELL_SOCKET
            if (socketPath) {
              // If running inside jarvis shell, send command to the outer PTY via IPC
              const net = await import('net')
              const client = net.createConnection(socketPath, () => {
                client.write(command)
                client.end()
              })
              client.on('error', (err) => {
                console.error(chalk.red(`\nFailed to inject command to shell: ${err.message}`))
                spawnSync(command, { shell: true, stdio: 'inherit' })
              })
              client.on('close', () => {
                process.exit(0)
              })
              // Wait for close to trigger exit, giving time for the client to write
              await new Promise(() => { })
            } else {
              // Not in shell session, spawn directly
              spawnSync(command, { shell: true, stdio: 'inherit' })
            }
          }
        } else {
          // If not interactive (or not TTY), just output command
          if (options.interactive) {
            process.stdout.write(command)
          } else {
            // In non-interactive mode (e.g. background tasks), maybe we don't do anything or we log it
            console.log(`[Jarvis Background] Command requested: ${command}`)
          }
        }
        break
      }

      case 'stats':
        if (options.interactive && process.env.DEBUG) {
          const timeSec = (response.timeMs / 1000).toFixed(1)
          console.log(chalk.gray(`\n[ jarvis spent ${response.tokensIn} tokens in, ${response.tokensOut} tokens out and took ${timeSec}s to respond ]`))
        }
        break

      case 'error':
        failure = true
        if (options.interactive) {
          process.stderr.write(response.value)
        } else {
          console.error(`[Jarvis Background] Error: ${response.value}`)
        }
        break
    }
  }

  if (options.interactive) {
    process.stdout.write('\n')
  }
  return !failure
}
