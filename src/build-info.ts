import { execSync } from 'child_process'
import * as fs from 'fs'
import * as path from 'path'
import { fileURLToPath } from 'url'

declare const __HAL_BUILD_VERSION__: string | undefined
declare const __HAL_BUILD_COMMIT__: string | undefined
declare const __HAL_BUILD_TIME__: string | undefined
declare const __HAL_BUILD_IS_DEV__: boolean | undefined

export interface HalBuildInfo {
  version: string
  commit: string
  builtAt: string
  isDev: boolean
  nodeVersion: string
  platform: string
}

function readPackageVersion(): string {
  try {
    const dir = path.dirname(fileURLToPath(import.meta.url))
    const candidates = [
      path.resolve(dir, '../package.json'),
      path.resolve(dir, '../../package.json')
    ]
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as { version?: string }
        if (parsed.version) return parsed.version
      }
    }
  } catch {
    // Fall back to default version when package.json is unavailable
  }
  return '0.1.0'
}

function readGitShortHash(): string {
  try {
    const hash = execSync('git rev-parse --short HEAD', {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
    if (hash) return hash
  } catch {
    // Fall back to 'dev' when outside a git repo
  }
  return 'dev'
}

export function getHalBuildInfo(): HalBuildInfo {
  const isBundled = typeof __HAL_BUILD_VERSION__ !== 'undefined' && Boolean(__HAL_BUILD_VERSION__)
  const commit = typeof __HAL_BUILD_COMMIT__ !== 'undefined' && __HAL_BUILD_COMMIT__
    ? __HAL_BUILD_COMMIT__
    : readGitShortHash()
  const isDev = typeof __HAL_BUILD_IS_DEV__ !== 'undefined'
    ? Boolean(__HAL_BUILD_IS_DEV__)
    : !isBundled
  const rawVersion = isBundled
    ? __HAL_BUILD_VERSION__!
    : `${readPackageVersion()}-dev+${commit}`
  const builtAt = typeof __HAL_BUILD_TIME__ !== 'undefined' && __HAL_BUILD_TIME__
    ? __HAL_BUILD_TIME__
    : 'dev'

  return {
    version: rawVersion,
    commit,
    builtAt,
    isDev,
    nodeVersion: process.version,
    platform: `${process.platform}-${process.arch}`
  }
}

export function formatHalBuildInfo(info: HalBuildInfo = getHalBuildInfo()): string {
  const header = info.isDev
    ? `Hal v${info.version} (dev build)`
    : `Hal v${info.version}`
  return [
    header,
    `Commit: ${info.commit}`,
    `Built:  ${info.builtAt}`,
    `Node:   ${info.nodeVersion} (${info.platform})`
  ].join('\n')
}
