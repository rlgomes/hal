import { spawnSync } from 'child_process'
import * as fs from 'fs'
import * as path from 'path'

import { getHalBuildInfo } from './build-info'
import { getHalDir } from './config'

export const DEFAULT_HAL_REPO = 'rlgomes/hal'
export const UPDATE_CHECK_TTL_MS = 12 * 60 * 60 * 1000

export interface UpdateCheckCache {
  checkedAt: number
  latestVersion: string
  releaseUrl: string
}

export interface UpdateCheckResult {
  currentVersion: string
  latestVersion: string
  releaseUrl: string
  updateAvailable: boolean
}

export interface CheckForUpdateOptions {
  force?: boolean
  repo?: string
  halDir?: string
  currentVersion?: string
  now?: number
  ttlMs?: number
  fetchImpl?: typeof fetch
}

export function normalizeVersion(version: string): string {
  return version.trim().replace(/^v/i, '')
}

export function isDevVersion(version: string): boolean {
  return /-dev(?:[+.].*)?$/i.test(normalizeVersion(version))
}

export function compareSemver(a: string, b: string): number {
  const parse = (v: string): [number, number, number] => {
    const [major = '0', minor = '0', patch = '0'] = normalizeVersion(v).split('-')[0].split('.')
    return [
      parseInt(major, 10) || 0,
      parseInt(minor, 10) || 0,
      parseInt(patch, 10) || 0
    ]
  }
  const [aMaj, aMin, aPat] = parse(a)
  const [bMaj, bMin, bPat] = parse(b)
  if (aMaj !== bMaj) return aMaj > bMaj ? 1 : -1
  if (aMin !== bMin) return aMin > bMin ? 1 : -1
  if (aPat !== bPat) return aPat > bPat ? 1 : -1
  return 0
}

export function isNewerVersion(latest: string, current: string): boolean {
  return compareSemver(latest, current) > 0
}

function getCachePath(halDir: string): string {
  return path.join(halDir, 'update-check.json')
}

function readUpdateCache(cachePath: string): UpdateCheckCache | null {
  if (!fs.existsSync(cachePath)) return null
  const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8')) as Partial<UpdateCheckCache>
  if (typeof parsed.checkedAt !== 'number' || typeof parsed.latestVersion !== 'string') {
    return null
  }
  return {
    checkedAt: parsed.checkedAt,
    latestVersion: parsed.latestVersion,
    releaseUrl: typeof parsed.releaseUrl === 'string' ? parsed.releaseUrl : ''
  }
}

function writeUpdateCache(cachePath: string, cache: UpdateCheckCache): void {
  fs.mkdirSync(path.dirname(cachePath), { recursive: true })
  fs.writeFileSync(cachePath, `${JSON.stringify(cache, null, 2)}\n`, 'utf8')
}

export async function checkForHalUpdate(options: CheckForUpdateOptions = {}): Promise<UpdateCheckResult | null> {
  const repo = options.repo || process.env.HAL_REPO || DEFAULT_HAL_REPO
  const halDir = options.halDir || getHalDir()
  const currentVersion = normalizeVersion(options.currentVersion || getHalBuildInfo().version)
  const now = options.now ?? Date.now()
  const ttlMs = options.ttlMs ?? UPDATE_CHECK_TTL_MS
  const cachePath = getCachePath(halDir)

  if (!options.force) {
    const cached = readUpdateCache(cachePath)
    if (cached && now - cached.checkedAt < ttlMs) {
      return {
        currentVersion,
        latestVersion: cached.latestVersion,
        releaseUrl: cached.releaseUrl,
        updateAvailable: isNewerVersion(cached.latestVersion, currentVersion)
      }
    }
  }

  const fetchFn = options.fetchImpl ?? fetch
  const response = await fetchFn(`https://api.github.com/repos/${repo}/releases/latest`, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': `hal/${currentVersion}`
    }
  })

  if (!response.ok) {
    return null
  }

  const payload = await response.json() as { tag_name?: string, html_url?: string }
  if (!payload.tag_name) {
    return null
  }

  const latestVersion = normalizeVersion(payload.tag_name)
  const releaseUrl = payload.html_url || `https://github.com/${repo}/releases/tag/${payload.tag_name}`

  writeUpdateCache(cachePath, {
    checkedAt: now,
    latestVersion,
    releaseUrl
  })

  return {
    currentVersion,
    latestVersion,
    releaseUrl,
    updateAvailable: isNewerVersion(latestVersion, currentVersion)
  }
}

export function runHalUpdate(options: { version?: string, repo?: string } = {}): number {
  const repo = options.repo || process.env.HAL_REPO || DEFAULT_HAL_REPO
  const installScriptUrl = `https://raw.githubusercontent.com/${repo}/main/scripts/install.sh`
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HAL_REPO: repo,
    ...(options.version ? { HAL_VERSION: options.version } : {})
  }
  const result = spawnSync('sh', ['-c', `curl -fsSL "${installScriptUrl}" | sh`], {
    stdio: 'inherit',
    env
  })
  return result.status ?? 1
}
