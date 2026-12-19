import { Command } from 'commander'
import chalk from 'chalk'

import {
  getConfigPath,
  getSessionStoreConfig,
  loadConfig,
  setConfigValue
} from '../config'
import { getLastSessionId, listSessions } from './index'
import { SessionStore, createSessionStore } from './store'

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

function printStoreConfig(): void {
  const configPath = getConfigPath()
  const storeConfig = getSessionStoreConfig(loadConfig())
  if (!storeConfig) {
    console.log('No remote session store configured.')
    console.log(chalk.gray('Configure one with: hal sessions store set <git-url>'))
    return
  }
  console.log(chalk.bold('Configured remote session store:'))
  console.log(`  Type:          ${chalk.cyan(storeConfig.type)}`)
  console.log(`  URL:           ${chalk.cyan(storeConfig.url)}`)
  console.log(`  Branch:        ${chalk.cyan(storeConfig.branch)}`)
  if (storeConfig.cachePath) {
    console.log(`  Cache path:    ${chalk.gray(storeConfig.cachePath)}`)
  }
  if (storeConfig.identityFile) {
    console.log(`  Identity file: ${chalk.gray(storeConfig.identityFile)}`)
  }
  if (storeConfig.publicKey) {
    console.log(`  Public key:    ${chalk.gray(storeConfig.publicKey)}`)
  }
  if (storeConfig.sshOptions.length > 0) {
    console.log(`  SSH options:   ${chalk.gray(storeConfig.sshOptions.join(' '))}`)
  }
  console.log(chalk.gray(`  Config file:   ${configPath}`))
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

function printLocalSessions(): void {
  const sessions = listSessions()
  const lastId = getLastSessionId()
  if (sessions.length === 0) {
    console.log('No saved Hal sessions.')
    return
  }
  sessions.forEach((s) => {
    const marker = s.id === lastId ? chalk.green('*') : ' '
    const tabCount = s.tabs.length
    const tabLabel = `${tabCount} ${tabCount === 1 ? 'tab' : 'tabs'}`
    const runningApps = s.tabs
      .map(tab => tab.runningCommand)
      .filter((cmd): cmd is string => Boolean(cmd))
    const appsLabel = runningApps.length > 0 ? `  ${chalk.yellow(`[${runningApps.join(', ')}]`)}` : ''
    console.log(`${marker} ${chalk.cyan(s.id)}  ${chalk.gray(s.updatedAt)}  (${tabLabel})  ${s.cwd}${appsLabel}`)
  })
  console.log(chalk.gray('\nRestore with: hal -r (last, marked *) or hal --session <id>'))
}

export function registerSessionCommands(program: Command): void {
  const sessionsCmd = program
    .command('sessions')
    .description('List saved Hal sessions or sync them with a remote store')
    .action(() => {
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
        if (sessions.length === 0) {
          console.log(`No remote Hal sessions found in ${store.location}.`)
          return
        }
        sessions.forEach((s) => {
          const tabLabel = `${s.tabs} ${s.tabs === 1 ? 'tab' : 'tabs'}`
          const appsLabel = s.runningCommands && s.runningCommands.length > 0
            ? `  ${chalk.yellow(`[${s.runningCommands.join(', ')}]`)}`
            : ''
          console.log(`  ${chalk.cyan(s.id)}  ${chalk.gray(s.updatedAt)}  (${tabLabel})  ${s.cwd}${appsLabel}`)
        })
      } catch (err) {
        console.error(chalk.red((err as Error).message))
        process.exit(1)
      }
    })

  sessionsCmd
    .command('push <id>')
    .description('Push a saved local session to the remote session store')
    .action(async (id: string) => {
      try {
        const store = resolveConfiguredStore()
        const summary = await store.push(id)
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
    .description('Delete a session from the remote session store')
    .action(async (id: string) => {
      try {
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
