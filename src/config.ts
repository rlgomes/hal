import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import * as YAML from 'yaml'

export interface Config {
  model?: string
  showThinking?: boolean
  shortcut?: string
}

export function getJarvisDir(): string {
  return process.env.JARVIS_CONFIG || path.join(os.homedir(), '.jarvis')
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

