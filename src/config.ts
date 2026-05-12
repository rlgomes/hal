import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import * as YAML from 'yaml'

export interface Config {
  model?: string
  showThinking?: boolean
  shortcut?: string
}

export const JARVIS_DIR_ENV = 'JARVIS_CONFIG'

export function getJarvisDir(): string {
  return process.env[JARVIS_DIR_ENV] || path.join(os.homedir(), '.jarvis')
}

export function setJarvisDir(dir: string): void {
  process.env[JARVIS_DIR_ENV] = dir
}

const CONFIG_FILE = process.env.JARVIS_CONFIG_FILE ||
  path.join(os.homedir(), '.jarvisrc')

export function loadConfig(): Config {
  if (!fs.existsSync(CONFIG_FILE)) {
    return {}
  }

  const fileContent = fs.readFileSync(CONFIG_FILE, 'utf-8')
  return YAML.parse(fileContent) || {}
}

