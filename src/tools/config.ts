import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import {
  getConfigValue,
  getEffectiveConfig,
  getRemotesConfig,
  loadConfig,
  setConfigValue,
  syncConfigFile
} from '../config'
import type { ToolContext } from './index'
import { promptAndSignSecurityState } from '../signing'

const PROTECTED_CONFIG_PREFIXES = [
  'security',
  'permissions',
  'ollama_host',
  'ollamaHost',
  'sessions.store',
  'sessions.storeConfig'
]

function isProtectedConfigKey(key: string): boolean {
  const normalized = key.trim()
  return PROTECTED_CONFIG_PREFIXES.some(
    prefix => normalized === prefix || normalized.startsWith(`${prefix}.`)
  )
}

export function getConfigTools(context: ToolContext) {
  const getConfigTool = tool(
    async ({ key }: { key?: string }) => {
      if (key && key.trim()) {
        const value = getConfigValue(key.trim(), context.configPath)
        if (value === undefined) {
          return JSON.stringify({ key: key.trim(), found: false, value: null })
        }
        return JSON.stringify({ key: key.trim(), found: true, value })
      }
      return JSON.stringify(getEffectiveConfig(context.configPath), null, 2)
    },
    {
      name: 'get_config',
      description: 'Read Hal configuration values from ~/.hal/config.yaml. Pass a dot-separated key (e.g. "status_bar_position", "chat_dialog_mode", "tabs.modifier", "model", "security.enabled", "scroll_mode") or omit key to get the full effective configuration.',
      schema: z.object({
        key: z.string().optional().describe('Optional dot-separated configuration key path to read')
      })
    }
  )

  const setConfigTool = tool(
    async ({ key, value }: { key: string; value: string }) => {
      if (context.autonomous) {
        throw new Error('Modifying configuration is disabled in autonomous mode.')
      }
      if (isProtectedConfigKey(key)) {
        if (!context.interaction) {
          throw new Error(`Refused to change protected setting "${key.trim()}": interactive confirmation is unavailable.`)
        }
        const confirmed = await context.interaction.confirm(
          `Allow Hal to change protected setting "${key.trim()}" to "${value}"?`,
          false
        )
        if (!confirmed) {
          return JSON.stringify({
            success: false,
            key: key.trim(),
            cancelled: true
          })
        }
      }
      const result = setConfigValue(key, value, context.configPath)
      if (result.success && isProtectedConfigKey(key)) {
        await promptAndSignSecurityState(context.interaction, { configPath: context.configPath })
      }
      return JSON.stringify(result)
    },
    {
      name: 'set_config',
      description: 'Set or unset a Hal configuration value in ~/.hal/config.yaml using a dot-separated key path (e.g. key="status_bar_position" value="bottom", key="chat_dialog_mode" value="push"|"overlap", key="tabs.modifier" value="alt", key="model" value="gemini/gemini-2.5-flash", or value="unset" to remove).',
      schema: z.object({
        key: z.string().describe('Dot-separated configuration key path (e.g. "status_bar_position", "tabs.modifier", "security.enabled")'),
        value: z.string().describe('Value to set (booleans, numbers, JSON arrays/objects, strings, or "unset"/"null" to remove)')
      })
    }
  )

  const syncConfigTool = tool(
    async () => {
      if (context.autonomous) {
        throw new Error('Syncing configuration is disabled in autonomous mode.')
      }
      const result = syncConfigFile(context.configPath)
      return JSON.stringify(result)
    },
    {
      name: 'sync_config',
      description: 'Append newly added commented config sections and options to ~/.hal/config.yaml without overwriting existing user values (equivalent to hal config sync).',
      schema: z.object({})
    }
  )

  const listRemotesTool = tool(
    async () => {
      const remotes = getRemotesConfig(loadConfig(context.configPath))
      const entries = Object.entries(remotes).map(([name, profile]) => ({
        name,
        host: profile.host,
        ...(profile.port ? { port: profile.port } : {}),
        halBin: profile.halBin
      }))
      return JSON.stringify({ count: entries.length, remotes: entries })
    },
    {
      name: 'list_remotes',
      description: 'List configured remote SSH host profiles from ~/.hal/config.yaml (equivalent to hal remotes).',
      schema: z.object({})
    }
  )

  return [getConfigTool, setConfigTool, syncConfigTool, listRemotesTool]
}
