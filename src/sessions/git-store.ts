import { execFile } from 'child_process'
import * as crypto from 'crypto'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

import { ResolvedSessionStoreConfig, getHalDir } from '../config'
import { shellQuote } from '../shell/remote'
import {
  SessionMeta,
  getSavedSessionsDir,
  getSessionDir,
  isSessionActive,
  isValidSessionId,
  loadSession,
  renameSessionDirMetadata
} from './index'
import {
  createTarGzArchive,
  decryptFileWithAge,
  encryptFileWithAge,
  extractTarGzArchive,
  resolveSshPrivateKeyPath,
  resolveSshPublicKeyPath
} from './crypto'
import {
  PullSessionOptions,
  RemoteStoreSessionSummary,
  SessionStore
} from './store'

const SESSIONS_SUBDIR = 'sessions'
const SESSION_FILE = 'session.json'
const ENCRYPTED_ARCHIVE_FILE = 'session.tar.gz.age'
const EXCLUDED_BASENAMES = new Set([
  'active.pid',
  'attach.sock'
])
const TMP_FILE_PATTERN = /\.tmp\.\d+(?:\.\d+)?$/
const DEFAULT_GIT_AUTHOR_NAME = 'Hal'
const DEFAULT_GIT_AUTHOR_EMAIL = 'hal@localhost'

export interface GitSessionStoreOptions {
  gitBin?: string
  ageBin?: string
  tarBin?: string
}

interface ExecGitResult {
  stdout: string
  stderr: string
}

export function normalizeGitRepoUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (trimmed.startsWith('git+ssh://')) {
    return `ssh://${trimmed.slice('git+ssh://'.length)}`
  }
  return trimmed
}

export function buildGitSshCommand(config: Pick<ResolvedSessionStoreConfig, 'identityFile' | 'sshOptions'>): string | undefined {
  const parts: string[] = ['ssh']
  const hasCustom = Boolean(config.identityFile) || config.sshOptions.length > 0

  if (!hasCustom) {
    return undefined
  }
  if (config.identityFile) {
    parts.push('-i', config.identityFile)
  }
  if (config.sshOptions.length > 0) {
    parts.push(...config.sshOptions)
  }
  return parts.map(shellQuote).join(' ')
}

function getDefaultCacheDir(repoUrl: string): string {
  const hash = crypto.createHash('sha256').update(repoUrl).digest('hex').slice(0, 12)
  return path.join(getHalDir(), 'session-store', `git-${hash}`)
}

function shouldExcludeEntry(name: string, stat: fs.Stats): boolean {
  if (EXCLUDED_BASENAMES.has(name)) {
    return true
  }
  if (TMP_FILE_PATTERN.test(name)) {
    return true
  }
  if (stat.isSocket() || stat.isFIFO()) {
    return true
  }
  return false
}

function copyDirFiltered(sourceDir: string, targetDir: string): void {
  const entries = fs.readdirSync(sourceDir)

  fs.mkdirSync(targetDir, { recursive: true, mode: 0o700 })
  for (const name of entries) {
    const srcPath = path.join(sourceDir, name)
    const dstPath = path.join(targetDir, name)
    const stat = fs.lstatSync(srcPath)

    if (shouldExcludeEntry(name, stat)) {
      continue
    }
    if (stat.isDirectory()) {
      copyDirFiltered(srcPath, dstPath)
    } else if (stat.isFile()) {
      fs.copyFileSync(srcPath, dstPath)
    }
  }
}

function toSummary(meta: SessionMeta): RemoteStoreSessionSummary {
  const runningCommands = meta.tabs
    .map(tab => tab.runningCommand)
    .filter((cmd): cmd is string => Boolean(cmd))

  return {
    id: meta.id,
    cwd: meta.cwd,
    tabs: Array.isArray(meta.tabs) ? meta.tabs.length : 1,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    ...(runningCommands.length > 0 ? { runningCommands } : {})
  }
}

function readSessionMetaFromDir(sessionDir: string, fallbackId: string): SessionMeta | null {
  const metaPath = path.join(sessionDir, SESSION_FILE)
  if (!fs.existsSync(metaPath)) {
    return null
  }
  const raw = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as SessionMeta
  if (!raw || typeof raw !== 'object') {
    return null
  }
  return {
    ...raw,
    id: raw.id || fallbackId
  }
}

function assertValidSessionId(id: string): void {
  if (!isValidSessionId(id)) {
    throw new Error(`Invalid session id "${id}": use letters, digits, '.', '_' or '-' (max 64 chars)`)
  }
}

export class GitSessionStore implements SessionStore {
  readonly type = 'git'
  readonly location: string
  private readonly repoUrl: string
  private readonly branch: string
  private readonly cacheDir: string
  private readonly gitBin: string
  private readonly ageBin?: string
  private readonly tarBin?: string
  private readonly gitSshCommand?: string
  private readonly identityFile?: string
  private readonly publicKeyFile?: string

  constructor(config: ResolvedSessionStoreConfig, options?: GitSessionStoreOptions) {
    this.repoUrl = normalizeGitRepoUrl(config.url)
    this.location = config.url
    this.branch = config.branch
    this.cacheDir = config.cachePath || getDefaultCacheDir(this.repoUrl)
    this.gitBin = options?.gitBin || process.env.HAL_GIT_BIN || 'git'
    this.ageBin = options?.ageBin
    this.tarBin = options?.tarBin
    this.gitSshCommand = buildGitSshCommand(config)
    this.identityFile = config.identityFile
    this.publicKeyFile = config.publicKey
  }

  private getAgeOptions() {
    return {
      ...(this.ageBin ? { ageBin: this.ageBin } : {}),
      ...(this.tarBin ? { tarBin: this.tarBin } : {})
    }
  }

  private getGitEnv(extraEnv?: Record<string, string>): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env, ...extraEnv }

    if (this.gitSshCommand && !env.GIT_SSH_COMMAND) {
      env.GIT_SSH_COMMAND = this.gitSshCommand
    }
    return env
  }

  private runGit(args: string[], cwd?: string, extraEnv?: Record<string, string>): Promise<ExecGitResult> {
    const env = this.getGitEnv(extraEnv)

    return new Promise((resolve, reject) => {
      execFile(
        this.gitBin,
        args,
        {
          cwd,
          env,
          encoding: 'utf-8',
          maxBuffer: 10 * 1024 * 1024
        },
        (error, stdout, stderr) => {
          if (error) {
            const detail = (stderr || stdout || error.message).trim()
            reject(new Error(`git ${args[0]} failed: ${detail}`))
            return
          }
          resolve({ stdout: stdout ?? '', stderr: stderr ?? '' })
        }
      )
    })
  }

  private getRepoSessionsDir(): string {
    return path.join(this.cacheDir, SESSIONS_SUBDIR)
  }

  private getRepoSessionDir(id: string): string {
    return path.join(this.getRepoSessionsDir(), id)
  }

  private async ensureClone(): Promise<void> {
    const gitDir = path.join(this.cacheDir, '.git')
    const parentDir = path.dirname(this.cacheDir)

    if (fs.existsSync(gitDir)) {
      const origin = await this.runGit(['remote', 'get-url', 'origin'], this.cacheDir)
      if (origin.stdout.trim() !== this.repoUrl) {
        await this.runGit(['remote', 'set-url', 'origin', this.repoUrl], this.cacheDir)
      }
      return
    }

    fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 })
    if (fs.existsSync(this.cacheDir)) {
      fs.rmSync(this.cacheDir, { recursive: true, force: true })
    }

    if (!this.repoUrl || this.repoUrl.startsWith('-')) {
      throw new Error(`Invalid git repository URL: "${this.repoUrl}"`)
    }
    if (!this.branch || this.branch.startsWith('-')) {
      throw new Error(`Invalid git branch name: "${this.branch}"`)
    }

    try {
      await this.runGit(['clone', '--branch', this.branch, '--', this.repoUrl, this.cacheDir])
    } catch {
      if (fs.existsSync(this.cacheDir)) {
        fs.rmSync(this.cacheDir, { recursive: true, force: true })
      }
      await this.runGit(['clone', '--', this.repoUrl, this.cacheDir])
      await this.runGit(['checkout', '-B', this.branch], this.cacheDir)
    }
  }

  private async syncFromRemote(): Promise<void> {
    await this.ensureClone()
    const remoteHeads = await this.runGit(['ls-remote', '--heads', 'origin', this.branch], this.cacheDir)

    if (!remoteHeads.stdout.trim()) {
      await this.runGit(['checkout', '-B', this.branch], this.cacheDir)
      return
    }

    await this.runGit(['fetch', 'origin', this.branch], this.cacheDir)
    await this.runGit(['checkout', '-B', this.branch, 'FETCH_HEAD'], this.cacheDir)
  }

  private async getCommitEnv(): Promise<Record<string, string>> {
    const env: Record<string, string> = {}
    let userName = ''
    let userEmail = ''

    try {
      const nameResult = await this.runGit(['config', 'user.name'], this.cacheDir)
      userName = nameResult.stdout.trim()
    } catch {
      userName = ''
    }
    try {
      const emailResult = await this.runGit(['config', 'user.email'], this.cacheDir)
      userEmail = emailResult.stdout.trim()
    } catch {
      userEmail = ''
    }

    if (!userName) {
      env.GIT_AUTHOR_NAME = DEFAULT_GIT_AUTHOR_NAME
      env.GIT_COMMITTER_NAME = DEFAULT_GIT_AUTHOR_NAME
    }
    if (!userEmail) {
      env.GIT_AUTHOR_EMAIL = DEFAULT_GIT_AUTHOR_EMAIL
      env.GIT_COMMITTER_EMAIL = DEFAULT_GIT_AUTHOR_EMAIL
    }
    return env
  }

  private async commitAndPush(relPath: string, message: string): Promise<void> {
    const commitEnv = await this.getCommitEnv()

    await this.runGit(['add', '-A', '--', relPath], this.cacheDir)
    const status = await this.runGit(['status', '--porcelain', '--', relPath], this.cacheDir)
    if (!status.stdout.trim()) {
      return
    }
    await this.runGit(['commit', '-m', message], this.cacheDir, commitEnv)
    await this.runGit(['push', '-u', 'origin', this.branch], this.cacheDir)
  }

  async list(): Promise<RemoteStoreSessionSummary[]> {
    const sessionsDir = this.getRepoSessionsDir()

    await this.syncFromRemote()
    if (!fs.existsSync(sessionsDir)) {
      return []
    }

    const entries = fs.readdirSync(sessionsDir, { withFileTypes: true })
    const encryptedDirs = entries.filter(entry =>
      entry.isDirectory() &&
      isValidSessionId(entry.name) &&
      fs.existsSync(path.join(sessionsDir, entry.name, ENCRYPTED_ARCHIVE_FILE))
    )
    if (encryptedDirs.length === 0) {
      return []
    }

    const privateKeyPath = resolveSshPrivateKeyPath({ identityFile: this.identityFile })
    const ageOptions = this.getAgeOptions()
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-session-list-'))
    const summaries: RemoteStoreSessionSummary[] = []

    try {
      for (const entry of encryptedDirs) {
        const encPath = path.join(sessionsDir, entry.name, ENCRYPTED_ARCHIVE_FILE)
        const archivePath = path.join(tempRoot, `${entry.name}.tar.gz`)
        const extractDir = path.join(tempRoot, entry.name)

        await decryptFileWithAge(encPath, archivePath, privateKeyPath, ageOptions)
        await extractTarGzArchive(archivePath, extractDir, ageOptions)
        const meta = readSessionMetaFromDir(extractDir, entry.name)
        if (meta) {
          summaries.push(toSummary(meta))
        }
      }
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true })
    }

    return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  async info(id: string): Promise<SessionMeta | null> {
    assertValidSessionId(id)
    const encPath = path.join(this.getRepoSessionDir(id), ENCRYPTED_ARCHIVE_FILE)

    await this.syncFromRemote()
    if (!fs.existsSync(encPath)) {
      return null
    }

    const privateKeyPath = resolveSshPrivateKeyPath({ identityFile: this.identityFile })
    const ageOptions = this.getAgeOptions()
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-session-info-'))
    const archivePath = path.join(tempRoot, `${id}.tar.gz`)
    const extractDir = path.join(tempRoot, id)

    try {
      await decryptFileWithAge(encPath, archivePath, privateKeyPath, ageOptions)
      await extractTarGzArchive(archivePath, extractDir, ageOptions)
      return readSessionMetaFromDir(extractDir, id)
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true })
    }
  }

  async push(id: string): Promise<RemoteStoreSessionSummary> {
    assertValidSessionId(id)
    const localMeta = loadSession(id)
    const localSessionDir = getSessionDir(id)
    const targetDir = this.getRepoSessionDir(id)
    const relPath = path.posix.join(SESSIONS_SUBDIR, id)

    if (!localMeta) {
      throw new Error(`Local session "${id}" not found.`)
    }

    const publicKeyPath = resolveSshPublicKeyPath({
      identityFile: this.identityFile,
      publicKeyFile: this.publicKeyFile
    })
    const ageOptions = this.getAgeOptions()
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-session-push-'))
    const stageDir = path.join(tempRoot, 'session')
    const archivePath = path.join(tempRoot, `${id}.tar.gz`)

    try {
      copyDirFiltered(localSessionDir, stageDir)
      await createTarGzArchive(stageDir, archivePath, ageOptions)
      await this.syncFromRemote()
      if (fs.existsSync(targetDir)) {
        fs.rmSync(targetDir, { recursive: true, force: true })
      }
      fs.mkdirSync(targetDir, { recursive: true, mode: 0o700 })
      await encryptFileWithAge(
        archivePath,
        path.join(targetDir, ENCRYPTED_ARCHIVE_FILE),
        publicKeyPath,
        ageOptions
      )
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true })
    }

    await this.commitAndPush(relPath, `hal: push encrypted session ${id}`)
    return toSummary(localMeta)
  }

  async pull(id: string, options: PullSessionOptions = {}): Promise<SessionMeta> {
    assertValidSessionId(id)
    const localSessionDir = getSessionDir(id)
    const sessionsRoot = getSavedSessionsDir()
    const repoSessionDir = this.getRepoSessionDir(id)
    const encPath = path.join(repoSessionDir, ENCRYPTED_ARCHIVE_FILE)
    const stageDir = path.join(sessionsRoot, `.${id}.pull.${process.pid}.${Date.now()}`)

    if (isSessionActive(id)) {
      throw new Error(`Hal session "${id}" is currently active. Stop it before pulling.`)
    }
    if (!options.force && loadSession(id)) {
      throw new Error(`Local session "${id}" already exists. Re-run with --force to overwrite.`)
    }

    await this.syncFromRemote()
    if (!fs.existsSync(encPath)) {
      throw new Error(`Remote session "${id}" not found in ${this.location}.`)
    }

    const privateKeyPath = resolveSshPrivateKeyPath({ identityFile: this.identityFile })
    const ageOptions = this.getAgeOptions()
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-session-pull-'))
    const archivePath = path.join(tempRoot, `${id}.tar.gz`)

    try {
      await decryptFileWithAge(encPath, archivePath, privateKeyPath, ageOptions)
      fs.mkdirSync(sessionsRoot, { recursive: true, mode: 0o700 })
      await extractTarGzArchive(archivePath, stageDir, ageOptions)
      if (fs.existsSync(localSessionDir)) {
        fs.rmSync(localSessionDir, { recursive: true, force: true })
      }
      fs.renameSync(stageDir, localSessionDir)
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true })
      if (fs.existsSync(stageDir)) {
        fs.rmSync(stageDir, { recursive: true, force: true })
      }
    }

    const pulled = loadSession(id)
    if (!pulled) {
      throw new Error(`Pulled session "${id}" is missing valid session metadata.`)
    }
    return pulled
  }

  async rename(oldId: string, newId: string): Promise<RemoteStoreSessionSummary> {
    assertValidSessionId(oldId)
    assertValidSessionId(newId)
    const oldDir = this.getRepoSessionDir(oldId)
    const newDir = this.getRepoSessionDir(newId)
    const oldEncPath = path.join(oldDir, ENCRYPTED_ARCHIVE_FILE)
    const newEncPath = path.join(newDir, ENCRYPTED_ARCHIVE_FILE)

    await this.syncFromRemote()
    if (!fs.existsSync(oldEncPath)) {
      throw new Error(`Remote session "${oldId}" not found in ${this.location}.`)
    }
    if (oldId !== newId && fs.existsSync(newEncPath)) {
      throw new Error(`Remote session "${newId}" already exists in ${this.location}.`)
    }

    const privateKeyPath = resolveSshPrivateKeyPath({ identityFile: this.identityFile })
    const publicKeyPath = resolveSshPublicKeyPath({
      identityFile: this.identityFile,
      publicKeyFile: this.publicKeyFile
    })
    const ageOptions = this.getAgeOptions()
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-session-rename-'))
    const decArchivePath = path.join(tempRoot, `${oldId}.tar.gz`)
    const extractDir = path.join(tempRoot, 'extracted')
    const newArchivePath = path.join(tempRoot, `${newId}.tar.gz`)
    let renamedMeta: SessionMeta | null = null

    try {
      await decryptFileWithAge(oldEncPath, decArchivePath, privateKeyPath, ageOptions)
      await extractTarGzArchive(decArchivePath, extractDir, ageOptions)
      if (oldId !== newId) {
        renameSessionDirMetadata(extractDir, oldId, newId)
      }
      renamedMeta = readSessionMetaFromDir(extractDir, newId)
      if (!renamedMeta) {
        throw new Error(`Remote session "${oldId}" is missing valid session metadata.`)
      }
      if (oldId === newId) {
        return toSummary(renamedMeta)
      }

      await createTarGzArchive(extractDir, newArchivePath, ageOptions)
      fs.mkdirSync(newDir, { recursive: true, mode: 0o700 })
      await encryptFileWithAge(newArchivePath, newEncPath, publicKeyPath, ageOptions)
      fs.rmSync(oldDir, { recursive: true, force: true })
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true })
    }

    await this.commitAndPush(SESSIONS_SUBDIR, `hal: rename encrypted session ${oldId} to ${newId}`)
    return toSummary(renamedMeta)
  }

  async delete(id: string): Promise<boolean> {
    assertValidSessionId(id)
    const targetDir = this.getRepoSessionDir(id)
    const relPath = path.posix.join(SESSIONS_SUBDIR, id)

    await this.syncFromRemote()
    if (!fs.existsSync(targetDir)) {
      return false
    }

    fs.rmSync(targetDir, { recursive: true, force: true })
    await this.commitAndPush(relPath, `hal: delete session ${id}`)
    return true
  }
}
