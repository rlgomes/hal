import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import { VoiceClient } from '../voice/client'

const STOP_SPEAKING_INTENT_PATTERN = /\b(stop\s+(speaking|talking|reading|audio|voice)|shut\s+up|be\s+quiet|hush|shush|mute(\s+yourself)?|silence(\s+yourself)?)\b/i
const SPEAK_ALOUD_IMPERATIVE_PATTERN = /^\s*(?:please\s+)?(?:say|speak|talk|announce|verbalize|pronounce)\b/i
const SPEAK_ALOUD_EXPLICIT_PATTERN = /\b(?:say|speak|read|tell\s+me)\b.*\b(?:aloud|out\s+loud|to\s+me|using\s+(?:your\s+)?voice|with\s+(?:your\s+)?voice)\b|\b(?:use\s+(?:your\s+)?voice|speak\s+to\s+me|talk\s+to\s+me)\b/i

export function isStopSpeakingIntent(input: string): boolean {
  return STOP_SPEAKING_INTENT_PATTERN.test(input || '')
}

export function isSpeakAloudIntent(input: string): boolean {
  if (!input || isStopSpeakingIntent(input)) return false
  return SPEAK_ALOUD_IMPERATIVE_PATTERN.test(input) || SPEAK_ALOUD_EXPLICIT_PATTERN.test(input)
}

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
      description: 'Speaks the specified text out loud to the user using the background text-to-speech engine (Kokoro TTS). ALWAYS call this tool when the user asks you to say something, speak, talk, announce, or read text aloud.',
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
