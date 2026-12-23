import * as fs from 'fs'
import * as path from 'path'

import {
  SavedTabAppState,
  normalizeAppState,
  resolveBuiltInAppRestoreCommand
} from './restore'
import {
  ResolvedSessionsConfig,
  getHalDir,
  getSessionsConfig
} from '../config'
import {
  generateSessionId,
  getSessionManifest,
  isProcessAlive
} from '../mcp/registry'

const SESSION_FILE = 'session.json'
const SCREEN_FILE = 'screen.ansi'
const TABS_DIR = 'tabs'
const ACTIVE_PID_FILE = 'active.pid'
const LAST_SESSION_FILE = 'last'
const MAX_PROMPT_HISTORY = 500
const SESSION_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/
const SAFE_SHELL_ARG_REGEX = /^[a-zA-Z0-9_./:@%+=,-]+$/
const ENV_ASSIGNMENT_REGEX = /^[A-Za-z_][A-Za-z0-9_]*=/
const RESTORE_INTERPRETERS = new Set([
  'node',
  'nodejs',
  'python',
  'python3',
  'ruby',
  'perl',
  'php',
  'bash',
  'sh',
  'zsh',
  'bun',
  'deno',
  'tsx'
])

interface SavedTabMeta {
  id: string
  cwd: string
  promptHistory: string[]
  name?: string
  runningCommand?: string
  appState?: SavedTabAppState
}

export interface SavedTab extends SavedTabMeta {
  screen: string
}

export interface SessionTabSaveRequest {
  id: string
  cwd: string
  promptHistory: string[]
  name?: string
  screen?: string
  runningCommand?: string
  appState?: SavedTabAppState
}

export interface SavedSplitState {
  direction: 'horizontal' | 'vertical'
  firstIndex: number
  secondIndex: number
}

export interface SessionMeta {
  id: string
  cwd: string
  promptHistory: string[]
  runningCommand?: string
  appState?: SavedTabAppState
  activeTabIndex: number
  splitState?: SavedSplitState
  tabs: SavedTabMeta[]
  createdAt: string
  updatedAt: string
}

export interface SavedSession extends SessionMeta {
  screen: string
  tabs: SavedTab[]
}

export interface SessionSaveRequest {
  id: string
  cwd?: string
  promptHistory?: string[]
  screen?: string
  runningCommand?: string
  appState?: SavedTabAppState
  activeTabIndex?: number
  splitState?: SavedSplitState
  tabs?: SessionTabSaveRequest[]
}

export interface ResolveRestoredCommandOptions {
  tabStateDir?: string
  appState?: SavedTabAppState
}

export interface PersistentSessionOptions {
  id: string
  saved?: SavedSession | null
}

export interface StartupSessionRequest {
  restore?: boolean
  session?: string
}

export type StartupSessionResult =
  | { ok: true, session: PersistentSessionOptions, notice?: string }
  | { ok: false, error: string }

export function getSavedSessionsDir(): string {
  return process.env.HAL_SESSIONS_DIR || path.join(getHalDir(), 'sessions')
}

export function isValidSessionId(id: string): boolean {
  return SESSION_ID_REGEX.test(id)
}

export function getSessionDir(id: string): string {
  if (!isValidSessionId(id)) {
    throw new Error(`Invalid session id "${id}": use letters, digits, '.', '_' or '-' (max 64 chars)`)
  }
  return path.join(getSavedSessionsDir(), id)
}

export function getSessionConversationsDir(id: string): string {
  return path.join(getSessionDir(id), 'conversations')
}

export function getSessionAppsDir(id: string): string {
  return path.join(getSessionDir(id), 'apps')
}

export function getSessionAttachSocketPath(id: string): string {
  return path.join(getSessionDir(id), 'attach.sock')
}

export function isAttachSocketActive(id: string): boolean {
  return isSessionActive(id) && fs.existsSync(getSessionAttachSocketPath(id))
}

export function getSessionTabDir(sessionId: string, tabId: string): string {
  if (!isValidSessionId(tabId)) {
    throw new Error(`Invalid tab id "${tabId}": use letters, digits, '.', '_' or '-' (max 64 chars)`)
  }
  return path.join(getSessionDir(sessionId), TABS_DIR, tabId)
}

export function getSessionTabConversationsDir(sessionId: string, tabId: string): string {
  return path.join(getSessionTabDir(sessionId, tabId), 'conversations')
}

export function getSessionTabAppsDir(sessionId: string, tabId: string): string {
  return path.join(getSessionTabDir(sessionId, tabId), 'apps')
}

export interface SessionEvent {
  timestamp: string
  event: string
  [key: string]: unknown
}

function getSessionEventLogPath(id: string): string {
  return path.join(getSessionDir(id), 'events.jsonl')
}

export function appendSessionEvent(
  sessionId: string,
  event: Omit<SessionEvent, 'timestamp'>
): void {
  const logPath = getSessionEventLogPath(sessionId)
  const dir = path.dirname(logPath)
  const entry: SessionEvent = {
    timestamp: new Date().toISOString(),
    ...event
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.appendFileSync(logPath, `${JSON.stringify(entry)}\n`, { encoding: 'utf-8', mode: 0o600 })
}

let atomicWriteCounter = 0

export function writeFileAtomic(filePath: string, content: string, mode = 0o600): void {
  const dir = path.dirname(filePath)
  const tmpPath = `${filePath}.tmp.${process.pid}.${++atomicWriteCounter}`

  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.writeFileSync(tmpPath, content, { encoding: 'utf-8', mode })
  fs.renameSync(tmpPath, filePath)
}

function normalizePromptHistory(history: unknown): string[] {
  return Array.isArray(history) ? history.filter((entry): entry is string => typeof entry === 'string') : []
}

export function normalizeRunningCommand(command: unknown): string | undefined {
  if (typeof command !== 'string') {
    return undefined
  }
  // eslint-disable-next-line no-control-regex
  const cleaned = command.replace(/[\r\n\t]+/g, ' ').replace(/[\x00-\x1F\x7F]/g, '').trim()
  return cleaned || undefined
}

export function formatShellArgs(args: string[]): string {
  return args
    .filter(arg => arg.length > 0)
    .map(arg => SAFE_SHELL_ARG_REGEX.test(arg) ? arg : `'${arg.replace(/'/g, '\'\\\'\'')}'`)
    .join(' ')
}

interface ParsedCommandToken {
  text: string
  start: number
  end: number
}

function parseCommandTokens(command: string): ParsedCommandToken[] {
  const tokens: ParsedCommandToken[] = []
  let i = 0

  while (i < command.length) {
    while (i < command.length && /\s/.test(command[i])) {
      i++
    }
    if (i >= command.length) break

    const start = i
    let text = ''
    let quote: '\'' | '"' | null = null

    while (i < command.length) {
      const ch = command[i]
      if (quote) {
        if (ch === '\\' && quote === '"' && i + 1 < command.length) {
          text += command[i + 1]
          i += 2
          continue
        }
        if (ch === quote) {
          quote = null
          i++
          continue
        }
        text += ch
        i++
      } else if (ch === '\'' || ch === '"') {
        quote = ch
        i++
      } else if (ch === '\\' && i + 1 < command.length) {
        text += command[i + 1]
        i += 2
      } else if (/\s/.test(ch)) {
        break
      } else {
        text += ch
        i++
      }
    }

    tokens.push({ text, start, end: i })
  }

  return tokens
}

export function extractCommandProgram(command: string): { program: string, args: string } | null {
  const normalized = normalizeRunningCommand(command)
  if (!normalized) return null

  const tokens = parseCommandTokens(normalized)
  let index = 0

  while (index < tokens.length && ENV_ASSIGNMENT_REGEX.test(tokens[index].text)) {
    index++
  }
  if (index >= tokens.length) return null

  let program = path.basename(tokens[index].text).replace(/^-+/, '').toLowerCase()
  if (program === 'env') {
    index++
    while (index < tokens.length) {
      const tok = tokens[index].text
      if (tok === '-u' || tok === '--unset') {
        index += 2
        continue
      }
      if (tok.startsWith('-') || ENV_ASSIGNMENT_REGEX.test(tok)) {
        index++
        continue
      }
      break
    }
    if (index >= tokens.length) return null
    program = path.basename(tokens[index].text).replace(/^-+/, '').toLowerCase()
  }

  const isInterpreter = RESTORE_INTERPRETERS.has(program) || /^python3?\.\d+$/.test(program)
  if (isInterpreter && index + 1 < tokens.length && !tokens[index + 1].text.startsWith('-')) {
    const scriptName = path.basename(tokens[index + 1].text).replace(/^-+/, '').toLowerCase()
    if (scriptName) {
      index++
      program = scriptName
    }
  }

  if (!program) return null
  const args = normalized.slice(tokens[index].end).trim()
  return { program, args }
}

export function resolveRestoredCommand(
  runningCommand: string | undefined,
  config?: ResolvedSessionsConfig,
  options?: ResolveRestoredCommandOptions
): string | null {
  const resolvedConfig = config ?? getSessionsConfig()
  if (!resolvedConfig.restoreApps) {
    return null
  }
  const normalized = normalizeRunningCommand(runningCommand)
  if (!normalized) {
    return null
  }
  const parsed = extractCommandProgram(normalized)
  if (!parsed) {
    return null
  }
  const override = resolvedConfig.restoreCommands[parsed.program]
  if (override) {
    if (override.includes('{{command}}') || override.includes('{{args}}')) {
      const withArgs = parsed.args
        ? override.replace(/\{\{args\}\}/g, parsed.args)
        : override.replace(/\s*\{\{args\}\}/g, '')
      const expanded = withArgs.replace(/\{\{command\}\}/g, normalized).trim()
      return expanded || null
    }
    return override
  }
  if (resolvedConfig.restorePrograms.includes('*') || resolvedConfig.restorePrograms.includes(parsed.program)) {
    const builtIn = resolveBuiltInAppRestoreCommand({
      program: parsed.program,
      args: parsed.args,
      rawCommand: normalized,
      tabStateDir: options?.tabStateDir,
      appState: options?.appState,
      vimRestoreSwap: resolvedConfig.vimRestoreSwap
    })
    return builtIn ?? normalized
  }
  return null
}

function normalizeSplitState(rawSplit: unknown, tabCount: number): SavedSplitState | undefined {
  if (!rawSplit || typeof rawSplit !== 'object') return undefined
  const candidate = rawSplit as Partial<SavedSplitState>
  if (
    (candidate.direction !== 'horizontal' && candidate.direction !== 'vertical') ||
    !Number.isInteger(candidate.firstIndex) ||
    !Number.isInteger(candidate.secondIndex)
  ) {
    return undefined
  }
  const first = candidate.firstIndex as number
  const second = candidate.secondIndex as number
  if (first < 0 || first >= tabCount || second < 0 || second >= tabCount || first === second) {
    return undefined
  }
  const [low, high] = first < second ? [first, second] : [second, first]
  return {
    direction: candidate.direction,
    firstIndex: low,
    secondIndex: high
  }
}

function normalizeSessionMeta(raw: Partial<SessionMeta> & { id: string, cwd?: string, createdAt: string, updatedAt: string }): SessionMeta {
  const fallbackCwd = typeof raw.cwd === 'string' ? raw.cwd : process.cwd()
  const fallbackHistory = normalizePromptHistory(raw.promptHistory)
  const fallbackRunningCommand = normalizeRunningCommand(raw.runningCommand)
  const fallbackAppState = normalizeAppState(raw.appState)
  const rawTabs = Array.isArray(raw.tabs)
    ? raw.tabs
      .filter((tab): tab is SavedTabMeta => Boolean(tab && typeof tab === 'object' && typeof tab.id === 'string' && isValidSessionId(tab.id)))
      .map(tab => {
        const runningCommand = normalizeRunningCommand(tab.runningCommand)
        const appState = normalizeAppState(tab.appState)
        const name = typeof tab.name === 'string' && tab.name.trim() ? tab.name.trim() : undefined
        return {
          id: tab.id,
          cwd: typeof tab.cwd === 'string' ? tab.cwd : fallbackCwd,
          promptHistory: normalizePromptHistory(tab.promptHistory),
          ...(name ? { name } : {}),
          ...(runningCommand ? { runningCommand } : {}),
          ...(appState ? { appState } : {})
        }
      })
    : []
  const tabs: SavedTabMeta[] = rawTabs.length > 0
    ? rawTabs
    : [{
      id: raw.id,
      cwd: fallbackCwd,
      promptHistory: fallbackHistory,
      ...(fallbackRunningCommand ? { runningCommand: fallbackRunningCommand } : {}),
      ...(fallbackAppState ? { appState: fallbackAppState } : {})
    }]
  const rawActiveIndex = typeof raw.activeTabIndex === 'number' && Number.isInteger(raw.activeTabIndex)
    ? raw.activeTabIndex
    : 0
  const activeTabIndex = Math.max(0, Math.min(tabs.length - 1, rawActiveIndex))
  const activeTab = tabs[activeTabIndex]
  const splitState = normalizeSplitState(raw.splitState, tabs.length)

  return {
    id: raw.id,
    cwd: activeTab.cwd,
    promptHistory: activeTab.promptHistory,
    ...(activeTab.runningCommand ? { runningCommand: activeTab.runningCommand } : {}),
    ...(activeTab.appState ? { appState: activeTab.appState } : {}),
    activeTabIndex,
    ...(splitState ? { splitState } : {}),
    tabs,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt
  }
}

function readSessionMeta(id: string): SessionMeta | null {
  const metaPath = path.join(getSessionDir(id), SESSION_FILE)
  if (!fs.existsSync(metaPath)) {
    return null
  }
  const raw = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as Partial<SessionMeta> & { id: string, createdAt: string, updatedAt: string }
  return normalizeSessionMeta({ ...raw, id: raw.id || id })
}

function pruneRemovedTabDirs(sessionDir: string, activeTabIds: Set<string>): void {
  const tabsRoot = path.join(sessionDir, TABS_DIR)
  if (!fs.existsSync(tabsRoot)) {
    return
  }
  const entries = fs.readdirSync(tabsRoot, { withFileTypes: true })
  for (const entry of entries) {
    if (!activeTabIds.has(entry.name)) {
      fs.rmSync(path.join(tabsRoot, entry.name), { recursive: true, force: true })
    }
  }
}

export function saveSession(request: SessionSaveRequest): SessionMeta {
  const sessionDir = getSessionDir(request.id)
  const existing = readSessionMeta(request.id)
  const now = new Date().toISOString()
  const hasMultiTabs = Array.isArray(request.tabs) && request.tabs.length > 0
  const normalizedTabs: SessionTabSaveRequest[] = hasMultiTabs
    ? request.tabs!.map(tab => {
      if (!isValidSessionId(tab.id)) {
        throw new Error(`Invalid tab id "${tab.id}": use letters, digits, '.', '_' or '-' (max 64 chars)`)
      }
      const name = typeof tab.name === 'string' && tab.name.trim() ? tab.name.trim() : undefined
      const runningCommand = normalizeRunningCommand(tab.runningCommand)
      const appState = normalizeAppState(tab.appState)
      return {
        id: tab.id,
        cwd: tab.cwd,
        promptHistory: tab.promptHistory.slice(-MAX_PROMPT_HISTORY),
        ...(name ? { name } : {}),
        ...(runningCommand ? { runningCommand } : {}),
        ...(appState ? { appState } : {}),
        ...(tab.screen !== undefined ? { screen: tab.screen } : {})
      }
    })
    : [{
      id: request.id,
      cwd: request.cwd ?? process.cwd(),
      promptHistory: (request.promptHistory ?? []).slice(-MAX_PROMPT_HISTORY),
      ...(normalizeRunningCommand(request.runningCommand) ? { runningCommand: normalizeRunningCommand(request.runningCommand) } : {}),
      ...(normalizeAppState(request.appState) ? { appState: normalizeAppState(request.appState) } : {}),
      ...(request.screen !== undefined ? { screen: request.screen } : {})
    }]
  const activeTabIndex = Math.max(0, Math.min(normalizedTabs.length - 1, request.activeTabIndex ?? 0))
  const activeTab = normalizedTabs[activeTabIndex]
  const splitState = normalizeSplitState(request.splitState, normalizedTabs.length)
  const meta: SessionMeta = {
    id: request.id,
    cwd: activeTab.cwd,
    promptHistory: activeTab.promptHistory,
    ...(activeTab.runningCommand ? { runningCommand: activeTab.runningCommand } : {}),
    ...(activeTab.appState ? { appState: activeTab.appState } : {}),
    activeTabIndex,
    ...(splitState ? { splitState } : {}),
    tabs: normalizedTabs.map(({ id, cwd, promptHistory, name, runningCommand, appState }) => ({
      id,
      cwd,
      promptHistory,
      ...(name ? { name } : {}),
      ...(runningCommand ? { runningCommand } : {}),
      ...(appState ? { appState } : {})
    })),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now
  }

  fs.mkdirSync(sessionDir, { recursive: true, mode: 0o700 })
  writeFileAtomic(path.join(sessionDir, SESSION_FILE), JSON.stringify(meta, null, 2))

  if (hasMultiTabs) {
    const activeTabIds = new Set(normalizedTabs.map(tab => tab.id))
    for (const tab of normalizedTabs) {
      const tabDir = getSessionTabDir(request.id, tab.id)
      fs.mkdirSync(tabDir, { recursive: true, mode: 0o700 })
      if (tab.screen !== undefined) {
        writeFileAtomic(path.join(tabDir, SCREEN_FILE), tab.screen)
      }
    }
    pruneRemovedTabDirs(sessionDir, activeTabIds)
  } else if (request.screen !== undefined) {
    writeFileAtomic(path.join(sessionDir, SCREEN_FILE), request.screen)
  }

  writeFileAtomic(path.join(getSavedSessionsDir(), LAST_SESSION_FILE), request.id)
  return meta
}

export function loadSession(id: string): SavedSession | null {
  const meta = readSessionMeta(id)
  if (!meta) {
    return null
  }
  const rootScreenPath = path.join(getSessionDir(id), SCREEN_FILE)
  const rootScreen = fs.existsSync(rootScreenPath) ? fs.readFileSync(rootScreenPath, 'utf-8') : ''
  const tabs: SavedTab[] = meta.tabs.map(tab => {
    const tabScreenPath = path.join(getSessionTabDir(id, tab.id), SCREEN_FILE)
    let screen = ''
    if (fs.existsSync(tabScreenPath)) {
      screen = fs.readFileSync(tabScreenPath, 'utf-8')
    } else if (tab.id === meta.id) {
      screen = rootScreen
    }
    return {
      ...tab,
      screen
    }
  })
  const activeTab = tabs[meta.activeTabIndex] ?? tabs[0]
  return {
    ...meta,
    cwd: activeTab.cwd,
    promptHistory: activeTab.promptHistory,
    screen: activeTab.screen,
    tabs
  }
}

export function markSessionActive(id: string, pid: number = process.pid): void {
  const sessionDir = getSessionDir(id)
  writeFileAtomic(path.join(sessionDir, ACTIVE_PID_FILE), String(pid))
}

export function clearSessionActive(id: string): void {
  const pidPath = path.join(getSessionDir(id), ACTIVE_PID_FILE)
  if (fs.existsSync(pidPath)) {
    fs.unlinkSync(pidPath)
  }
}

export function getLastSessionId(): string | null {
  const lastPath = path.join(getSavedSessionsDir(), LAST_SESSION_FILE)
  if (!fs.existsSync(lastPath)) {
    return null
  }
  const id = fs.readFileSync(lastPath, 'utf-8').trim()
  if (!isValidSessionId(id) || !readSessionMeta(id)) {
    return null
  }
  return id
}

export function listSessions(): SessionMeta[] {
  const dir = getSavedSessionsDir()
  if (!fs.existsSync(dir)) {
    return []
  }
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && isValidSessionId(entry.name))
    .map(entry => readSessionMeta(entry.name))
    .filter((meta): meta is SessionMeta => meta !== null)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export function isSessionActive(id: string): boolean {
  const pidPath = path.join(getSessionDir(id), ACTIVE_PID_FILE)
  if (fs.existsSync(pidPath)) {
    const parsedPid = parseInt(fs.readFileSync(pidPath, 'utf-8').trim(), 10)
    if (Number.isInteger(parsedPid) && isProcessAlive(parsedPid)) {
      return true
    }
    fs.unlinkSync(pidPath)
  }
  return getSessionManifest(id) !== null
}

export function resolveStartupSession(request: StartupSessionRequest): StartupSessionResult {
  let id: string | null = null
  let notice: string | undefined

  if (request.session !== undefined) {
    id = String(request.session).trim()
    if (!isValidSessionId(id)) {
      return { ok: false, error: `Invalid session id "${id}": use letters, digits, '.', '_' or '-' (max 64 chars)` }
    }
  } else if (request.restore) {
    id = getLastSessionId()
    if (!id) {
      notice = 'No previous Hal session found, starting a new one.'
    }
  }

  if (!id) {
    return { ok: true, session: { id: generateSessionId(), saved: null }, ...(notice ? { notice } : {}) }
  }

  if (isSessionActive(id)) {
    return { ok: false, error: `Hal session "${id}" is already running in another process.` }
  }

  const saved = loadSession(id)
  if (!saved) {
    notice = `No saved Hal session named "${id}", starting a new one with that name.`
  }
  return { ok: true, session: { id, saved }, ...(notice ? { notice } : {}) }
}

export function buildReloadArgs(args: string[], id: string): string[] {
  const kept: string[] = []
  let skipNext = false

  for (const arg of args) {
    if (skipNext) {
      skipNext = false
      continue
    }
    if (arg === '-r' || arg === '--restore' || arg.startsWith('--session=')) {
      continue
    }
    if (arg === '--session') {
      skipNext = true
      continue
    }
    kept.push(arg)
  }

  return [...kept, '--session', id]
}

export function formatSessionRestoreHint(id: string): string {
  return `Hal session ${id} saved. Run 'hal -r' to restore the last session or 'hal --session ${id}' to restore this one.`
}

export function deleteLocalSession(id: string): boolean {
  const trimmed = id.trim()
  const sessionDir = getSessionDir(trimmed)

  if (isSessionActive(trimmed)) {
    throw new Error(`Hal session "${trimmed}" is currently active. Stop it before deleting.`)
  }
  if (!fs.existsSync(sessionDir)) {
    return false
  }

  fs.rmSync(sessionDir, { recursive: true, force: true })

  const lastPath = path.join(getSavedSessionsDir(), LAST_SESSION_FILE)
  if (fs.existsSync(lastPath) && fs.readFileSync(lastPath, 'utf-8').trim() === trimmed) {
    fs.unlinkSync(lastPath)
  }

  return true
}

export function renameSessionDirMetadata(sessionDir: string, oldId: string, newId: string): void {
  const metaPath = path.join(sessionDir, SESSION_FILE)
  const oldTabDir = path.join(sessionDir, TABS_DIR, oldId)
  const newTabDir = path.join(sessionDir, TABS_DIR, newId)

  if (fs.existsSync(oldTabDir) && !fs.existsSync(newTabDir)) {
    fs.renameSync(oldTabDir, newTabDir)
  }
  if (fs.existsSync(metaPath)) {
    const raw = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as SessionMeta
    raw.id = newId
    if (Array.isArray(raw.tabs)) {
      raw.tabs = raw.tabs.map(tab =>
        tab.id === oldId ? { ...tab, id: newId } : tab
      )
    }
    writeFileAtomic(metaPath, JSON.stringify(raw, null, 2))
  }
}

export function renameLocalSession(oldId: string, newId: string): SessionMeta {
  const fromId = oldId.trim()
  const toId = newId.trim()
  const fromDir = getSessionDir(fromId)
  const toDir = getSessionDir(toId)

  if (isSessionActive(fromId)) {
    throw new Error(`Hal session "${fromId}" is currently active. Stop it before renaming.`)
  }
  if (!fs.existsSync(fromDir) || !readSessionMeta(fromId)) {
    throw new Error(`Local session "${fromId}" not found.`)
  }
  if (fromId === toId) {
    return readSessionMeta(fromId)!
  }
  if (isSessionActive(toId)) {
    throw new Error(`Hal session "${toId}" is currently active.`)
  }
  if (fs.existsSync(toDir)) {
    throw new Error(`Local session "${toId}" already exists.`)
  }

  fs.renameSync(fromDir, toDir)
  renameSessionDirMetadata(toDir, fromId, toId)

  const lastPath = path.join(getSavedSessionsDir(), LAST_SESSION_FILE)
  if (fs.existsSync(lastPath) && fs.readFileSync(lastPath, 'utf-8').trim() === fromId) {
    writeFileAtomic(lastPath, toId)
  }

  return readSessionMeta(toId)!
}

export interface PruneExpiredSessionsOptions {
  retentionDays?: number
  now?: number
  excludeIds?: Iterable<string>
}

export interface PurgeLocalSessionsOptions {
  days?: number
  all?: boolean
  dryRun?: boolean
  now?: number
  excludeIds?: Iterable<string>
}

export interface PurgeSessionsResult {
  purged: string[]
  skippedActive: string[]
  dryRun: boolean
  cutoffDays: number | null
}

/**
 * Purges inactive saved local sessions older than `days` (or all inactive
 * saved sessions when `all` is true). Supports `dryRun` preview.
 */
export function purgeLocalSessions(options: PurgeLocalSessionsOptions = {}): PurgeSessionsResult {
  const dryRun = Boolean(options.dryRun)
  const all = Boolean(options.all)
  const excluded = new Set(options.excludeIds ?? [])

  let cutoffDays: number | null = null
  let cutoffMs = Infinity

  if (!all) {
    if (options.days !== undefined && (!Number.isFinite(options.days) || options.days <= 0)) {
      throw new Error('Days must be a positive number.')
    }
    const resolvedDays = options.days ?? getSessionsConfig().retentionDays
    if (!Number.isFinite(resolvedDays) || resolvedDays <= 0) {
      return {
        purged: [],
        skippedActive: [],
        dryRun,
        cutoffDays: 0
      }
    }
    cutoffDays = resolvedDays
    const now = options.now ?? Date.now()
    cutoffMs = now - resolvedDays * 24 * 60 * 60 * 1000
  }

  const purged: string[] = []
  const skippedActive: string[] = []

  for (const meta of listSessions()) {
    if (excluded.has(meta.id)) {
      continue
    }
    if (!all) {
      const timestamp = Date.parse(meta.updatedAt || meta.createdAt)
      if (Number.isNaN(timestamp) || timestamp >= cutoffMs) {
        continue
      }
    }
    if (isSessionActive(meta.id)) {
      skippedActive.push(meta.id)
      continue
    }
    if (!dryRun) {
      fs.rmSync(getSessionDir(meta.id), { recursive: true, force: true })
    }
    purged.push(meta.id)
  }

  if (!dryRun && purged.length > 0) {
    const lastPath = path.join(getSavedSessionsDir(), LAST_SESSION_FILE)
    if (fs.existsSync(lastPath)) {
      const lastId = fs.readFileSync(lastPath, 'utf-8').trim()
      if (purged.includes(lastId)) {
        fs.unlinkSync(lastPath)
      }
    }
  }

  return {
    purged,
    skippedActive,
    dryRun,
    cutoffDays
  }
}

export function pruneExpiredSessions(options: PruneExpiredSessionsOptions = {}): string[] {
  if (options.retentionDays !== undefined && (!Number.isFinite(options.retentionDays) || options.retentionDays <= 0)) {
    return []
  }
  return purgeLocalSessions({
    days: options.retentionDays,
    now: options.now,
    excludeIds: options.excludeIds
  }).purged
}
