import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import {
  getPersonalityConfig,
  updatePersonalityConfig,
  loadConfig
} from '../config'
import { PersonalityPreset } from '../brain/personality'

export function getPersonalityTools(context: { configPath?: string } = {}) {
  const setPersonalityTool = tool(
    async ({ preset, humor, sarcasm, honesty, verbosity, warmth }) => {
      const result = updatePersonalityConfig({
        preset: preset as PersonalityPreset | undefined,
        humor,
        sarcasm,
        honesty,
        verbosity,
        warmth
      }, context.configPath)
      return result.message
    },
    {
      name: 'set_personality',
      description: 'Adjust Hal\'s personality traits or archetype preset dynamically. Use when the user asks to tone down, dial up, increase, decrease, or set humor, sarcasm, honesty, verbosity, warmth, or switch personality preset (e.g. "tone down humor to 20%", "set sarcasm to 60%", "switch to TARS personality", "be more sarcastic").',
      schema: z.object({
        preset: z.enum(['default', 'tars', 'hal9000', 'unix_purist', 'mentor']).optional().describe('Preset personality archetype to switch to'),
        humor: z.number().min(0).max(100).optional().describe('Humor parameter percentage (0-100)'),
        sarcasm: z.number().min(0).max(100).optional().describe('Sarcasm parameter percentage (0-100)'),
        honesty: z.number().min(0).max(100).optional().describe('Honesty/candor parameter percentage (0-100)'),
        verbosity: z.number().min(0).max(100).optional().describe('Verbosity/detail parameter percentage (0-100)'),
        warmth: z.number().min(0).max(100).optional().describe('Warmth/empathy parameter percentage (0-100)')
      })
    }
  )

  const getPersonalityTool = tool(
    async () => {
      const personality = getPersonalityConfig(loadConfig(context.configPath))
      const lines: string[] = ['Current personality calibration:']
      if (personality.preset) {
        lines.push(`  - Preset: ${personality.preset}`)
      }
      lines.push(`  - Humor: ${personality.humor}%`)
      lines.push(`  - Sarcasm: ${personality.sarcasm}%`)
      lines.push(`  - Honesty: ${personality.honesty}%`)
      lines.push(`  - Verbosity: ${personality.verbosity}%`)
      lines.push(`  - Warmth: ${personality.warmth}%`)
      return lines.join('\n')
    },
    {
      name: 'get_personality',
      description: 'View Hal\'s current personality settings, trait percentages (humor, sarcasm, honesty, verbosity, warmth), and active preset archetype. Use when the user asks about current personality or tone settings.',
      schema: z.object({})
    }
  )

  return [
    setPersonalityTool,
    getPersonalityTool
  ]
}
