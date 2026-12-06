#!/usr/bin/env node
import { Command } from 'commander'
import chalk from 'chalk'

import {
  getHalDir,
  initHal,
  loadConfig,
  setHalDir
} from './config'
import { registerVoiceCommands } from './voice/cli'
import { registerHooksCommands } from './hooks/cli'
import { registerRecipesCommands } from './recipes/cli'

import * as fs from 'fs'
import * as net from 'net'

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

    const halDir = getHalDir()
    const hasConfigFile = process.env.HAL_CONFIG_FILE && process.env.HAL_CONFIG_FILE !== 'undefined'
    if (!hasConfigFile && thisCommand.name() !== 'init' && !fs.existsSync(halDir)) {
      initHal(halDir)
    }
  })

program
  .command('init')
  .description('Initialize default skills')
  .action(async () => {
    initHal()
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

program
  .command('personality')
  .description('View or update Hal\'s personality calibration')
  .option('--preset <name>', 'Set personality archetype preset (default, tars, hal9000, unix_purist, mentor)')
  .option('--humor <number>', 'Set humor percentage (0-100)')
  .option('--sarcasm <number>', 'Set sarcasm percentage (0-100)')
  .option('--honesty <number>', 'Set honesty percentage (0-100)')
  .option('--verbosity <number>', 'Set verbosity percentage (0-100)')
  .option('--warmth <number>', 'Set warmth percentage (0-100)')
  .action(async (cmdOptions) => {
    const { getPersonalityConfig, updatePersonalityConfig } = await import('./config')
    const hasUpdates = cmdOptions.preset !== undefined ||
      cmdOptions.humor !== undefined ||
      cmdOptions.sarcasm !== undefined ||
      cmdOptions.honesty !== undefined ||
      cmdOptions.verbosity !== undefined ||
      cmdOptions.warmth !== undefined

    if (!hasUpdates) {
      const personality = getPersonalityConfig()
      console.log(chalk.bold('Current Personality Calibration:'))
      if (personality.preset) {
        console.log(`  Preset:    ${chalk.cyan(personality.preset)}`)
      }
      console.log(`  Humor:     ${chalk.yellow(personality.humor + '%')}`)
      console.log(`  Sarcasm:   ${chalk.magenta(personality.sarcasm + '%')}`)
      console.log(`  Honesty:   ${chalk.green(personality.honesty + '%')}`)
      console.log(`  Verbosity: ${chalk.blue(personality.verbosity + '%')}`)
      console.log(`  Warmth:    ${chalk.red(personality.warmth + '%')}`)
      return
    }

    const updates: Record<string, unknown> = {}
    if (cmdOptions.preset) {
      updates.preset = cmdOptions.preset
    }
    const traits = ['humor', 'sarcasm', 'honesty', 'verbosity', 'warmth'] as const
    for (const trait of traits) {
      if (cmdOptions[trait] !== undefined) {
        const parsed = parseInt(String(cmdOptions[trait]), 10)
        if (!isNaN(parsed)) {
          updates[trait] = parsed
        }
      }
    }

    const result = updatePersonalityConfig(updates)
    console.log(chalk.green(result.message))
  })

registerVoiceCommands(program)
registerHooksCommands(program)
registerRecipesCommands(program)

program
  .argument('[prompt...]', 'The prompt to send to the LLM')
  .option('-d, --debug', 'Show debug info')
  .option('--show-thinking', 'Show reasoning think tags from the LLM')
  .option('-m, --model <provider/model>', 'Override model to use (e.g. gemini/gemini-2.5-pro)')
  .option('--voice', 'Voice Hal responses aloud')
  .option('--listen', 'Enable always-on wake-word voice listening ("hal")')
  .option('--no-listen', 'Disable always-on wake-word voice listening')
  .action(async (promptParts) => {
    const config = loadConfig()
    const options = program.optsWithGlobals()
    const effectiveVoice = {
      ...config.voice,
      ...(options.voice ? { speakResponses: true } : {}),
      ...(options.listen !== undefined ? { listenEnabled: options.listen } : {})
    }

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
