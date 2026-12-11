import * as fs from 'fs'
import * as path from 'path'
import { fileURLToPath } from 'url'

declare const __HAL_BUILD_VERSION__: string | undefined
declare const __HAL_BUILD_COMMIT__: string | undefined
declare const __HAL_BUILD_TIME__: string | undefined

export interface HalBuildInfo {
  version: string
  commit: string
  builtAt: string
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

export function getHalBuildInfo(): HalBuildInfo {
  const version = typeof __HAL_BUILD_VERSION__ !== 'undefined' && __HAL_BUILD_VERSION__
    ? __HAL_BUILD_VERSION__
    : readPackageVersion()
  const commit = typeof __HAL_BUILD_COMMIT__ !== 'undefined' && __HAL_BUILD_COMMIT__
    ? __HAL_BUILD_COMMIT__
    : 'dev'
  const builtAt = typeof __HAL_BUILD_TIME__ !== 'undefined' && __HAL_BUILD_TIME__
    ? __HAL_BUILD_TIME__
    : 'dev'

  return {
    version,
    commit,
    builtAt,
    nodeVersion: process.version,
    platform: `${process.platform}-${process.arch}`
  }
}

export function formatHalBuildInfo(info: HalBuildInfo = getHalBuildInfo()): string {
  return [
    `Hal v${info.version}`,
    `Commit: ${info.commit}`,
    `Built:  ${info.builtAt}`,
    `Node:   ${info.nodeVersion} (${info.platform})`
  ].join('\n')
}
