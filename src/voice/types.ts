export interface VoiceConfig {
  enabled?: boolean
  defaultVoice?: string
  speed?: number
}

export type VoiceAction =
  | 'speak'
  | 'stop'
  | 'status'
  | 'listen'
  | 'stop_listening'
  | 'shutdown'

export interface SpeakPayload {
  text: string
  voice?: string
  speed?: number
  interrupt?: boolean
}

export interface ListenPayload {
  duration?: number
}

export interface VoiceRequest {
  id: string
  action: VoiceAction
  payload?: SpeakPayload | ListenPayload
}

export interface VoiceResponse<T = unknown> {
  id: string
  success: boolean
  data?: T
  error?: string
}

export interface VoiceDaemonStatus {
  running: boolean
  pid: number
  modelLoaded: boolean
  isSpeaking: boolean
  isListening: boolean
  queueLength: number
  defaultVoice: string
}
