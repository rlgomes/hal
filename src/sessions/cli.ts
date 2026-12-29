import { Command } from 'commander'
import chalk from 'chalk'

import {
  getConfigPath,
  getSessionStoreConfig,
  loadConfig,
  resolveRemoteTarget,
  setConfigValue
} from '../config'
import {
  SessionMeta,
  deleteLocalSession,
  getLastSessionId,
  isAttachSocketActive,
  listSessions,
  loadSession,
  purgeLocalSessions,
  renameLocalSession
} from './index'
import { SessionStore, createSessionStore, purgeRemoteSessions } from './store'

interface StoreSetOptions {
  type?: string
  branch?: string
  path?: string
  identityFile?: string
  publicKey?: string
  sshOption?: string[]
}

function collectOption(value: string, previous: string[]): string[] {
  return [...previous, value]
}

function resolveConfiguredStore(): SessionStore {
  const storeConfig = getSessionStoreConfig(loadConfig())
  if (!storeConfig) {
    throw new Error(
      'No remote session store configured. Run \'hal sessions store set <url>\' or add sessions.store to ~/.hal/config.yaml.'
    )
  }
  return createSessionStore(storeConfig)
}

export function formatStoreConfig(
  storeConfig: ReturnType<typeof getSessionStoreConfig>,
  configPath?: string
): string {
  const lines: string[] = []
  if (!storeConfig) {
    lines.push('No remote session store configured.')
    lines.push(chalk.gray('Configure one with: hal sessions store set <git-url>'))
    return lines.join('\n')
  }
  lines.push(chalk.bold('Configured remote session store:'))
  lines.push(`  Type:          ${chalk.cyan(storeConfig.type)}`)
  lines.push(`  URL:           ${chalk.cyan(storeConfig.url)}`)
  lines.push(`  Branch:        ${chalk.cyan(storeConfig.branch)}`)
  if (storeConfig.cachePath) {
    lines.push(`  Cache path:    ${chalk.gray(storeConfig.cachePath)}`)
  }
  if (storeConfig.identityFile) {
    lines.push(`  Identity file: ${chalk.gray(storeConfig.identityFile)}`)
  }
  if (storeConfig.publicKey) {
    lines.push(`  Public key:    ${chalk.gray(storeConfig.publicKey)}`)
  }
  if (storeConfig.sshOptions.length > 0) {
    lines.push(`  SSH options:   ${chalk.gray(storeConfig.sshOptions.join(' '))}`)
  }
  if (configPath) {
    lines.push(chalk.gray(`  Config file:   ${configPath}`))
  }
  return lines.join('\n')
}

function printStoreConfig(): void {
  const configPath = getConfigPath()
  const storeConfig = getSessionStoreConfig(loadConfig())
  for (const line of formatStoreConfig(storeConfig, configPath).split('\n')) {
    console.log(line)
  }
}

export function configureSessionStore(
  url: string,
  options: StoreSetOptions = {},
  configPath?: string
): ReturnType<typeof getSessionStoreConfig> {
  const trimmedUrl = url.trim()
  const type = (options.type || 'git').trim().toLowerCase()
  const branch = (options.branch || 'main').trim()

  if (!trimmedUrl) {
    throw new Error('Session store URL cannot be empty.')
  }
  if (type !== 'git') {
    throw new Error(`Unsupported session store type "${type}". Supported types: git.`)
  }

  const nextStore: Record<string, unknown> = {
    type,
    url: trimmedUrl,
    branch: branch || 'main'
  }
  if (options.path?.trim()) {
    nextStore.path = options.path.trim()
  }
  if (options.identityFile?.trim()) {
    nextStore.identity_file = options.identityFile.trim()
  }
  if (options.publicKey?.trim()) {
    nextStore.public_key = options.publicKey.trim()
  }
  if (options.sshOption && options.sshOption.length > 0) {
    nextStore.ssh_options = options.sshOption
  }

  setConfigValue('sessions.store', JSON.stringify(nextStore), configPath)
  return getSessionStoreConfig(loadConfig(configPath))
}

export function formatSessionInfo(meta: SessionMeta, sourceLabel: string, active?: boolean): string {
  const statusLabel = active === undefined
    ? ''
    : (active ? chalk.green(' [active]') : chalk.gray(' [saved]'))
  const lines: string[] = [
    `${chalk.bold('Session:')} ${chalk.cyan(meta.id)}${statusLabel}  ${chalk.gray(`(${sourceLabel})`)}`,
    `  Created: ${chalk.gray(meta.createdAt)}`,
    `  Updated: ${chalk.gray(meta.updatedAt)}`,
    `  CWD:     ${meta.cwd}`,
    `  Tabs (${meta.tabs.length}):`
  ]
  meta.tabs.forEach((tab, index) => {
    const activeMarker = index === meta.activeTabIndex ? chalk.green('*') : ' '
    const namePart = tab.name ? ` (${tab.name})` : ''
    const cmdPart = tab.runningCommand ? `  ${chalk.yellow(`[${tab.runningCommand}]`)}` : ''
    const historyPart = chalk.gray(` (${tab.promptHistory.length} prompts)`)
    lines.push(`  ${activeMarker} ${index + 1}. ${chalk.cyan(tab.id)}${namePart}  ${tab.cwd}${cmdPart}${historyPart}`)
  })
  return lines.join('\n')
}

function printSessionInfo(meta: SessionMeta, sourceLabel: string, active?: boolean): void {
  console.log(formatSessionInfo(meta, sourceLabel, active))
}

export function formatLocalSessions(
  sessions: Array<{ id: string; updatedAt: string; tabs: number | unknown[] }>,
  lastId?: string | null
): string {
  const lines: string[] = []
  if (sessions.length === 0) {
    return 'No saved Hal sessions.'
  }
  sessions.forEach((s) => {
    const marker = s.id === lastId ? chalk.green('*') : ' '
    const tabCount = Array.isArray(s.tabs) ? s.tabs.length : s.tabs
    const tabLabel = `${tabCount} ${tabCount === 1 ? 'tab' : 'tabs'}`
    lines.push(`${marker} ${chalk.cyan(s.id)}  ${chalk.gray(s.updatedAt)}  (${tabLabel})`)
  })
  lines.push(chalk.gray('\nRestore with: hal -r (last, marked *) or hal --session <id>'))
  return lines.join('\n')
}

export function formatRemoteSessions(
  sessions: Array<{ id: string; updatedAt?: string; tabs: number }>,
  location: string
): string {
  if (sessions.length === 0) {
    return `No remote Hal sessions found in ${location}.`
  }
  return sessions.map((s) => {
    const tabLabel = `${s.tabs} ${s.tabs === 1 ? 'tab' : 'tabs'}`
    return `  ${chalk.cyan(s.id)}  ${chalk.gray(s.updatedAt || '')}  (${tabLabel})`
  }).join('\n')
}

function printLocalSessions(): void {
  const sessions = listSessions()
  const lastId = getLastSessionId()
  console.log(formatLocalSessions(sessions, lastId))
}

export function registerSessionCommands(program: Command): void {
  program.enablePositionalOptions()
  const sessionsCmd = program
    .command('sessions')
    .alias('session')
    .description('List saved Hal sessions or sync them with a remote store')
    .option('-H, --host <target>', 'List sessions on a remote SSH host or configured remote profile')
    .option('--json', 'Output sessions as JSON')
    .action(async (cmdOptions: { host?: string; json?: boolean }) => {
      if (cmdOptions.host) {
        const { listRemoteSessions } = await import('../shell/remote')
        const profile = resolveRemoteTarget(cmdOptions.host, loadConfig())
        let remoteSessions
        try {
          remoteSessions = await listRemoteSessions(profile)
        } catch (err) {
          console.error(chalk.red((err as Error).message))
          process.exit(1)
        }
        if (cmdOptions.json) {
          console.log(JSON.stringify(remoteSessions))
          return
        }
        if (remoteSessions.length === 0) {
          console.log(`No saved Hal sessions found on ${cmdOptions.host}.`)
          return
        }
        for (const meta of remoteSessions) {
          const tabLabel = meta.tabs === 1 ? '1 tab' : `${meta.tabs} tabs`
          const datePart = meta.updatedAt ? `  ${chalk.gray(meta.updatedAt)}` : ''
          console.log(`  ${chalk.cyan(meta.id)}${datePart}  (${tabLabel})`)
        }
        return
      }

      if (cmdOptions.json) {
        const summaries = listSessions().map(meta => ({
          id: meta.id,
          active: isAttachSocketActive(meta.id),
          tabs: meta.tabs.length,
          cwd: meta.cwd,
          updatedAt: meta.updatedAt
        }))
        console.log(JSON.stringify(summaries))
        return
      }

      printLocalSessions()
    })

  sessionsCmd
    .command('remote')
    .alias('remote-ls')
    .description('List sessions stored in the remote session store')
    .option('--json', 'Output remote sessions as JSON')
    .action(async (cmdOptions: { json?: boolean }) => {
      try {
        const store = resolveConfiguredStore()
        const sessions = await store.list()

        if (cmdOptions.json) {
          console.log(JSON.stringify(sessions))
          return
        }
        console.log(formatRemoteSessions(sessions, store.location))
      } catch (err) {
        console.error(chalk.red((err as Error).message))
        process.exit(1)
      }
    })

  sessionsCmd
    .command('info [id]')
    .description('Show detailed metadata for a saved local session (or remote with --remote)')
    .option('-r, --remote', 'Inspect the session from the remote session store')
    .option('--json', 'Output session details as JSON')
    .action(async (id: string | undefined, cmdOptions: { remote?: boolean; json?: boolean }) => {
      try {
        const targetId = (id?.trim() || process.env.HAL_SESSION_ID?.trim() || '')
        if (!targetId) {
          throw new Error('No session id provided and no active HAL_SESSION_ID is set.')
        }
        if (cmdOptions.remote) {
          const store = resolveConfiguredStore()
          const meta = await store.info(targetId)
          if (!meta) {
            console.error(chalk.yellow(`Remote session "${targetId}" not found in ${store.location}.`))
            process.exit(1)
          }
          if (cmdOptions.json) {
            console.log(JSON.stringify(meta))
            return
          }
          printSessionInfo(meta, store.location)
          return
        }
        const saved = loadSession(targetId)
        if (!saved) {
          console.error(chalk.yellow(`Local session "${targetId}" not found.`))
          process.exit(1)
        }
        const active = isAttachSocketActive(targetId)
        if (cmdOptions.json) {
          console.log(JSON.stringify({ ...saved, active }))
          return
        }
        printSessionInfo(saved, 'local', active)
      } catch (err) {
        console.error(chalk.red((err as Error).message))
        process.exit(1)
      }
    })

  sessionsCmd
    .command('push [id]')
    .description('Push a saved local session to the remote session store')
    .action(async (id: string | undefined) => {
      try {
        const targetId = (id?.trim() || process.env.HAL_SESSION_ID?.trim() || '')
        if (!targetId) {
          throw new Error('No session id provided and no active HAL_SESSION_ID is set.')
        }
        const store = resolveConfiguredStore()
        const summary = await store.push(targetId)
        const tabLabel = `${summary.tabs} ${summary.tabs === 1 ? 'tab' : 'tabs'}`
        console.log(chalk.green(`Pushed session ${chalk.cyan(summary.id)} (${tabLabel}) to ${store.location}.`))
      } catch (err) {
        console.error(chalk.red((err as Error).message))
        process.exit(1)
      }
    })

  sessionsCmd
    .command('pull <id>')
    .description('Pull a session from the remote session store')
    .option('-f, --force', 'Overwrite an existing local session with the same id')
    .action(async (id: string, cmdOptions: { force?: boolean }) => {
      try {
        const store = resolveConfiguredStore()
        const meta = await store.pull(id, { force: Boolean(cmdOptions.force) })
        const tabLabel = `${meta.tabs.length} ${meta.tabs.length === 1 ? 'tab' : 'tabs'}`
        console.log(chalk.green(`Pulled session ${chalk.cyan(meta.id)} (${tabLabel}) from ${store.location}.`))
        console.log(chalk.gray(`Restore with: hal --session ${meta.id}`))
      } catch (err) {
        console.error(chalk.red((err as Error).message))
        process.exit(1)
      }
    })

  sessionsCmd
    .command('delete <id>')
    .alias('rm')
    .description('Delete a session from the remote session store (or locally with --local)')
    .option('-l, --local', 'Delete the saved local session instead of the remote copy')
    .action(async (id: string, cmdOptions: { local?: boolean }) => {
      try {
        if (cmdOptions.local) {
          const deleted = deleteLocalSession(id)
          if (!deleted) {
            console.error(chalk.yellow(`Local session "${id}" not found.`))
            process.exit(1)
          }
          console.log(chalk.green(`Deleted local session ${chalk.cyan(id.trim())}.`))
          return
        }
        const store = resolveConfiguredStore()
        const deleted = await store.delete(id)
        if (!deleted) {
          console.error(chalk.yellow(`Remote session "${id}" not found in ${store.location}.`))
          process.exit(1)
        }
        console.log(chalk.green(`Deleted remote session ${chalk.cyan(id)} from ${store.location}.`))
      } catch (err) {
        console.error(chalk.red((err as Error).message))
        process.exit(1)
      }
    })

  sessionsCmd
    .command('rename <old-id> <new-id>')
    .alias('mv')
    .description('Rename a saved local session (or a remote session with --remote)')
    .option('-r, --remote', 'Rename the session in the remote session store instead of locally')
    .action(async (oldId: string, newId: string, cmdOptions: { remote?: boolean }) => {
      try {
        if (cmdOptions.remote) {
          const store = resolveConfiguredStore()
          const summary = await store.rename(oldId.trim(), newId.trim())
          console.log(chalk.green(`Renamed remote session ${chalk.cyan(oldId.trim())} -> ${chalk.cyan(summary.id)} in ${store.location}.`))
          return
        }
        const meta = renameLocalSession(oldId, newId)
        console.log(chalk.green(`Renamed local session ${chalk.cyan(oldId.trim())} -> ${chalk.cyan(meta.id)}.`))
      } catch (err) {
        console.error(chalk.red((err as Error).message))
        process.exit(1)
      }
    })

  sessionsCmd
    .command('purge')
    .aliases(['prune', 'clean'])
    .description('Purge older inactive saved local sessions (or remote sessions with --remote)')
    .option('-d, --days <days>', 'Delete sessions older than this many days (defaults to sessions.retention_days)')
    .option('-a, --all', 'Delete all inactive saved sessions regardless of age')
    .option('-n, --dry-run', 'Show which sessions would be purged without deleting them')
    .option('-r, --remote', 'Purge older sessions from the remote session store instead of locally')
    .action(async (cmdOptions: { days?: string; all?: boolean; dryRun?: boolean; remote?: boolean }) => {
      try {
        const parsedDays = cmdOptions.days !== undefined ? Number(cmdOptions.days) : undefined
        if (parsedDays !== undefined && (!Number.isFinite(parsedDays) || parsedDays <= 0)) {
          throw new Error('--days must be a positive number.')
        }

        if (cmdOptions.remote) {
          const store = resolveConfiguredStore()
          const result = await purgeRemoteSessions(store, {
            days: parsedDays,
            all: cmdOptions.all,
            dryRun: cmdOptions.dryRun
          })
          if (result.cutoffDays === 0) {
            console.log(chalk.gray('Session retention pruning is disabled (retention_days <= 0). Pass --days <n> or --all.'))
            return
          }
          if (result.purged.length === 0) {
            console.log(chalk.gray(`No remote sessions matched purge criteria in ${store.location}.`))
            return
          }
          const verb = result.dryRun ? 'Would purge' : 'Purged'
          console.log(chalk.green(`${verb} ${result.purged.length} remote session(s) from ${store.location}: ${result.purged.map(id => chalk.cyan(id)).join(', ')}`))
          return
        }

        const result = purgeLocalSessions({
          days: parsedDays,
          all: cmdOptions.all,
          dryRun: cmdOptions.dryRun
        })
        if (result.cutoffDays === 0) {
          console.log(chalk.gray('Session retention pruning is disabled (retention_days <= 0). Pass --days <n> or --all.'))
          return
        }
        if (result.purged.length === 0) {
          const activeNote = result.skippedActive.length > 0
            ? ` (skipped ${result.skippedActive.length} active)`
            : ''
          console.log(chalk.gray(`No local sessions matched purge criteria${activeNote}.`))
          return
        }
        const verb = result.dryRun ? 'Would purge' : 'Purged'
        console.log(chalk.green(`${verb} ${result.purged.length} local session(s): ${result.purged.map(id => chalk.cyan(id)).join(', ')}`))
        if (result.skippedActive.length > 0) {
          console.log(chalk.gray(`Skipped active session(s): ${result.skippedActive.join(', ')}`))
        }
      } catch (err) {
        console.error(chalk.red((err as Error).message))
        process.exit(1)
      }
    })

  const storeCmd = sessionsCmd
    .command('store')
    .description('View or configure the remote session store')
    .action(() => {
      printStoreConfig()
    })

  storeCmd
    .command('show')
    .description('Show the currently configured remote session store')
    .action(() => {
      printStoreConfig()
    })

  storeCmd
    .command('set <url>')
    .description('Configure a remote session store (e.g. git+ssh repo URL)')
    .option('-t, --type <type>', 'Store backend type (default: git)', 'git')
    .option('-b, --branch <branch>', 'Git branch to store sessions on (default: main)', 'main')
    .option('-p, --path <dir>', 'Local clone cache directory')
    .option('-i, --identity-file <file>', 'SSH identity file to use for git+ssh and decryption')
    .option('--public-key <file>', 'SSH public key file to use for session encryption (defaults to <identity-file>.pub)')
    .option('--ssh-option <option>', 'Extra SSH option (repeatable)', collectOption, [])
    .action((url: string, cmdOptions: StoreSetOptions) => {
      try {
        const configured = configureSessionStore(url, cmdOptions)
        console.log(chalk.green(`Configured ${configured?.type} session store: ${chalk.cyan(configured?.url)} (branch: ${configured?.branch}).`))
      } catch (err) {
        console.error(chalk.red((err as Error).message))
        process.exit(1)
      }
    })

  storeCmd
    .command('unset')
    .alias('clear')
    .alias('remove')
    .description('Remove the remote session store configuration')
    .action(() => {
      setConfigValue('sessions.store', 'unset')
      console.log(chalk.green('Removed remote session store configuration.'))
    })
}
