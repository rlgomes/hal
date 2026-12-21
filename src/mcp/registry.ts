import * as fs from 'fs'
import * as path from 'path'
import * as crypto from 'crypto'
import { execSync } from 'child_process'
import { getHalDir } from '../config'
import { SessionManifest } from './types'

export function generateSessionId(): string {
  const hash = crypto.randomBytes(4).toString('hex')
  return `hal-${hash}`
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('hex')
}

export function getSessionsDir(): string {
  return path.join(getHalDir(), 'sessions')
}

export function parseProcessState(statContent: string): string {
  let closeParen = -1

  closeParen = statContent.lastIndexOf(')')
  if (closeParen === -1) {
    return ''
  }
  return statContent.slice(closeParen + 2, closeParen + 3)
}

export function isZombieProcess(pid: number, readStat?: (pid: number) => string): boolean {
  let statStr = ''
  let state = ''

  if (process.platform === 'linux') {
    try {
      statStr = readStat ? readStat(pid) : fs.readFileSync(`/proc/${pid}/stat`, 'utf-8')
      state = parseProcessState(statStr)
      return state === 'Z' || state === 'X'
    } catch {
      return true
    }
  } else if (process.platform === 'darwin') {
    try {
      state = execSync(`ps -o stat= -p ${pid}`, { stdio: ['pipe', 'pipe', 'ignore'] }).toString().trim()
      return state.startsWith('Z')
    } catch {
      return true
    }
  }
  return false
}

export function isProcessAlive(pid: number, checkZombie = isZombieProcess): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false
  }

  try {
    process.kill(pid, 0)
  } catch (err: unknown) {
    const error = err as NodeJS.ErrnoException
    if (error.code === 'ESRCH') {
      return false
    }
    if (error.code === 'EPERM') {
      return true
    }
    throw err
  }

  return !checkZombie(pid)
}

function writeManifestAtomically(manifestPath: string, manifest: SessionManifest): void {
  const tmpPath = `${manifestPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`

  fs.writeFileSync(tmpPath, JSON.stringify(manifest, null, 2), {
    encoding: 'utf-8',
    mode: 0o600
  })
  fs.renameSync(tmpPath, manifestPath)
}

const SAFE_MANIFEST_ID_REGEX = /^[a-zA-Z0-9._-]+$/

function getManifestPath(id: string): string | null {
  if (!id || id.includes('..') || !SAFE_MANIFEST_ID_REGEX.test(id)) {
    return null
  }
  const sessionsDir = path.resolve(getSessionsDir())
  const resolved = path.resolve(sessionsDir, `${id}.json`)
  if (!resolved.startsWith(sessionsDir + path.sep)) {
    return null
  }
  return resolved
}

export function registerSession(manifest: SessionManifest): void {
  const sessionsDir = getSessionsDir()
  const manifestPath = getManifestPath(manifest.id)
  if (!manifestPath) {
    throw new Error(`Invalid session id: "${manifest.id}"`)
  }

  if (!fs.existsSync(sessionsDir)) {
    fs.mkdirSync(sessionsDir, { recursive: true, mode: 0o700 })
  }

  writeManifestAtomically(manifestPath, manifest)
}

export function unregisterSession(id: string): void {
  const manifestPath = getManifestPath(id)
  if (manifestPath && fs.existsSync(manifestPath)) {
    fs.unlinkSync(manifestPath)
  }
}

export function updateSessionCwd(id: string, cwd: string): void {
  const manifestPath = getManifestPath(id)
  let raw = ''
  let manifest: SessionManifest

  if (!manifestPath || !fs.existsSync(manifestPath)) {
    return
  }

  try {
    raw = fs.readFileSync(manifestPath, 'utf-8')
    manifest = JSON.parse(raw)
    manifest.cwd = cwd
    writeManifestAtomically(manifestPath, manifest)
  } catch {
    // If reading or parsing fails, let cleanStaleSessions prune it
  }
}

export function getSessionManifest(id: string): SessionManifest | null {
  const manifestPath = getManifestPath(id)
  let raw = ''
  let manifest: SessionManifest

  if (!manifestPath || !fs.existsSync(manifestPath)) {
    return null
  }

  try {
    raw = fs.readFileSync(manifestPath, 'utf-8')
    manifest = JSON.parse(raw)
    if (!manifest || typeof manifest !== 'object' || typeof manifest.pid !== 'number') {
      try {
        fs.unlinkSync(manifestPath)
      } catch {
        // Ignore if file was already unlinked
      }
      return null
    }
  } catch {
    try {
      fs.unlinkSync(manifestPath)
    } catch {
      // Ignore if file was already unlinked
    }
    return null
  }

  if (!isProcessAlive(manifest.pid)) {
    try {
      fs.unlinkSync(manifestPath)
    } catch {
      // Ignore if file was already unlinked
    }
    return null
  }

  return manifest
}

export function cleanStaleSessions(excludeId?: string): string[] {
  const sessionsDir = getSessionsDir()
  const removedSessionIds: string[] = []
  let files: string[] = []
  let filePath = ''
  let raw = ''
  let manifest: SessionManifest | null = null
  let sessionId = ''
  let isDead = false

  if (!fs.existsSync(sessionsDir)) {
    return []
  }

  files = fs.readdirSync(sessionsDir)

  for (const file of files) {
    if (!file.endsWith('.json')) continue

    filePath = path.join(sessionsDir, file)
    manifest = null
    isDead = false

    try {
      raw = fs.readFileSync(filePath, 'utf-8')
      manifest = JSON.parse(raw)
    } catch {
      isDead = true
    }

    sessionId = manifest?.id || path.basename(file, '.json')
    if (excludeId && sessionId === excludeId) {
      continue
    }

    if (!isDead && (!manifest || typeof manifest !== 'object' || typeof manifest.pid !== 'number')) {
      isDead = true
    } else if (!isDead && manifest && !isProcessAlive(manifest.pid)) {
      isDead = true
    }

    if (isDead) {
      try {
        fs.unlinkSync(filePath)
        removedSessionIds.push(sessionId)
      } catch {
        // File may have been unlinked concurrently
      }
    }
  }

  return removedSessionIds
}

export function listActiveSessions(excludeId?: string): SessionManifest[] {
  const sessionsDir = getSessionsDir()
  const activeSessions: SessionManifest[] = []
  let files: string[] = []
  let filePath = ''
  let raw = ''
  let manifest: SessionManifest

  if (!fs.existsSync(sessionsDir)) {
    return []
  }

  cleanStaleSessions(excludeId)

  files = fs.readdirSync(sessionsDir)
  for (const file of files) {
    if (!file.endsWith('.json')) continue

    filePath = path.join(sessionsDir, file)
    try {
      raw = fs.readFileSync(filePath, 'utf-8')
      manifest = JSON.parse(raw)
      if (manifest && typeof manifest === 'object' && typeof manifest.pid === 'number') {
        if (!excludeId || manifest.id !== excludeId) {
          activeSessions.push(manifest)
        }
      }
    } catch {
      // Any remaining unreadable files are skipped
    }
  }

  return activeSessions
}
