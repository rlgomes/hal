import * as fs from 'fs'
import * as path from 'path'
import * as crypto from 'crypto'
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

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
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
}

export function registerSession(manifest: SessionManifest): void {
  const sessionsDir = getSessionsDir()
  const manifestPath = path.join(sessionsDir, `${manifest.id}.json`)

  if (!fs.existsSync(sessionsDir)) {
    fs.mkdirSync(sessionsDir, { recursive: true, mode: 0o700 })
  }

  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), {
    encoding: 'utf-8',
    mode: 0o600
  })
}

export function unregisterSession(id: string): void {
  const manifestPath = path.join(getSessionsDir(), `${id}.json`)
  if (fs.existsSync(manifestPath)) {
    fs.unlinkSync(manifestPath)
  }
}

export function updateSessionCwd(id: string, cwd: string): void {
  const manifestPath = path.join(getSessionsDir(), `${id}.json`)
  if (!fs.existsSync(manifestPath)) {
    return
  }

  const raw = fs.readFileSync(manifestPath, 'utf-8')
  const manifest: SessionManifest = JSON.parse(raw)
  manifest.cwd = cwd
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), {
    encoding: 'utf-8',
    mode: 0o600
  })
}

export function getSessionManifest(id: string): SessionManifest | null {
  const manifestPath = path.join(getSessionsDir(), `${id}.json`)
  if (!fs.existsSync(manifestPath)) {
    return null
  }

  const raw = fs.readFileSync(manifestPath, 'utf-8')
  const manifest: SessionManifest = JSON.parse(raw)

  if (!isProcessAlive(manifest.pid)) {
    fs.unlinkSync(manifestPath)
    return null
  }

  return manifest
}

export function listActiveSessions(excludeId?: string): SessionManifest[] {
  const sessionsDir = getSessionsDir()
  if (!fs.existsSync(sessionsDir)) {
    return []
  }

  const files = fs.readdirSync(sessionsDir)
  const activeSessions: SessionManifest[] = []

  for (const file of files) {
    if (!file.endsWith('.json')) continue

    const filePath = path.join(sessionsDir, file)
    const raw = fs.readFileSync(filePath, 'utf-8')
    const manifest: SessionManifest = JSON.parse(raw)

    if (!isProcessAlive(manifest.pid)) {
      fs.unlinkSync(filePath)
      continue
    }

    if (excludeId && manifest.id === excludeId) {
      continue
    }

    activeSessions.push(manifest)
  }

  return activeSessions
}
