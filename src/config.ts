import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import * as YAML from 'yaml'
import { LLMProvider } from './llm'

export interface Config {
  model?: string
  provider?: LLMProvider
  historyLength?: number
} const CONFIG_FILE = process.env.JARVIS_CONFIG_FILE ||
  path.join(os.homedir(), '.jarvisrc')

export function loadConfig(): Config {
  if (!fs.existsSync(CONFIG_FILE)) {
    return {}
  }

  const fileContent = fs.readFileSync(CONFIG_FILE, 'utf-8')
  return YAML.parse(fileContent) || {}
}

export const AGENT_MODELS = {
  prefrontal: {
    provider: 'ollama' as LLMProvider,
    model: 'qwen3:0.6b'
  },
  cerebellum: {
    provider: 'ollama' as LLMProvider,
    model: 'qwen3:1.7b'
  },
  occipital: {
    provider: 'ollama' as LLMProvider,
    model: 'qwen3:1.7b'
  },
  parietal: {
    provider: 'ollama' as LLMProvider,
    model: 'qwen3:1.7b'
  },
  temporal: {
    provider: 'ollama' as LLMProvider,
    model: 'qwen3:1.7b'
  }
}
