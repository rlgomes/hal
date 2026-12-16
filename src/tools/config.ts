import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import {
  getConfigValue,
  getEffectiveConfig,
  setConfigValue
} from '../config'
import type { ToolContext } from './index'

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
      description: 'Read Hal configuration values from ~/.hal/config.yaml. Pass a dot-separated key (e.g. "status_bar_position", "tabs.modifier", "model", "security.enabled", "scroll_mode") or omit key to get the full effective configuration.',
      schema: z.object({
        key: z.string().optional().describe('Optional dot-separated configuration key path to read')
      })
    }
  )

  const setConfigTool = tool(
    async ({ key, value }: { key: string; value: string }) => {
      const result = setConfigValue(key, value, context.configPath)
      return JSON.stringify(result)
    },
    {
      name: 'set_config',
      description: 'Set or unset a Hal configuration value in ~/.hal/config.yaml using a dot-separated key path (e.g. key="status_bar_position" value="bottom", key="tabs.modifier" value="alt", key="model" value="gemini/gemini-2.5-flash", or value="unset" to remove).',
      schema: z.object({
        key: z.string().describe('Dot-separated configuration key path (e.g. "status_bar_position", "tabs.modifier", "security.enabled")'),
        value: z.string().describe('Value to set (booleans, numbers, JSON arrays/objects, strings, or "unset"/"null" to remove)')
      })
    }
  )

  return [getConfigTool, setConfigTool]
}
