#!/usr/bin/env node
import { Command } from 'commander'
import chalk from 'chalk'

import { Brain } from './brain'
import { loadConfig, setHalDir } from './config'
import { executeBrainStream } from './executor'
import { ShellSession } from './shell'
import { isTaskCreationIntent } from './jobs/prompts'
import { runJobCreatorInteractive } from './jobs/interactive'

import * as fs from 'fs'
import * as net from 'net'
import * as path from 'path'

const program = new Command()

program
  .name('hal')
  .description('CLI to connect unix tools to LLMs')
  .version('1.0.0')
  .option('-c, --config <dir>', 'Alternate config directory')
  .hook('preAction', (thisCommand) => {
    const options = thisCommand.optsWithGlobals()
    for (const [key, value] of Object.entries(options)) {
      if (value !== undefined && value !== null) {
        if (key === 'config') {
          setHalDir(String(value))
        } else {
          const envKey = key.replace(/([A-Z])/g, '_$1').toUpperCase()
          process.env[envKey] = String(value)
        }
      }
    }
  })

program
  .command('init')
  .description('Initialize default skills')
  .action(async () => {
    const { getHalDir } = await import('./config')
    const halDir = getHalDir()
    const mdPath = path.join(halDir, 'brainstem.md')

    if (!fs.existsSync(halDir)) {
      fs.mkdirSync(halDir, { recursive: true })
    }

    if (!fs.existsSync(mdPath)) {
      fs.writeFileSync(mdPath, '- Write the current date and time to /tmp/brainstem-bg-test.txt\n')
    }

    console.log(chalk.green(`Initialized default skills and configuration in ${halDir}`))
  })

program
  .command('task [prompt...]')
  .alias('job')
  .description('Interactively create and configure a scheduled task/job')
  .option('-d, --debug', 'Show debug info')
  .option('--show-thinking', 'Show reasoning think tags from the LLM')
  .option('-m, --model <provider/model>', 'Override model to use (e.g. gemini/gemini-2.5-pro)')
  .action(async (promptParts, cmdOptions) => {
    const prompt = (promptParts || []).join(' ')
    const options = { ...program.optsWithGlobals(), ...cmdOptions }
    await runJobCreatorInteractive(prompt, {
      debug: options.debug,
      showThinking: options.showThinking,
      model: options.model
    })
  })

program
  .argument('[prompt...]', 'The prompt to send to the LLM')
  .option('-d, --debug', 'Show debug info')
  .option('--show-thinking', 'Show reasoning think tags from the LLM')
  .option('-m, --model <provider/model>', 'Override model to use (e.g. gemini/gemini-2.5-pro)')
  .action(async (promptParts) => {
    const config = loadConfig()
    const options = program.optsWithGlobals()

    if (options.debug) {
      console.log(chalk.gray('Loaded config:'), config)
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

    // Interactively create task/job if requested
    if (isTaskCreationIntent(input)) {
      await runJobCreatorInteractive(input, {
        debug: options.debug,
        showThinking: options.showThinking,
        model: options.model
      })
      return
    }

    // Start Shell Mode if no input provided
    if (!input.trim()) {
      if (process.env.HAL_SHELL) {
        console.error(chalk.red('Nested shell sessions are not supported.'))
        process.exit(1)
      }
      const shellSession = new ShellSession({
        shortcut: config.shortcut
      })
      await shellSession.start()
      return
    }

    if (process.env.HAL_SHELL_SOCKET) {
      const client = net.createConnection(process.env.HAL_SHELL_SOCKET, () => {
        client.write(JSON.stringify({ type: 'query', query: input.trim() }))
        client.end()
      })
      await new Promise<void>((resolve) => {
        client.on('close', () => resolve())
        client.on('error', (err) => {
          console.error(chalk.red(`Failed to delegate to Hal shell: ${err.message}`))
          resolve()
        })
      })
      return
    }

    const brain = new Brain()

    const stream = brain.think(input)
    const success = await executeBrainStream(stream, { interactive: true })

    if (!success) {
      process.exit(-1)
    }
  })

program.parse()
