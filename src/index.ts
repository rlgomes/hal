#!/usr/bin/env node
import { Command } from 'commander'
import chalk from 'chalk'

import { Brain } from './brain'
import { ShellSession } from './shell'
import { loadConfig } from './config'

import { spawnSync } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const program = new Command()

program
  .name('jarvis')
  .description('CLI to connect unix tools to LLMs')
  .version('1.0.0')

program
  .command('init')
  .description('Initialize default skills')
  .action(async () => {
    const { SkillManager } = await import('./skills')
    new SkillManager().copyDefaultSkills()

    // Initialize default brainstem files
    const jarvisDir = path.join(os.homedir(), '.jarvis')
    const mdPath = path.join(jarvisDir, 'brainstem.md')
    const yamlPath = path.join(jarvisDir, 'brainstem.yaml')

    if (!fs.existsSync(jarvisDir)) {
      fs.mkdirSync(jarvisDir, { recursive: true })
    }

    if (!fs.existsSync(mdPath)) {
      fs.writeFileSync(mdPath, '- Write the current date and time to /tmp/brainstem-bg-test.txt\n')
    }

    if (!fs.existsSync(yamlPath)) {
      fs.writeFileSync(yamlPath, 'intervalMs: 10000\n')
    }

    console.log(chalk.green('Initialized default skills and configuration in ~/.jarvis/'))
  })

program
  .argument('[prompt...]', 'The prompt to send to the LLM')
  .option('-d, --debug', 'Show debug info')
  .option('--show-thinking', 'Show reasoning think tags from the LLM')
  .action(async (promptParts) => {
    const config = loadConfig()
    const options = program.opts()

    // convert options to env variables for all downstream code paths
    for (const [key, value] of Object.entries(options)) {
      if (value !== undefined && value !== null) {
        const envKey = key.replace(/([A-Z])/g, '_$1').toUpperCase()
        process.env[envKey] = String(value)
      }
    }

    if (options.debug) {
      console.log(chalk.gray(`Loaded config:`), config)
    }
    let input = ''

    // Check for piped input
    if (!process.stdin.isTTY) {
      input = await new Promise((resolve) => {
        let data = ''
        process.stdin.on('data', chunk => data += chunk)
        process.stdin.on('end', () => resolve(data))
      })
    }

    // Append args if present
    if (promptParts && promptParts.length > 0) {
      if (input) input += ' '
      input += promptParts.join(' ')
    }

    // Start Shell Mode if no input provided
    if (!input.trim()) {
      if (process.env.JARVIS_SHELL) {
        console.error(chalk.red('Error: Nested Jarvis shell sessions are not supported.'))
        process.exit(1)
      }
      const shellSession = new ShellSession({
        shortcut: config.shortcut
      })
      await shellSession.start()
      return
    }

    const brain = new Brain()

    const stream = brain.think(input)
    let failure = false

    for await (const response of stream) {
      switch (response.type) {
        case 'content':
          process.stdout.write(response.value)
          break

        case 'command': {
          const command = response.value
          if (process.stdin.isTTY) {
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
              const socketPath = process.env.JARVIS_SHELL_SOCKET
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
            // If not TTY (e.g. piped output?), just output command?
            // Original code: process.stdout.write(command)
            process.stdout.write(command)
          }
          break
        }

        case 'error':
          failure = true
          process.stderr.write(response.value)
          break
      }
    }

    // Add newline at end if successful content
    process.stdout.write('\n')
    if (failure) {
      process.exit(-1)
    }
  })

program.parse()
