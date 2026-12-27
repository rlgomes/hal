#!/usr/bin/env node
import { Command } from 'commander'
import chalk from 'chalk'

import { getHalBuildInfo } from './build-info'
import {
  getHalDir,
  getRemotesConfig,
  getStatusBarPosition,
  initHal,
  loadConfig,
  resolveRemoteTarget,
  setHalDir
} from './config'
import { registerRecipesCommands } from './recipes/cli'
import { registerSessionCommands } from './sessions/cli'
import { registerSecurityCveCommands } from './cve/cli'
import { registerSecurityWatchCommands } from './watch/cli'
import { registerSecuritySigningCommands } from './signing'

import * as fs from 'fs'
import * as net from 'net'

const program = new Command()

program
  .name('hal')
  .description('CLI to connect unix tools to LLMs')
  .version(getHalBuildInfo().version)
  .enablePositionalOptions()
  .option('-c, --config <dir>', 'Alternate config directory')
  .hook('preAction', (thisCommand, actionCommand) => {
    const activeCommand = actionCommand || thisCommand
    const options = activeCommand.optsWithGlobals()
    for (const [key, value] of Object.entries(options)) {
      if (key === 'restore' || key === 'session' || key === 'daemon' || key === 'attach' || key === 'headlessHost' || key === 'host' || key === 'json') continue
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
    if (!hasConfigFile && activeCommand.name() !== 'init' && !fs.existsSync(halDir)) {
      const silentInit = Boolean(options.json) || activeCommand.name() === 'bridge' || Boolean(options.headlessHost)
      initHal(halDir, { silent: silentInit })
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
    const { ShellHistory } = await import('./shell/history')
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
  .command('messages')
  .description('View or clear Hal status-bar messages and state changes')
  .option('-n, --lines <count>', 'Maximum number of recent entries to show', '50')
  .option('-k, --kind <kind>', 'Filter by kind (message, state, alert)')
  .option('--clear', 'Clear logged Hal messages')
  .option('--older-than <hours>', 'Only clear entries older than specified hours')
  .option('--json', 'Output machine-readable JSON')
  .action(async (cmdOptions: { lines?: string, kind?: string, clear?: boolean, olderThan?: string, json?: boolean }) => {
    const { getMessagesConfig, loadConfig } = await import('./config')
    const { clearHalMessages, readHalMessages } = await import('./shell/messages')
    const retentionHours = getMessagesConfig(loadConfig()).retentionHours

    if (cmdOptions.clear || cmdOptions.olderThan !== undefined) {
      const olderThanHours = cmdOptions.olderThan !== undefined ? Number(cmdOptions.olderThan) : undefined
      const res = clearHalMessages({
        olderThanHours: olderThanHours !== undefined && Number.isFinite(olderThanHours) ? olderThanHours : undefined
      })
      if (cmdOptions.json) {
        console.log(JSON.stringify(res, null, 2))
        return
      }
      console.log(chalk.green(`Cleared ${res.removed} message(s) (${res.remaining} remaining).`))
      return
    }

    const limit = Math.max(1, parseInt(String(cmdOptions.lines ?? '50'), 10) || 50)
    const kind = cmdOptions.kind === 'message' || cmdOptions.kind === 'state' || cmdOptions.kind === 'alert'
      ? cmdOptions.kind
      : undefined
    const entries = readHalMessages({ retentionHours, kind, limit })
    if (cmdOptions.json) {
      console.log(JSON.stringify(entries, null, 2))
      return
    }
    if (entries.length === 0) {
      console.log(chalk.gray(`No Hal messages recorded in the last ${retentionHours}h.`))
      return
    }
    for (const entry of entries) {
      const tag = entry.kind === 'state'
        ? chalk.cyan(`[${entry.status || 'state'}]`)
        : chalk.yellow(`[${entry.kind}]`)
      const src = entry.source ? chalk.gray(` (${entry.source})`) : ''
      console.log(`${chalk.gray(entry.timestamp)} ${tag} ${entry.message}${src}`)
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
      const personality = getPersonalityConfig(loadConfig())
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

registerRecipesCommands(program)
registerSessionCommands(program)
registerSecurityCveCommands(program)
registerSecurityWatchCommands(program)
registerSecuritySigningCommands(program)

program
  .command('update')
  .description('Check for and install the latest Hal release from GitHub')
  .option('--check', 'Only check if a newer release is available without installing')
  .option('--version <tag>', 'Install a specific release tag (e.g. v0.2.0)')
  .action(async (options: { check?: boolean, version?: string }) => {
    const { checkForHalUpdate, runHalUpdate } = await import('./update')
    if (options.version) {
      const code = runHalUpdate({ version: options.version })
      process.exit(code)
    }

    const result = await checkForHalUpdate({ force: true })
    if (!result) {
      console.error(chalk.red('Could not check GitHub releases for updates.'))
      process.exit(1)
    }

    if (!result.updateAvailable) {
      console.log(chalk.green(`Hal v${result.currentVersion} is already up to date.`))
      return
    }

    console.log(chalk.yellow(`Update available: v${result.currentVersion} -> v${result.latestVersion}`))
    if (result.releaseUrl) {
      console.log(chalk.gray(result.releaseUrl))
    }

    if (options.check) {
      return
    }

    const code = runHalUpdate({ version: `v${result.latestVersion}` })
    process.exit(code)
  })

const configCmd = program
  .command('config')
  .description('Inspect or sync Hal configuration')

configCmd
  .command('show')
  .description('Show effective Hal configuration (defaults merged with user overrides)')
  .action(async () => {
    const YAML = await import('yaml')
    const { getConfigPath, getEffectiveConfig, getMissingConfigOptions } = await import('./config')
    const configPath = getConfigPath()
    const effective = getEffectiveConfig()
    const missing = getMissingConfigOptions(configPath)

    console.log(chalk.gray(`# Effective configuration (${configPath})`))
    console.log(YAML.stringify(effective).trimEnd())

    const missingCount = missing.missingSections.length + missing.missingSubKeys.length
    if (missingCount > 0) {
      console.log(chalk.yellow(`\n${missingCount} new config option(s) available in template. Run 'hal config sync' to add them as commented defaults.`))
    }
  })

configCmd
  .command('sync')
  .description('Append newly added commented config sections/options to your config.yaml without overwriting existing values')
  .action(async () => {
    const { syncConfigFile } = await import('./config')
    const result = syncConfigFile()

    if (!result.updated) {
      console.log(chalk.green(`Config is already up to date (${result.targetPath}).`))
      return
    }

    console.log(chalk.green(`Updated ${result.targetPath} with new commented defaults:`))
    for (const sec of result.addedSections) {
      console.log(`  + section: ${chalk.cyan(sec)}`)
    }
    for (const sub of result.addedSubKeys) {
      console.log(`  + option:  ${chalk.cyan(sub)}`)
    }
  })

async function resolveActiveLocalSessionId(id?: string): Promise<string> {
  const { isAttachSocketActive, isValidSessionId, listSessions } = await import('./sessions')
  const targetId = id?.trim()
  if (targetId) {
    if (!isValidSessionId(targetId)) {
      console.error(chalk.red(`Invalid session id "${targetId}".`))
      process.exit(1)
    }
    if (!isAttachSocketActive(targetId)) {
      console.error(chalk.red(`No active attachable Hal session named "${targetId}".`))
      process.exit(1)
    }
    return targetId
  }

  const activeSessions = listSessions().filter((meta) => isAttachSocketActive(meta.id))
  if (activeSessions.length === 0) {
    console.error(chalk.yellow('No active Hal sessions found. Start one with \'hal\' or \'hal --daemon\'.'))
    process.exit(1)
  }
  if (activeSessions.length > 1) {
    console.error(chalk.yellow('Multiple active Hal sessions found. Specify one with \'hal attach <id>\':'))
    for (const meta of activeSessions) {
      console.error(`  - ${chalk.cyan(meta.id)} (${meta.tabs.length} tab(s), ${meta.cwd})`)
    }
    process.exit(1)
  }
  return activeSessions[0].id
}

program
  .command('remotes')
  .description('List configured remote SSH host profiles')
  .action(() => {
    const remotes = getRemotesConfig(loadConfig())
    const entries = Object.entries(remotes)
    if (entries.length === 0) {
      console.log('No remote hosts configured. Add a \'remotes:\' section to ~/.hal/config.yaml.')
      return
    }
    for (const [name, profile] of entries) {
      const portPart = profile.port ? `:${profile.port}` : ''
      const binPart = profile.halBin !== 'hal' ? ` (${profile.halBin})` : ''
      console.log(`${chalk.cyan(name)} -> ${profile.host}${portPart}${chalk.gray(binPart)}`)
    }
  })

program
  .command('bridge [id]')
  .description('Bridge a running Hal session over stdio (used for remote SSH attach)')
  .action(async (id?: string) => {
    const [{ bridgeSessionToStdio }, { getSessionAttachSocketPath }] = await Promise.all([
      import('./shell/attach'),
      import('./sessions')
    ])
    const targetId = await resolveActiveLocalSessionId(id)
    await bridgeSessionToStdio(getSessionAttachSocketPath(targetId))
  })

program
  .command('notify [message...]')
  .description('Display a temporary banner message in the active Hal status bar')
  .option('-c, --color <color>', 'Banner text color (green, orange, yellow, red)')
  .option('-d, --duration <seconds>', 'Duration in seconds (default: 8, 0 to keep until replaced)')
  .option('--clear', 'Clear any active banner message')
  .action(async (messageParts: string[] = [], cmdOptions: { color?: string, duration?: string, clear?: boolean } = {}) => {
    const validColors = new Set(['green', 'orange', 'yellow', 'red'])
    if (cmdOptions.color !== undefined && !validColors.has(cmdOptions.color)) {
      console.error(chalk.red(`Invalid color "${cmdOptions.color}". Expected one of: green, orange, yellow, red.`))
      process.exit(1)
    }

    let ttlMs: number | undefined
    if (cmdOptions.duration !== undefined) {
      const seconds = Number(cmdOptions.duration)
      if (!Number.isFinite(seconds) || seconds < 0) {
        console.error(chalk.red(`Invalid duration "${cmdOptions.duration}". Expected a non-negative number of seconds.`))
        process.exit(1)
      }
      ttlMs = Math.round(seconds * 1000)
    }

    const message = cmdOptions.clear ? '' : messageParts.join(' ').trim()
    if (!cmdOptions.clear && !message) {
      console.error(chalk.red('Provide a message or pass --clear to dismiss the banner.'))
      process.exit(1)
    }

    const socketPath = process.env.HAL_SHELL_SOCKET
    if (!socketPath) {
      console.error(chalk.red('hal notify requires an active Hal shell (HAL_SHELL_SOCKET is not set).'))
      process.exit(1)
    }

    const payload = JSON.stringify({
      type: 'notify',
      message,
      ...(cmdOptions.color ? { color: cmdOptions.color } : {}),
      ...(ttlMs !== undefined ? { ttlMs } : {}),
      ...(process.env.HAL_SHELL_TOKEN ? { token: process.env.HAL_SHELL_TOKEN } : {})
    })

    await new Promise<void>((resolve) => {
      let failed = false
      const client = net.createConnection(socketPath, () => {
        client.write(payload)
        client.end()
      })
      client.on('close', () => {
        if (failed) process.exit(1)
        resolve()
      })
      client.on('error', (err) => {
        failed = true
        console.error(chalk.red(`Failed to notify Hal shell: ${err.message}`))
        resolve()
      })
    })
  })

program
  .command('attach [target] [id]')
  .description('Attach to a running local or remote Hal shell session')
  .option('-H, --host <target>', 'Attach to a session on a remote SSH host or configured remote profile')
  .action(async (target?: string, id?: string, cmdOptions?: { host?: string }) => {
    if (process.env.HAL_SHELL) {
      console.error(chalk.red('Nested shell sessions are not supported.'))
      process.exit(1)
    }
    const [{ attachToSession }, { attachToRemoteSession, parseRemoteAttachSpec }, { getSessionAttachSocketPath, isAttachSocketActive }] = await Promise.all([
      import('./shell/attach'),
      import('./shell/remote'),
      import('./sessions')
    ])

    const config = loadConfig()
    const spec = parseRemoteAttachSpec(
      target,
      id,
      cmdOptions?.host,
      getRemotesConfig(config),
      isAttachSocketActive
    )

    if (spec.remoteTarget) {
      const profile = resolveRemoteTarget(spec.remoteTarget, config)
      let result
      try {
        result = await attachToRemoteSession(profile, spec.sessionId)
      } catch (err) {
        console.error(chalk.red((err as Error).message))
        process.exit(1)
      }
      if (result.detached) {
        const sessionSuffix = spec.sessionId ? ` ${spec.sessionId}` : ''
        console.log(chalk.yellow(`Detached from remote Hal session on ${spec.remoteTarget}. Run 'hal attach --host ${spec.remoteTarget}${sessionSuffix}' to reattach.`))
      }
      return
    }

    const targetId = await resolveActiveLocalSessionId(spec.sessionId)
    const result = await attachToSession(getSessionAttachSocketPath(targetId))
    if (result.detached) {
      console.log(chalk.yellow(`Detached from Hal session ${targetId}. Run 'hal attach ${targetId}' to reattach.`))
    }
  })

program
  .argument('[prompt...]', 'The prompt to send to the LLM')
  .option('-d, --debug', 'Show debug info')
  .option('--show-thinking', 'Show reasoning think tags from the LLM')
  .option('-m, --model <provider/model>', 'Override model to use (e.g. gemini/gemini-2.5-pro)')
  .option('-r, --restore', 'Restore the last Hal shell session')
  .option('--session <id>', 'Start or restore the named Hal shell session')
  .option('--daemon', 'Run Hal shell session in a background daemon')
  .option('--no-attach', 'When used with --daemon, do not attach immediately')
  .option('-H, --host <target>', 'Start a daemon session on a remote SSH host or configured remote profile')
  .option('--json', 'Output machine-readable JSON when starting a background daemon with --no-attach')
  .option('--headless-host', 'Internal headless host mode')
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

    // Start Shell Mode if no input provided
    if (!input.trim()) {
      if (process.env.HAL_SHELL) {
        console.error(chalk.red('Nested shell sessions are not supported.'))
        process.exit(1)
      }

      if (options.host) {
        if (!options.daemon) {
          console.error(chalk.red('Option --host requires --daemon (or use \'hal attach --host <target>\' / \'hal sessions --host <target>\').'))
          process.exit(1)
        }
        const { attachToRemoteSession, startRemoteDaemon } = await import('./shell/remote')
        const profile = resolveRemoteTarget(String(options.host), config)
        let started
        try {
          started = await startRemoteDaemon(profile, {
            session: options.session ? String(options.session) : undefined,
            restore: Boolean(options.restore)
          })
        } catch (err) {
          console.error(chalk.red((err as Error).message))
          process.exit(1)
        }

        if (options.attach === false) {
          if (options.json) {
            console.log(JSON.stringify({ id: started.id, host: String(options.host) }))
          } else {
            console.log(chalk.green(`Started remote Hal session ${started.id} on ${options.host}. Run 'hal attach --host ${options.host} ${started.id}' to attach.`))
          }
          return
        }

        let result
        try {
          result = await attachToRemoteSession(profile, started.id)
        } catch (err) {
          console.error(chalk.red((err as Error).message))
          process.exit(1)
        }
        if (result.detached) {
          console.log(chalk.yellow(`Detached from remote Hal session on ${options.host}. Run 'hal attach --host ${options.host} ${started.id}' to reattach.`))
        }
        return
      }
      const [{ TabManager }, { getSessionAttachSocketPath, pruneExpiredSessions, resolveStartupSession }] = await Promise.all([
        import('./shell/tabs'),
        import('./sessions')
      ])
      const startup = resolveStartupSession({ restore: options.restore, session: options.session })
      if (!startup.ok) {
        console.error(chalk.red(startup.error))
        process.exit(1)
      }
      pruneExpiredSessions({ excludeIds: [startup.session.id] })
      if (startup.notice && !options.headlessHost && !options.json) {
        console.log(chalk.yellow(startup.notice))
      }

      if (options.daemon && !options.headlessHost) {
        const { spawn } = await import('child_process')
        const hostArgs = [
          process.argv[1],
          '--headless-host',
          '--session',
          startup.session.id,
          ...(options.config ? ['--config', String(options.config)] : [])
        ]
        const spawnEnv = { ...process.env }
        if (spawnEnv.FORCE_COLOR === undefined && spawnEnv.NO_COLOR === undefined && chalk.level > 0) {
          spawnEnv.FORCE_COLOR = String(chalk.level)
        }
        const child = spawn(process.execPath, hostArgs, {
          detached: true,
          stdio: 'ignore',
          env: spawnEnv
        })
        child.unref()

        const socketPath = getSessionAttachSocketPath(startup.session.id)
        const deadline = Date.now() + 5000
        while (!fs.existsSync(socketPath) && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 25))
        }
        if (!fs.existsSync(socketPath)) {
          console.error(chalk.red(`Timed out waiting for Hal daemon session "${startup.session.id}" to start.`))
          process.exit(1)
        }
        if (options.attach === false) {
          if (options.json) {
            console.log(JSON.stringify({ id: startup.session.id }))
          } else {
            console.log(chalk.green(`Started Hal session ${startup.session.id} in background. Run 'hal attach ${startup.session.id}' to attach.`))
          }
          return
        }
        const { attachToSession } = await import('./shell/attach')
        const result = await attachToSession(socketPath)
        if (result.detached) {
          console.log(chalk.yellow(`Detached from Hal session ${startup.session.id}. Run 'hal attach ${startup.session.id}' to reattach.`))
        }
        return
      }

      if (options.headlessHost && chalk.level === 0 && process.env.NO_COLOR === undefined && process.env.FORCE_COLOR === undefined) {
        chalk.level = 3
      }

      const savedCwd = startup.session.saved?.cwd
      const tabManager = new TabManager({
        shortcut: config.shortcut,
        shortcutModifiers: config.shortcutModifiers ?? config.shortcut_modifiers,
        permissions: config.permissions,
        security: config.security,
        statusBarPosition: getStatusBarPosition(config),
        tabs: config.tabs,
        tabModifier: config.tabModifier ?? config.tab_modifier,
        sessions: config.sessions,
        persistentSession: startup.session,
        headless: Boolean(options.headlessHost),
        ...(savedCwd && fs.existsSync(savedCwd) ? { cwd: savedCwd } : {})
      })
      await tabManager.start()
      return
    }

    if (process.env.HAL_SHELL_SOCKET) {
      const client = net.createConnection(process.env.HAL_SHELL_SOCKET, () => {
        client.write(JSON.stringify({
          type: 'query',
          query: input.trim(),
          ...(process.env.HAL_SHELL_TOKEN ? { token: process.env.HAL_SHELL_TOKEN } : {})
        }))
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
        security: config.security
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
