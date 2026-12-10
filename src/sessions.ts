import * as fs from 'fs'
import * as path from 'path'

import { getHalDir } from './config'
import {
  generateSessionId,
  getSessionManifest
} from './mcp/registry'

const SESSION_FILE = 'session.json'
const SCREEN_FILE = 'screen.ansi'
const LAST_SESSION_FILE = 'last'
const MAX_PROMPT_HISTORY = 500
const SESSION_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/

export interface SessionMeta {
  id: string
  cwd: string
  promptHistory: string[]
  createdAt: string
  updatedAt: string
}

export interface SavedSession extends SessionMeta {
  screen: string
}

export interface SessionSaveRequest {
  id: string
  cwd: string
  promptHistory: string[]
  screen?: string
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

function readSessionMeta(id: string): SessionMeta | null {
  const metaPath = path.join(getSessionDir(id), SESSION_FILE)
  if (!fs.existsSync(metaPath)) {
    return null
  }
  return JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as SessionMeta
}

export function saveSession(request: SessionSaveRequest): SessionMeta {
  const sessionDir = getSessionDir(request.id)
  const existing = readSessionMeta(request.id)
  const now = new Date().toISOString()
  const meta: SessionMeta = {
    id: request.id,
    cwd: request.cwd,
    promptHistory: request.promptHistory.slice(-MAX_PROMPT_HISTORY),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now
  }

  fs.mkdirSync(sessionDir, { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(sessionDir, SESSION_FILE), JSON.stringify(meta, null, 2), { encoding: 'utf-8', mode: 0o600 })
  if (request.screen !== undefined) {
    fs.writeFileSync(path.join(sessionDir, SCREEN_FILE), request.screen, { encoding: 'utf-8', mode: 0o600 })
  }
  fs.writeFileSync(path.join(getSavedSessionsDir(), LAST_SESSION_FILE), request.id, { encoding: 'utf-8', mode: 0o600 })
  return meta
}

export function loadSession(id: string): SavedSession | null {
  const meta = readSessionMeta(id)
  if (!meta) {
    return null
  }
  const screenPath = path.join(getSessionDir(id), SCREEN_FILE)
  const screen = fs.existsSync(screenPath) ? fs.readFileSync(screenPath, 'utf-8') : ''
  return {
    ...meta,
    promptHistory: Array.isArray(meta.promptHistory) ? meta.promptHistory : [],
    screen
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
