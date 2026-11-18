import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import { VoiceClient } from '../voice/client'

export function getVoiceTools() {
  const speakTool = tool(
    async ({ text, voice, interrupt }) => {
      const client = new VoiceClient()
      const response = await client.speak(text, { voice, interrupt })
      if (!response.success) {
        throw new Error(response.error || 'Failed to speak text')
      }
      return `Spoke: "${text}"`
    },
    {
      name: 'speak',
      description: 'Speaks the specified text out loud to the user using the background text-to-speech engine (Kokoro TTS). Use this tool whenever you want to verbalize a response, announcement, confirmation, or audible notification to the user.',
      schema: z.object({
        text: z.string().describe('The text to speak out loud to the user'),
        voice: z.string().optional().describe('Optional voice name (e.g. bm_george, bm_lewis, am_michael, af_heart)'),
        interrupt: z.boolean().optional().describe('Whether to interrupt any currently playing speech immediately')
      })
    }
  )

  const stopSpeakingTool = tool(
    async () => {
      const client = new VoiceClient()
      await client.stop()
      return 'Audio playback stopped.'
    },
    {
      name: 'stop_speaking',
      description: 'Immediately stops any ongoing speech playback and clears the pending speech queue.',
      schema: z.object({})
    }
  )

  return [
    speakTool,
    stopSpeakingTool
  ]
}
