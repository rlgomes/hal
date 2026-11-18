#!/usr/bin/env node
import { Command } from 'commander'
import chalk from 'chalk'

import {
  loadConfig,
  setHalDir
} from './config'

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
    const { getHalDir, ensureSettingsFile } = await import('./config')
    const halDir = getHalDir()
    const mdPath = path.join(halDir, 'brainstem.md')

    if (!fs.existsSync(halDir)) {
      fs.mkdirSync(halDir, { recursive: true })
    }

    if (!fs.existsSync(mdPath)) {
      fs.writeFileSync(mdPath, '- Write the current date and time to /tmp/brainstem-bg-test.txt\n')
    }

    ensureSettingsFile(halDir)

    console.log(chalk.green(`Initialized default skills and configuration in ${halDir}`))
  })

program
  .command('history')
  .description('Manage shell command history')
  .option('--clear', 'Clear command history')
  .option('--all', 'Clear all command history')
  .option('--older-than <days>', 'Clear history older than specified days (e.g. 7 for a week)')
  .option('--before <date>', 'Clear history before date in YYYY-MM-DD format')
  .action(async (cmdOptions) => {
    const { ShellHistory } = await import('./history')
    const history = new ShellHistory()
    let olderThanDays: number | undefined
    if (cmdOptions.olderThan !== undefined) {
      const parsed = parseInt(String(cmdOptions.olderThan), 10)
      if (!isNaN(parsed)) olderThanDays = parsed
    }

    if (!cmdOptions.clear && !cmdOptions.all && olderThanDays === undefined && !cmdOptions.before) {
      const entries = history.getAllHistory()
      if (entries.length === 0) {
        console.log('No command history recorded for today.')
      } else {
        entries.slice(-20).forEach((e) => {
          console.log(`${chalk.gray(e.timestamp)} ${chalk.cyan(e.input)}`)
        })
      }
      return
    }

    const isAll = Boolean(cmdOptions.all) || (cmdOptions.clear && olderThanDays === undefined && !cmdOptions.before)
    const result = history.clearHistory({
      all: isAll,
      olderThanDays,
      beforeDate: cmdOptions.before
    })

    if (result.deletedFolders.length === 0) {
      console.log('No command history files found matching the criteria.')
    } else {
      const plural = result.deletedFolders.length === 1 ? 'day' : 'days'
      const entryPlural = result.deletedEntriesCount === 1 ? 'entry' : 'entries'
      console.log(chalk.green(`Cleared command history for ${result.deletedFolders.length} ${plural} (${result.deletedEntriesCount} ${entryPlural} removed): ${result.deletedFolders.join(', ')}`))
    }
  })

program
  .command('allow [command]')
  .description('Manage allowed auto-run commands')
  .option('-l, --list', 'List allowed commands')
  .option('-r, --remove <cmd>', 'Remove a command from the allowed list')
  .action(async (command, cmdOptions) => {
    const { addAllowedCommand, removeAllowedCommand, listAllowedCommands } = await import('./config')
    if (cmdOptions.remove) {
      const result = removeAllowedCommand(cmdOptions.remove)
      console.log(result.message)
      return
    }
    if (cmdOptions.list || !command) {
      const { configured, defaults } = listAllowedCommands()
      if (configured.length === 0) {
        console.log(chalk.yellow('No custom auto-run commands configured in settings.'))
      } else {
        console.log(chalk.green('Configured auto-run commands:'))
        configured.forEach(cmd => console.log(`  - ${chalk.cyan(cmd)}`))
      }
      console.log(chalk.gray('\nDefault read-only commands (always auto-run):'))
      defaults.sort().forEach(cmd => console.log(`  - ${chalk.gray(cmd)}`))
      return
    }
    const result = addAllowedCommand(command)
    console.log(result.message)
  })

program
  .command('block [command]')
  .description('Manage blocked commands')
  .option('-l, --list', 'List blocked commands')
  .option('-r, --remove <cmd>', 'Remove a command from the blocked list')
  .action(async (command, cmdOptions) => {
    const { addBlockedCommand, removeBlockedCommand, listBlockedCommands } = await import('./config')
    if (cmdOptions.remove) {
      const result = removeBlockedCommand(cmdOptions.remove)
      console.log(result.message)
      return
    }
    if (cmdOptions.list || !command) {
      const blocked = listBlockedCommands()
      if (blocked.length === 0) {
        console.log(chalk.yellow('No blocked commands configured in settings.'))
      } else {
        console.log(chalk.red('Blocked commands:'))
        blocked.forEach(cmd => console.log(`  - ${chalk.red(cmd)}`))
      }
      return
    }
    const result = addBlockedCommand(command)
    console.log(result.message)
  })

const voiceCmd = program
  .command('voice')
  .description('Manage Hal background voice service')

voiceCmd
  .command('start')
  .description('Start the background voice daemon')
  .action(async () => {
    const { VoiceClient } = await import('./voice/client')
    const client = new VoiceClient()
    const isRunning = await client.isDaemonRunning()
    if (isRunning) {
      console.log(chalk.yellow('Hal Voice Daemon is already running.'))
      return
    }
    console.log('Starting Hal Voice Daemon in the background...')
    await client.startDaemon()
    console.log(chalk.green('Hal Voice Daemon started successfully.'))
  })

voiceCmd
  .command('stop')
  .description('Stop the background voice daemon')
  .action(async () => {
    const { VoiceClient } = await import('./voice/client')
    const client = new VoiceClient()
    const isRunning = await client.isDaemonRunning()
    if (!isRunning) {
      console.log(chalk.yellow('Hal Voice Daemon is not running.'))
      return
    }
    await client.stopDaemon()
    console.log(chalk.green('Hal Voice Daemon stopped.'))
  })

voiceCmd
  .command('status')
  .description('Check the status of the background voice daemon')
  .action(async () => {
    const { VoiceClient } = await import('./voice/client')
    const client = new VoiceClient()
    const isRunning = await client.isDaemonRunning()
    if (!isRunning) {
      console.log(chalk.yellow('Hal Voice Daemon is not running.'))
      return
    }
    const status = await client.getStatus()
    console.log(chalk.green('Hal Voice Daemon Status:'))
    console.log(`  - Status: ${chalk.cyan(status.running ? 'Running' : 'Stopped')}`)
    console.log(`  - PID: ${chalk.cyan(status.pid)}`)
    console.log(`  - Model Loaded: ${chalk.cyan(status.modelLoaded ? 'Yes' : 'No')}`)
    console.log(`  - Speaking: ${chalk.cyan(status.isSpeaking ? 'Yes' : 'No')}`)
    console.log(`  - Listening: ${chalk.cyan(status.isListening ? 'Yes' : 'No')}`)
    console.log(`  - Default Voice: ${chalk.cyan(status.defaultVoice)}`)
    console.log(`  - Queue Length: ${chalk.cyan(status.queueLength)}`)
  })

voiceCmd
  .command('speak <text...>')
  .description('Speak text using the background voice daemon')
  .option('-v, --voice <name>', 'Voice to use (e.g. bm_george, am_michael, af_heart)')
  .option('-i, --interrupt', 'Interrupt ongoing speech')
  .action(async (textParts, options) => {
    const text = textParts.join(' ')
    const { VoiceClient } = await import('./voice/client')
    const client = new VoiceClient()
    await client.ensureDaemonRunning()
    console.log(chalk.gray(`Speaking: "${text}"...`))
    const response = await client.speak(text, {
      voice: options.voice,
      interrupt: options.interrupt
    })
    if (!response.success) {
      console.error(chalk.red(`Error: ${response.error || 'Failed to speak'}`))
      process.exit(1)
    }
  })

voiceCmd
  .command('daemon')
  .description('Run the voice daemon process')
  .option('-f, --foreground', 'Keep running in foreground with logging')
  .action(async (options) => {
    const { runVoiceDaemon } = await import('./voice/daemon')
    await runVoiceDaemon({ foreground: options.foreground })
  })

program
  .argument('[prompt...]', 'The prompt to send to the LLM')
  .option('-d, --debug', 'Show debug info')
  .option('--show-thinking', 'Show reasoning think tags from the LLM')
  .option('-m, --model <provider/model>', 'Override model to use (e.g. gemini/gemini-2.5-pro)')
  .option('--voice', 'Voice Hal responses aloud')
  .action(async (promptParts) => {
    const config = loadConfig()
    const options = program.optsWithGlobals()
    const effectiveVoice = options.voice ? { ...config.voice, speakResponses: true } : config.voice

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

    // Start Shell Mode if no input provided
    if (!input.trim()) {
      if (process.env.HAL_SHELL) {
        console.error(chalk.red('Nested shell sessions are not supported.'))
        process.exit(1)
      }
      const { ShellSession } = await import('./shell')
      const shellSession = new ShellSession({
        shortcut: config.shortcut,
        permissions: config.permissions,
        security: config.security,
        voice: effectiveVoice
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

    const [{ Brain }, { executeBrainStream }] = await Promise.all([
      import('./brain'),
      import('./executor')
    ])
    const brain = new Brain()

    try {
      const stream = brain.think(input)
      const success = await executeBrainStream(stream, {
        interactive: true,
        permissions: config.permissions,
        security: config.security,
        voice: effectiveVoice
      })

      if (!success) {
        process.exit(-1)
      }
      process.exit(0)
    } finally {
      brain.close()
    }
  })

program.parse()
