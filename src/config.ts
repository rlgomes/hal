import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import * as YAML from 'yaml'

export interface Config {
  model?: string
  showThinking?: boolean
  shortcut?: string
}

export const HAL_DIR_ENV = 'HAL_CONFIG'

export function getHalDir(): string {
  return process.env[HAL_DIR_ENV] || path.join(os.homedir(), '.hal')
}

export function setHalDir(dir: string): void {
  process.env[HAL_DIR_ENV] = dir
}

const CONFIG_FILE = process.env.HAL_CONFIG_FILE ||
  path.join(os.homedir(), '.halrc')

export function loadConfig(): Config {
  if (!fs.existsSync(CONFIG_FILE)) {
    return {}
  }

  const fileContent = fs.readFileSync(CONFIG_FILE, 'utf-8')
  return YAML.parse(fileContent) || {}
}

