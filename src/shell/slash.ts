import * as fs from 'fs'
import chalk from 'chalk'
import {
  addAllowedCommand,
  addBlockedCommand,
  getConfigPath,
  getMessagesConfig,
  getRemotesConfig,
  getSessionStoreConfig,
  getSigningSecurityConfig,
  listAllowedCommands,
  listBlockedCommands,
  loadConfig,
  removeAllowedCommand,
  removeBlockedCommand,
  resolveRemoteTarget,
  setConfigValue,
  syncConfigFile
} from '../config'
import {
  getCachedCveSummary,
  ignoreCveId,
  runCveScan,
  unignoreCveId
} from '../cve'
import { formatFindingLine } from '../cve/cli'
import {
  clearCveServiceLogs,
  getCveServiceStatus,
  readCveServiceLogs,
  startCveService,
  stopCveService
} from '../cve/service'
import {
  RecipeManager,
  RecipeRunResult,
  getRecipeLogPath,
  resolveRecipeCommand,
  runRecipeInBackground
} from '../recipes'
import {
  deleteLocalSession,
  getLastSessionId,
  isAttachSocketActive,
  listSessions,
  loadSession,
  purgeLocalSessions,
  renameLocalSession
} from '../sessions'
import { configureSessionStore } from '../sessions/cli'
import { createSessionStore, purgeRemoteSessions } from '../sessions/store'
import { verifySecurityState } from '../signing'
import {
  buildWatchBaseline,
  clearWatchLogs,
  ignoreWatchFingerprint,
  readWatchBaseline,
  readWatchLogs,
  runWatchSweep,
  WatchCollectorId,
  WatchSeverity
} from '../watch'
import { getAllSecurityServicesStatus } from '../tools/security'
import {
  getWatchServiceStatus,
  startWatchService,
  stopWatchService
} from '../watch/service'
import { formatEventLine } from '../watch/cli'
import { ShellHistory } from './history'
import { clearHalMessages, readHalMessages } from './messages'
import { listRemoteSessions as listSshHostSessions } from './remote'

export interface SlashCommandContext {
  configPath?: string
  sessionId?: string
  getCwd: () => string
  history: ShellHistory
  addChatPrompt: (prompt: string) => void
  addChatResponse: (response: string) => void
  say: (message: string, options?: { color?: 'green' | 'orange' | 'yellow' | 'red'; ttlMs?: number }) => void
  onRecipeComplete?: (result: RecipeRunResult) => void
  onSignPrompt?: () => Promise<void>
}

export function tokenizeSlashArgs(input: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quote: '"' | '\'' | null = null
  let escaped = false

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (escaped) {
      current += ch
      escaped = false
      continue
    }
    if (ch === '\\' && quote !== '\'') {
      escaped = true
      continue
    }
    if (quote) {
      if (ch === quote) {
        quote = null
      } else {
        current += ch
      }
      continue
    }
    if (ch === '"' || ch === '\'') {
      quote = ch
      continue
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current)
        current = ''
      }
      continue
    }
    current += ch
  }
  if (current.length > 0) {
    tokens.push(current)
  }
  return tokens
}

function getFlagValue(args: string[], flags: string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (flags.includes(arg) && i + 1 < args.length) {
      return args[i + 1]
    }
    for (const flag of flags) {
      if (arg.startsWith(`${flag}=`)) {
        return arg.slice(flag.length + 1)
      }
    }
  }
  return undefined
}

function hasFlag(args: string[], flags: string[]): boolean {
  return args.some((arg) => flags.includes(arg))
}

function stripFlags(args: string[], valueFlags: string[], booleanFlags: string[]): string[] {
  const positional: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (booleanFlags.includes(arg)) {
      continue
    }
    if (valueFlags.includes(arg)) {
      i++
      continue
    }
    if (valueFlags.some((f) => arg.startsWith(`${f}=`))) {
      continue
    }
    positional.push(arg)
  }
  return positional
}

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function colorizeLogLines(lines: string[]): string {
  return lines.map((line) => {
    if (/^===\s*\[.*\]/.test(line)) {
      return chalk.cyan(line)
    }
    if (/\b(error|failed|fatal|critical|tamper|alert)\b/i.test(line)) {
      return chalk.red(line)
    }
    if (/\b(warn|warning|high|medium)\b/i.test(line)) {
      return chalk.yellow(line)
    }
    const tsMatch = line.match(/^(\[?\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}:\d{2}[^\s\]]*\]?)(.*)$/)
    if (tsMatch) {
      return `${chalk.gray(tsMatch[1])}${tsMatch[2]}`
    }
    return line
  }).join('\n')
}

function handleHistorySlash(args: string[], ctx: SlashCommandContext): void {
  const olderThanStr = getFlagValue(args, ['--older-than'])
  const beforeDate = getFlagValue(args, ['--before'])
  const isClear = args[0]?.toLowerCase() === 'clear' || hasFlag(args, ['--clear', '--all']) || olderThanStr !== undefined || beforeDate !== undefined

  if (!isClear) {
    const entries = ctx.history.getAllHistory()
    if (entries.length === 0) {
      ctx.addChatResponse('No command history recorded for today.')
      return
    }
    const limit = /^\d+$/.test(args[0] || '') ? Math.max(1, parseInt(args[0], 10)) : 20
    const lines = entries.slice(-limit).map((e) => `${chalk.gray(e.timestamp)}  ${chalk.cyan(e.input)}`)
    ctx.addChatResponse(lines.join('\n'))
    return
  }

  let olderThanDays: number | undefined
  if (olderThanStr !== undefined) {
    const parsed = parseInt(olderThanStr, 10)
    if (!Number.isNaN(parsed)) {
      olderThanDays = parsed
    }
  }
  const isAll = hasFlag(args, ['--all']) || args.includes('all') || (olderThanDays === undefined && !beforeDate)
  const result = ctx.history.clearHistory({
    all: isAll,
    olderThanDays,
    beforeDate
  })
  if (result.deletedFolders.length === 0) {
    ctx.addChatResponse('No command history files found matching the criteria.')
    return
  }
  const plural = result.deletedFolders.length === 1 ? 'day' : 'days'
  const entryPlural = result.deletedEntriesCount === 1 ? 'entry' : 'entries'
  ctx.addChatResponse(`Cleared command history for ${result.deletedFolders.length} ${plural} (${result.deletedEntriesCount} ${entryPlural} removed): ${result.deletedFolders.join(', ')}`)
}

function handleMessagesSlash(args: string[], ctx: SlashCommandContext): void {
  const retentionHours = getMessagesConfig(loadConfig(ctx.configPath)).retentionHours
  const olderThanStr = getFlagValue(args, ['--older-than'])
  const isClear = args[0]?.toLowerCase() === 'clear' || hasFlag(args, ['--clear']) || olderThanStr !== undefined

  if (isClear) {
    const olderThanHours = olderThanStr !== undefined ? Number(olderThanStr) : undefined
    const res = clearHalMessages({
      olderThanHours: olderThanHours !== undefined && Number.isFinite(olderThanHours) ? olderThanHours : undefined
    })
    ctx.addChatResponse(`Cleared ${res.removed} message(s) (${res.remaining} remaining).`)
    return
  }

  const linesStr = getFlagValue(args, ['-n', '--lines']) || (/^\d+$/.test(args[0] || '') ? args[0] : undefined)
  const limit = Math.max(1, parseInt(linesStr || '50', 10) || 50)
  const rawKind = getFlagValue(args, ['-k', '--kind'])
  const kind = rawKind === 'message' || rawKind === 'state' || rawKind === 'alert' ? rawKind : undefined
  const entries = readHalMessages({ retentionHours, kind, limit })
  if (entries.length === 0) {
    ctx.addChatResponse(`No Hal messages recorded in the last ${retentionHours}h.`)
    return
  }
  const lines = entries.map((entry) => {
    const tag = entry.kind === 'state'
      ? chalk.cyan(`[${entry.status || 'state'}]`)
      : entry.kind === 'alert'
        ? chalk.red(`[${entry.kind}]`)
        : chalk.yellow(`[${entry.kind}]`)
    const src = entry.source ? chalk.gray(` (${entry.source})`) : ''
    return `${chalk.gray(entry.timestamp)} ${tag} ${entry.message}${src}`
  })
  ctx.addChatResponse(lines.join('\n'))
}

function handleAllowSlash(args: string[], ctx: SlashCommandContext): void {
  const removeTarget = getFlagValue(args, ['-r', '--remove'])
  if (removeTarget) {
    ctx.addChatResponse(removeAllowedCommand(removeTarget, ctx.configPath).message)
    return
  }
  const first = args[0]?.toLowerCase()
  if (first === 'remove' && args.length >= 2) {
    ctx.addChatResponse(removeAllowedCommand(args.slice(1).join(' '), ctx.configPath).message)
    return
  }
  if (args.length === 0 || first === 'list' || hasFlag(args, ['-l', '--list'])) {
    const { configured, defaults } = listAllowedCommands(ctx.configPath)
    const lines: string[] = []
    if (configured.length === 0) {
      lines.push(chalk.yellow('No custom auto-run commands configured in settings.'))
    } else {
      lines.push(chalk.green('Configured auto-run commands:'))
      configured.forEach((c) => lines.push(`  - ${chalk.cyan(c)}`))
    }
    lines.push('')
    lines.push(chalk.gray('Default read-only commands (always auto-run):'))
    defaults.sort().forEach((c) => lines.push(`  - ${chalk.gray(c)}`))
    ctx.addChatResponse(lines.join('\n'))
    return
  }
  ctx.addChatResponse(addAllowedCommand(args.join(' '), ctx.configPath).message)
}

function handleBlockSlash(args: string[], ctx: SlashCommandContext): void {
  const removeTarget = getFlagValue(args, ['-r', '--remove'])
  if (removeTarget) {
    ctx.addChatResponse(removeBlockedCommand(removeTarget, ctx.configPath).message)
    return
  }
  const first = args[0]?.toLowerCase()
  if (first === 'remove' && args.length >= 2) {
    ctx.addChatResponse(removeBlockedCommand(args.slice(1).join(' '), ctx.configPath).message)
    return
  }
  if (args.length === 0 || first === 'list' || hasFlag(args, ['-l', '--list'])) {
    const blocked = listBlockedCommands(ctx.configPath)
    if (blocked.length === 0) {
      ctx.addChatResponse('No blocked commands configured in settings.')
      return
    }
    ctx.addChatResponse([chalk.red('Blocked commands:'), ...blocked.map((c) => `  - ${chalk.red(c)}`)].join('\n'))
    return
  }
  ctx.addChatResponse(addBlockedCommand(args.join(' '), ctx.configPath).message)
}

function handleRemotesSlash(ctx: SlashCommandContext): void {
  const remotes = getRemotesConfig(loadConfig(ctx.configPath))
  const entries = Object.entries(remotes)
  if (entries.length === 0) {
    ctx.addChatResponse('No remote hosts configured. Add a \'remotes:\' section to ~/.hal/config.yaml.')
    return
  }
  const lines = entries.map(([name, profile]) => {
    const portPart = profile.port ? `:${profile.port}` : ''
    const binPart = profile.halBin !== 'hal' ? chalk.gray(` (${profile.halBin})`) : ''
    return `${chalk.cyan(name)} -> ${profile.host}${portPart}${binPart}`
  })
  ctx.addChatResponse(lines.join('\n'))
}

function handleNotifySlash(args: string[], ctx: SlashCommandContext): void {
  const validColors = new Set(['green', 'orange', 'yellow', 'red'])
  const color = getFlagValue(args, ['-c', '--color'])
  if (color !== undefined && !validColors.has(color)) {
    ctx.addChatResponse(`Invalid color "${color}". Expected one of: green, orange, yellow, red.`)
    return
  }

  const durationStr = getFlagValue(args, ['-d', '--duration'])
  let ttlMs: number | undefined
  if (durationStr !== undefined) {
    const seconds = Number(durationStr)
    if (!Number.isFinite(seconds) || seconds < 0) {
      ctx.addChatResponse(`Invalid duration "${durationStr}". Expected a non-negative number of seconds.`)
      return
    }
    ttlMs = Math.round(seconds * 1000)
  }

  const clearRequested = hasFlag(args, ['--clear']) || (args.length === 1 && args[0].toLowerCase() === 'clear')
  const positional = stripFlags(args, ['-c', '--color', '-d', '--duration'], ['--clear'])
  const message = clearRequested ? '' : positional.join(' ').trim()

  if (!clearRequested && !message) {
    ctx.addChatResponse('Usage: /notify [-c <green|orange|yellow|red>] [-d <seconds>] <message> | /notify --clear')
    return
  }

  ctx.say(message, {
    ...(color ? { color: color as 'green' | 'orange' | 'yellow' | 'red' } : {}),
    ...(ttlMs !== undefined ? { ttlMs } : {})
  })
  ctx.addChatResponse(clearRequested ? 'Cleared status bar banner.' : `Displayed banner: ${message}`)
}

function handleRecipesSlash(args: string[], ctx: SlashCommandContext): void {
  const manager = new RecipeManager()
  const sub = (args[0] || 'list').toLowerCase()
  const rest = args.slice(1)

  if (sub === 'list' || sub === 'ls') {
    const recipes = manager.getAll()
    if (recipes.length === 0) {
      ctx.addChatResponse('No recipes saved yet. Add one with: /recipes add <name> "<command>"')
      return
    }
    const lines = [chalk.green('Saved recipes:')]
    for (const r of recipes) {
      const autoBadge = r.autoRun ? chalk.green(' [auto-run]') : ''
      const paramsBadge = r.params && r.params.length > 0 ? chalk.magenta(` [params: ${r.params.join(', ')}]`) : ''
      lines.push(`  - ${chalk.cyan(r.name)}${autoBadge}${paramsBadge}: ${r.description}`)
      lines.push(`    ${chalk.gray(r.command)}`)
    }
    ctx.addChatResponse(lines.join('\n'))
    return
  }

  if (sub === 'add') {
    const description = getFlagValue(rest, ['-d', '--description'])
    const autoRun = hasFlag(rest, ['--auto-run'])
    const positional = stripFlags(rest, ['-d', '--description'], ['--auto-run'])
    if (positional.length < 2) {
      ctx.addChatResponse('Usage: /recipes add <name> "<command>" [-d "<description>"] [--auto-run]')
      return
    }
    const [name, ...cmdParts] = positional
    const saved = manager.save({
      name,
      command: cmdParts.join(' '),
      description,
      autoRun
    })
    ctx.addChatResponse(`Saved recipe "${saved.name}": ${saved.command}`)
    return
  }

  if (sub === 'remove' || sub === 'rm') {
    const name = rest[0]
    if (!name) {
      ctx.addChatResponse('Usage: /recipes remove <name>')
      return
    }
    const removed = manager.delete(name)
    ctx.addChatResponse(removed ? `Deleted recipe "${name}".` : `Recipe "${name}" not found.`)
    return
  }

  if (sub === 'auto-run') {
    const [name, state] = rest
    if (!name || !state) {
      ctx.addChatResponse('Usage: /recipes auto-run <name> <on|off>')
      return
    }
    const norm = state.toLowerCase()
    const enable = norm === 'on' || norm === 'true' || norm === 'yes'
    const disable = norm === 'off' || norm === 'false' || norm === 'no'
    if (!enable && !disable) {
      ctx.addChatResponse('State must be "on" or "off".')
      return
    }
    const updated = manager.setAutoRun(name, enable)
    ctx.addChatResponse(
      updated
        ? `Recipe "${updated.name}" auto-run is now ${enable ? 'enabled' : 'disabled'}.`
        : `Recipe "${name}" not found.`
    )
    return
  }

  if (sub === 'run') {
    const positional = stripFlags(rest, [], ['-y', '--yes'])
    const name = positional[0]
    if (!name) {
      ctx.addChatResponse('Usage: /recipes run <name> [key=value...]')
      return
    }
    const recipe = manager.find(name)
    if (!recipe) {
      ctx.addChatResponse(`Recipe "${name}" not found.`)
      return
    }
    const params: Record<string, string> = {}
    for (const pair of positional.slice(1)) {
      const eq = pair.indexOf('=')
      if (eq > 0) {
        params[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim()
      }
    }
    const resolved = resolveRecipeCommand(recipe, params)
    if (resolved.missingParams.length > 0) {
      ctx.addChatResponse(`Missing required parameters: ${resolved.missingParams.join(', ')}`)
      return
    }
    const handle = runRecipeInBackground({
      recipe,
      command: resolved.command,
      cwd: ctx.getCwd(),
      onComplete: ctx.onRecipeComplete
    })
    ctx.addChatResponse(`Started recipe "${recipe.name}" in the background (${handle.command}). Logging to ${handle.logPath}.`)
    return
  }

  if (sub === 'logs') {
    const linesStr = getFlagValue(rest, ['-n', '--lines'])
    const count = Math.max(1, parseInt(linesStr || '50', 10) || 50)
    const logPath = getRecipeLogPath()
    if (!fs.existsSync(logPath)) {
      ctx.addChatResponse(`No recipe logs yet (${logPath}).`)
      return
    }
    const tail = fs.readFileSync(logPath, 'utf8').split('\n').slice(-count)
    ctx.addChatResponse(`${chalk.gray(`Log file: ${logPath}`)}\n${colorizeLogLines(tail)}`)
    return
  }

  ctx.addChatResponse('Usage: /recipes [list | add <name> "<cmd>" | remove <name> | auto-run <name> <on|off> | run <name> [k=v...] | logs]')
}

function formatSessionInfoText(meta: ReturnType<typeof listSessions>[number], sourceLabel: string, active?: boolean): string {
  const statusLabel = active === undefined ? '' : (active ? ' [active]' : ' [saved]')
  const lines = [
    `Session: ${meta.id}${statusLabel} (${sourceLabel})`,
    `  Created: ${meta.createdAt}`,
    `  Updated: ${meta.updatedAt}`,
    `  CWD:     ${meta.cwd}`,
    `  Tabs (${meta.tabs.length}):`
  ]
  meta.tabs.forEach((tab, idx) => {
    const marker = idx === meta.activeTabIndex ? '*' : ' '
    const namePart = tab.name ? ` (${tab.name})` : ''
    const cmdPart = tab.runningCommand ? ` [${tab.runningCommand}]` : ''
    lines.push(`  ${marker} ${idx + 1}. ${tab.id}${namePart}  ${tab.cwd}${cmdPart} (${tab.promptHistory.length} prompts)`)
  })
  return lines.join('\n')
}

async function handleSessionsSlash(args: string[], ctx: SlashCommandContext): Promise<void> {
  const hostTarget = getFlagValue(args, ['-H', '--host'])
  const sub = (args[0] || 'list').toLowerCase()
  const rest = args.slice(1)

  const resolveStore = () => {
    const storeConfig = getSessionStoreConfig(loadConfig(ctx.configPath))
    if (!storeConfig) {
      throw new Error('No remote session store configured. Run \'/sessions store set <url>\' first.')
    }
    return createSessionStore(storeConfig)
  }

  if (sub === 'list' || sub.startsWith('-')) {
    if (hostTarget) {
      const cfg = loadConfig(ctx.configPath)
      const profile = resolveRemoteTarget(hostTarget, cfg)
      const remoteSessions = await listSshHostSessions(profile)
      if (remoteSessions.length === 0) {
        ctx.addChatResponse(`No Hal sessions found on ${hostTarget}.`)
        return
      }
      const lines = remoteSessions.map((s) => `${s.active ? '*' : ' '} ${s.id}  ${s.updatedAt}  (${s.tabs} tab(s), ${s.cwd})`)
      ctx.addChatResponse(lines.join('\n'))
      return
    }
    const sessions = listSessions()
    const lastId = getLastSessionId()
    if (sessions.length === 0) {
      ctx.addChatResponse('No saved Hal sessions.')
      return
    }
    const lines = sessions.map((s) => {
      const marker = s.id === lastId ? chalk.green('*') : ' '
      const tabLabel = `${s.tabs.length} ${s.tabs.length === 1 ? 'tab' : 'tabs'}`
      return `${marker} ${chalk.cyan(s.id)}  ${chalk.gray(s.updatedAt)}  (${tabLabel})`
    })
    ctx.addChatResponse(lines.join('\n'))
    return
  }

  if (sub === 'remote' || sub === 'remote-ls') {
    const store = resolveStore()
    const remote = await store.list()
    if (remote.length === 0) {
      ctx.addChatResponse('No sessions found in the remote session store.')
      return
    }
    const lines = remote.map((s) => `${s.id}  ${s.updatedAt}  (${s.tabs.length} tab(s))  ${s.cwd}`)
    ctx.addChatResponse(lines.join('\n'))
    return
  }

  if (sub === 'info') {
    const isRemote = hasFlag(rest, ['-r', '--remote'])
    const positional = stripFlags(rest, [], ['-r', '--remote'])
    const targetId = positional[0] || ctx.sessionId || getLastSessionId()
    if (!targetId) {
      ctx.addChatResponse('No session id specified and no saved sessions found.')
      return
    }
    if (isRemote) {
      const meta = await resolveStore().getInfo(targetId)
      ctx.addChatResponse(formatSessionInfoText(meta, 'remote'))
      return
    }
    const meta = loadSession(targetId)
    if (!meta) {
      ctx.addChatResponse(`Local session "${targetId}" not found.`)
      return
    }
    ctx.addChatResponse(formatSessionInfoText(meta, 'local', isAttachSocketActive(targetId)))
    return
  }

  if (sub === 'push') {
    const targetId = rest[0] || ctx.sessionId
    if (!targetId) {
      ctx.addChatResponse('No session id specified and no active session found.')
      return
    }
    const res = await resolveStore().push(targetId)
    ctx.addChatResponse(`Encrypted and pushed session "${res.id}" to remote store (${res.bytes} bytes).`)
    return
  }

  if (sub === 'pull') {
    const force = hasFlag(rest, ['-f', '--force'])
    const positional = stripFlags(rest, [], ['-f', '--force'])
    if (!positional[0]) {
      ctx.addChatResponse('Usage: /sessions pull <id> [-f|--force]')
      return
    }
    const res = await resolveStore().pull(positional[0], { force })
    ctx.addChatResponse(`Pulled and decrypted session "${res.meta.id}" (${res.meta.tabs.length} tab(s)).`)
    return
  }

  if (sub === 'rename' || sub === 'mv') {
    const isRemote = hasFlag(rest, ['-r', '--remote'])
    const positional = stripFlags(rest, [], ['-r', '--remote'])
    if (positional.length < 2) {
      ctx.addChatResponse('Usage: /sessions rename <old-id> <new-id> [-r|--remote]')
      return
    }
    const [oldId, newId] = positional
    if (isRemote) {
      const meta = await resolveStore().rename(oldId, newId)
      ctx.addChatResponse(`Renamed remote session "${oldId}" to "${meta.id}".`)
      return
    }
    const meta = renameLocalSession(oldId, newId)
    ctx.addChatResponse(`Renamed local session "${oldId}" to "${meta.id}".`)
    return
  }

  if (sub === 'delete' || sub === 'rm') {
    const isLocal = hasFlag(rest, ['-l', '--local'])
    const positional = stripFlags(rest, [], ['-l', '--local'])
    if (!positional[0]) {
      ctx.addChatResponse('Usage: /sessions delete <id> [-l|--local]')
      return
    }
    const id = positional[0]
    if (isLocal) {
      deleteLocalSession(id)
      ctx.addChatResponse(`Deleted local session "${id}".`)
      return
    }
    await resolveStore().delete(id)
    ctx.addChatResponse(`Deleted remote session "${id}".`)
    return
  }

  if (sub === 'purge' || sub === 'prune' || sub === 'clean') {
    const isRemote = hasFlag(rest, ['-r', '--remote'])
    const all = hasFlag(rest, ['-a', '--all'])
    const dryRun = hasFlag(rest, ['-n', '--dry-run'])
    const daysStr = getFlagValue(rest, ['-d', '--days'])
    const days = daysStr !== undefined ? Number(daysStr) : undefined
    const res = isRemote
      ? await purgeRemoteSessions(resolveStore(), { days, all, dryRun })
      : purgeLocalSessions({ days, all, dryRun })
    const prefix = dryRun ? 'Would purge' : 'Purged'
    ctx.addChatResponse(`${prefix} ${res.purged.length} ${isRemote ? 'remote' : 'local'} session(s).`)
    return
  }

  if (sub === 'store') {
    const storeSub = (rest[0] || 'show').toLowerCase()
    const storeRest = rest.slice(1)
    if (storeSub === 'show') {
      const cfg = getSessionStoreConfig(loadConfig(ctx.configPath))
      if (!cfg) {
        ctx.addChatResponse('No remote session store configured. Set one with: /sessions store set <url>')
        return
      }
      const lines = [
        chalk.bold('Configured remote session store:'),
        `  Type:          ${chalk.cyan(cfg.type)}`,
        `  URL:           ${chalk.cyan(cfg.url)}`,
        `  Branch:        ${chalk.cyan(cfg.branch)}`
      ]
      if (cfg.cachePath) lines.push(`  Cache path:    ${chalk.gray(cfg.cachePath)}`)
      if (cfg.identityFile) lines.push(`  Identity file: ${chalk.gray(cfg.identityFile)}`)
      if (cfg.publicKey) lines.push(`  Public key:    ${chalk.gray(cfg.publicKey)}`)
      if (cfg.sshOptions.length > 0) lines.push(`  SSH options:   ${chalk.gray(cfg.sshOptions.join(' '))}`)
      lines.push(chalk.gray(`  Config file:   ${ctx.configPath || getConfigPath()}`))
      ctx.addChatResponse(lines.join('\n'))
      return
    }
    if (storeSub === 'unset' || storeSub === 'clear' || storeSub === 'remove') {
      setConfigValue('sessions.store', 'unset', ctx.configPath)
      ctx.addChatResponse('Removed remote session store configuration.')
      return
    }
    if (storeSub === 'set') {
      const positional = stripFlags(storeRest, ['--type', '--branch', '--path', '--identity-file', '--public-key', '--ssh-option'], [])
      if (!positional[0]) {
        ctx.addChatResponse('Usage: /sessions store set <url> [--branch <branch>] [--identity-file <file>] [--public-key <file>]')
        return
      }
      const sshOption = getFlagValue(storeRest, ['--ssh-option'])
      const configured = configureSessionStore(
        positional[0],
        {
          type: getFlagValue(storeRest, ['--type']),
          branch: getFlagValue(storeRest, ['--branch']),
          path: getFlagValue(storeRest, ['--path']),
          identityFile: getFlagValue(storeRest, ['--identity-file']),
          publicKey: getFlagValue(storeRest, ['--public-key']),
          ...(sshOption ? { sshOption: [sshOption] } : {})
        },
        ctx.configPath
      )
      ctx.addChatResponse(`Configured remote session store: ${configured?.url} (branch: ${configured?.branch})`)
      return
    }
  }

  ctx.addChatResponse('Usage: /sessions [list | remote | info [id] | push [id] | pull <id> | rename <old> <new> | delete <id> | purge | store [show|set|unset]]')
}

async function handleSecuritySlash(args: string[], ctx: SlashCommandContext): Promise<void> {
  const sub = (args[0] || 'status').toLowerCase()
  const rest = args.slice(1)

  if (sub === 'status') {
    const status = getAllSecurityServicesStatus({ configPath: ctx.configPath })
    const cveText = status.cve.running
      ? chalk.green(`running (PID ${status.cve.pid})`)
      : chalk.yellow('stopped')
    const watchText = status.watch.running
      ? chalk.green(`running (PID ${status.watch.pid})`)
      : chalk.yellow('stopped')
    const signingText = !status.signing.enabled
      ? chalk.yellow('disabled (run "hal security sign init" to enable)')
      : status.signing.allValid
        ? chalk.green(`verified (${status.signing.mode}, ${status.signing.targets.length} artifacts)`)
        : chalk.red(`FAILED (${status.signing.mode}) — ${status.signing.summary}`)
    const lines = [
      chalk.bold('Hal Security Services:'),
      `  CVE Service:    ${cveText} (interval ${status.cve.intervalMinutes}m, osv-scanner: ${status.cve.osvScannerAvailable ? 'available' : 'not installed'}, workspaces: ${status.cve.trackedWorkspaces.length})`,
      `  Watch Service:  ${watchText} (interval ${status.watch.intervalSeconds}s, watchers: ${status.watch.watchers.join(', ') || 'none'})`,
      `  Policy Signing: ${signingText}`
    ]
    ctx.addChatResponse(lines.join('\n'))
    return
  }

  if (sub === 'sign') {
    const cfg = loadConfig(ctx.configPath)
    if (!getSigningSecurityConfig(cfg).enabled) {
      ctx.addChatResponse('Security signing is disabled. Run "hal security sign init" from your shell to enable it.')
      return
    }
    const verifyOnly = hasFlag(rest, ['--verify'])
    const verification = verifySecurityState({ config: cfg, configPath: ctx.configPath })
    if (verifyOnly || !verification.tampered) {
      ctx.addChatResponse(verification.summary)
      return
    }
    if (ctx.onSignPrompt) {
      await ctx.onSignPrompt()
    } else {
      ctx.addChatResponse(verification.summary)
    }
    return
  }

  if (sub === 'cve') {
    const cveSub = (rest[0] || 'status').toLowerCase()
    const cveRest = rest.slice(1)
    if (cveSub === 'check') {
      const positional = stripFlags(cveRest, [], ['--no-toolchain', '--no-brew', '--json'])
      const report = await runCveScan({
        workspacePath: positional[0] || ctx.getCwd(),
        includeToolchain: !hasFlag(cveRest, ['--no-toolchain']),
        includeBrew: !hasFlag(cveRest, ['--no-brew']),
        configPath: ctx.configPath
      })
      if (!report.osvScanner.available) {
        ctx.addChatResponse([
          chalk.yellow(`osv-scanner is not installed (checked "${report.osvScanner.binaryPath}").`),
          chalk.cyan(report.osvScanner.installHint),
          chalk.gray(report.osvScanner.disableHint)
        ].join('\n'))
        return
      }
      const lines = [chalk.bold(`CVE Scan (${report.workspacePath})`)]
      if (report.totalFindings === 0) {
        lines.push(chalk.green('No matching vulnerabilities found.'))
        ctx.addChatResponse(lines.join('\n'))
        return
      }
      if (report.workspaceFindings.length > 0) {
        lines.push(chalk.bold(`\nWorkspace (${report.workspaceFindings.length}):`))
        report.workspaceFindings.forEach((f) => lines.push(formatFindingLine(f)))
      }
      if (report.toolchainFindings.length > 0) {
        lines.push(chalk.bold(`\nToolchain & OS Packages (${report.toolchainFindings.length}):`))
        report.toolchainFindings.forEach((f) => lines.push(formatFindingLine(f)))
      }
      ctx.addChatResponse(lines.join('\n'))
      return
    }
    if (cveSub === 'list') {
      const positional = stripFlags(cveRest, [], ['--json'])
      const summary = getCachedCveSummary({
        workspacePath: positional[0] || ctx.getCwd(),
        configPath: ctx.configPath
      })
      const all = [...summary.workspaceFindings, ...summary.toolchainFindings]
      if (all.length === 0) {
        const lines = [chalk.green('No cached CVE findings for this workspace.')]
        if (summary.lastScannedAt) lines.push(chalk.gray(`Last scanned: ${summary.lastScannedAt}`))
        ctx.addChatResponse(lines.join('\n'))
        return
      }
      const lines = [chalk.bold(`Cached CVE Findings (${all.length}):`), ...all.map(formatFindingLine)]
      ctx.addChatResponse(lines.join('\n'))
      return
    }
    if (cveSub === 'ignore' && cveRest[0]) {
      const reason = getFlagValue(cveRest, ['--reason'])
      const res = ignoreCveId(cveRest[0], reason)
      ctx.addChatResponse(res.added ? chalk.green(`Ignored ${res.entry.id}.`) : chalk.yellow(`${res.entry.id} is already ignored.`))
      return
    }
    if (cveSub === 'unignore' && cveRest[0]) {
      const removed = unignoreCveId(cveRest[0])
      const upper = cveRest[0].trim().toUpperCase()
      ctx.addChatResponse(removed ? chalk.green(`Removed ${upper} from ignored CVEs.`) : chalk.yellow(`${upper} was not in the ignored list.`))
      return
    }
    if (cveSub === 'start') {
      const res = startCveService({ configPath: ctx.configPath })
      ctx.addChatResponse(res.started ? chalk.green(res.message) : chalk.yellow(res.message))
      return
    }
    if (cveSub === 'stop') {
      const res = stopCveService()
      ctx.addChatResponse(res.stopped ? chalk.green(res.message) : chalk.yellow(res.message))
      return
    }
    if (cveSub === 'status') {
      const status = getCveServiceStatus({ configPath: ctx.configPath })
      const lines = [
        chalk.bold('Hal CVE Background Service:'),
        `  Status:       ${status.running ? chalk.green(`running (PID ${status.pid})`) : chalk.yellow('stopped')}`,
        `  osv-scanner:  ${status.osvScannerAvailable ? chalk.green('available') : chalk.yellow('not installed')}`,
        `  Interval:     ${status.intervalMinutes}m`,
        `  Workspaces:   ${status.trackedWorkspaces.length}`
      ]
      if (status.lastCycleAt) lines.push(`  Last cycle:   ${status.lastCycleAt}`)
      if (status.logFile) lines.push(`  Log file:     ${chalk.gray(status.logFile)}`)
      ctx.addChatResponse(lines.join('\n'))
      return
    }
    if (cveSub === 'enabled' || cveSub === 'disabled') {
      const enabled = cveSub === 'enabled'
      setConfigValue('security.cve.enabled', enabled, ctx.configPath)
      if (!enabled) {
        const stopRes = stopCveService()
        ctx.addChatResponse(chalk.yellow(`Disabled CVE monitoring.${stopRes.stopped ? ` ${stopRes.message}` : ''}`))
      } else {
        ctx.addChatResponse(chalk.green('Enabled CVE monitoring.'))
      }
      return
    }
    if (cveSub === 'logs') {
      if (hasFlag(cveRest, ['--clear'])) {
        const res = clearCveServiceLogs()
        ctx.addChatResponse(res.cleared
          ? chalk.green(`Cleared CVE scanner logs (${res.logFile}).`)
          : chalk.gray('No CVE scanner log file to clear.'))
        return
      }
      const limit = Math.max(1, parseInt(getFlagValue(cveRest, ['-n', '--lines']) || '50', 10) || 50)
      const res = readCveServiceLogs({ limit })
      if (res.lines.length === 0) {
        ctx.addChatResponse(chalk.green('No CVE scanner logs recorded yet.'))
        return
      }
      ctx.addChatResponse(`${chalk.gray(`Log file: ${res.logFile}`)}\n${colorizeLogLines(res.lines)}`)
      return
    }
  }

  if (sub === 'watch') {
    const watchSub = (rest[0] || 'status').toLowerCase()
    const watchRest = rest.slice(1)
    if (watchSub === 'start') {
      const res = startWatchService({ configPath: ctx.configPath })
      ctx.addChatResponse(res.started ? chalk.green(res.message) : chalk.yellow(res.message))
      return
    }
    if (watchSub === 'stop') {
      const res = stopWatchService()
      ctx.addChatResponse(res.stopped ? chalk.green(res.message) : chalk.yellow(res.message))
      return
    }
    if (watchSub === 'status') {
      const status = getWatchServiceStatus({ configPath: ctx.configPath })
      const lines = [
        chalk.bold('Hal Security Watch Service:'),
        `  Status:           ${status.running ? chalk.green(`running (PID ${status.pid})`) : chalk.yellow('stopped')}`,
        `  Watchers:         ${status.watchers.join(', ') || 'none'}`,
        `  Interval:         ${status.intervalSeconds}s`,
        `  Shell notify:     ${status.notifyInShell ? chalk.green('active (HAL_SHELL_SOCKET set)') : chalk.gray('inactive (not in Hal shell)')}`
      ]
      if (status.lastCycleAt) lines.push(`  Last sweep:       ${status.lastCycleAt}`)
      lines.push(`  Events log:       ${chalk.gray(status.eventsFile)}`)
      lines.push(`  Service log:      ${chalk.gray(status.logFile)}`)
      ctx.addChatResponse(lines.join('\n'))
      return
    }
    if (watchSub === 'enabled' || watchSub === 'disabled') {
      const enabled = watchSub === 'enabled'
      setConfigValue('security.watch.enabled', enabled, ctx.configPath)
      if (!enabled) {
        const stopRes = stopWatchService()
        ctx.addChatResponse(chalk.yellow(`Disabled security watch.${stopRes.stopped ? ` ${stopRes.message}` : ''}`))
      } else {
        ctx.addChatResponse(chalk.green('Enabled security watch.'))
      }
      return
    }
    if (watchSub === 'once') {
      const watcher = getFlagValue(watchRest, ['-w', '--watcher']) as WatchCollectorId | undefined
      const res = await runWatchSweep({
        configPath: ctx.configPath,
        watchers: watcher ? [watcher] : undefined
      })
      const lines = [chalk.bold(`Security Watch Sweep (${res.watchersRun.join(', ')})`)]
      if (res.events.length === 0) {
        lines.push(chalk.green('No new security events detected.'))
      } else {
        res.events.forEach((ev) => lines.push(formatEventLine(ev)))
      }
      ctx.addChatResponse(lines.join('\n'))
      return
    }
    if (watchSub === 'logs') {
      if (hasFlag(watchRest, ['--clear'])) {
        const olderThanStr = getFlagValue(watchRest, ['--older-than'])
        const olderThanDays = olderThanStr !== undefined ? Number(olderThanStr) : undefined
        const res = clearWatchLogs({ olderThanDays })
        ctx.addChatResponse(chalk.green(`Removed ${res.removed} security watch event(s) (${res.remaining} remaining).`))
        return
      }
      const limit = Math.max(1, parseInt(getFlagValue(watchRest, ['-n', '--lines']) || '50', 10) || 50)
      const severity = getFlagValue(watchRest, ['-s', '--severity']) as WatchSeverity | undefined
      const watcher = getFlagValue(watchRest, ['-w', '--watcher']) as WatchCollectorId | undefined
      const events = readWatchLogs({ limit, severity, watcher })
      if (events.length === 0) {
        ctx.addChatResponse(chalk.green('No matching security watch events recorded.'))
        return
      }
      const lines = [chalk.bold(`Security Watch Events (${events.length}):`), ...events.map(formatEventLine)]
      ctx.addChatResponse(lines.join('\n'))
      return
    }
    if (watchSub === 'baseline') {
      const action = (watchRest[0] || 'show').toLowerCase()
      if (action === 'update') {
        const baseline = buildWatchBaseline({ configPath: ctx.configPath })
        ctx.addChatResponse(chalk.green(`Updated security watch baseline (${baseline.ports.length} ports, ${baseline.persistence.length} persistence entries).`))
        return
      }
      const baseline = readWatchBaseline()
      if (!baseline) {
        ctx.addChatResponse(chalk.yellow('No baseline recorded yet. Run "/security watch baseline update" or "/security watch once".'))
        return
      }
      ctx.addChatResponse([
        chalk.bold(`Security Watch Baseline (updated ${baseline.updatedAt}):`),
        `  Listening ports:      ${baseline.ports.length}`,
        `  Persistence entries:  ${baseline.persistence.length}`,
        `  Known auth IPs:       ${baseline.knownAuthIps.length}`
      ].join('\n'))
      return
    }
    if (watchSub === 'ignore' && watchRest[0]) {
      const reason = getFlagValue(watchRest, ['--reason'])
      const res = ignoreWatchFingerprint(watchRest[0], reason)
      ctx.addChatResponse(res.added
        ? chalk.green(`Ignored fingerprint ${res.entry.fingerprint}.`)
        : chalk.yellow(`Fingerprint ${res.entry.fingerprint} is already ignored.`))
      return
    }
  }

  ctx.addChatResponse('Usage: /security [status | sign [--verify] | cve <check|list|ignore|unignore|start|stop|status|logs|enabled|disabled> | watch <start|stop|status|once|logs|baseline|ignore|enabled|disabled>]')
}

export function handleConfigSyncSlash(ctx: SlashCommandContext): void {
  const result = syncConfigFile(ctx.configPath)
  if (!result.updated) {
    ctx.addChatResponse(`Config is already up to date (${result.targetPath || getConfigPath()}).`)
    return
  }
  const lines = [`Updated ${result.targetPath} with new commented defaults:`]
  result.addedSections.forEach((s) => lines.push(`  + section: ${s}`))
  result.addedSubKeys.forEach((k) => lines.push(`  + option:  ${k}`))
  ctx.addChatResponse(lines.join('\n'))
}

const SYNC_SLASH_HANDLERS: Record<string, (args: string[], ctx: SlashCommandContext) => void> = {
  '/history': handleHistorySlash,
  '/messages': handleMessagesSlash,
  '/allow': handleAllowSlash,
  '/block': handleBlockSlash,
  '/remotes': (_args, ctx) => handleRemotesSlash(ctx),
  '/notify': handleNotifySlash,
  '/recipes': handleRecipesSlash,
  '/recipe': handleRecipesSlash
}

const ASYNC_SLASH_HANDLERS: Record<string, (args: string[], ctx: SlashCommandContext) => Promise<void>> = {
  '/sessions': handleSessionsSlash,
  '/session': handleSessionsSlash,
  '/security': handleSecuritySlash
}

export function handleExtendedSlashCommand(query: string, ctx: SlashCommandContext): boolean {
  const trimmed = query.trim()
  if (!trimmed.startsWith('/')) {
    return false
  }
  const tokens = tokenizeSlashArgs(trimmed)
  if (tokens.length === 0) {
    return false
  }
  const command = tokens[0].toLowerCase()
  const args = tokens.slice(1)

  const syncHandler = SYNC_SLASH_HANDLERS[command]
  if (syncHandler) {
    ctx.addChatPrompt(trimmed)
    try {
      syncHandler(args, ctx)
    } catch (err) {
      ctx.addChatResponse(`Error: ${formatError(err)}`)
    }
    return true
  }

  const asyncHandler = ASYNC_SLASH_HANDLERS[command]
  if (asyncHandler) {
    ctx.addChatPrompt(trimmed)
    void asyncHandler(args, ctx).catch((err) => {
      ctx.addChatResponse(`Error: ${formatError(err)}`)
    })
    return true
  }

  return false
}
