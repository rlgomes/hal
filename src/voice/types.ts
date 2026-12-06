export const VALID_VOICE_DTYPES = ['fp32', 'fp16', 'q8', 'q4', 'q4f16'] as const

export type VoiceDtype = (typeof VALID_VOICE_DTYPES)[number]

export function isVoiceDtype(value: unknown): value is VoiceDtype {
  return typeof value === 'string' && (VALID_VOICE_DTYPES as readonly string[]).includes(value)
}

export interface VoiceConfig {
  enabled?: boolean
  defaultVoice?: string
  speed?: number
  dtype?: VoiceDtype
  listenEnabled?: boolean
  wakeWord?: string
  sttModel?: string
  silenceMs?: number
  speechThreshold?: number
}

export type VoiceAction =
  | 'speak'
  | 'stop'
  | 'status'
  | 'listen'
  | 'stop_listening'
  | 'subscribe'
  | 'shutdown'

export interface SpeakPayload {
  text: string
  voice?: string
  speed?: number
  interrupt?: boolean
}

export interface ListenPayload {
  duration?: number
  wakeWord?: string
  sttModel?: string
  silenceMs?: number
  speechThreshold?: number
  once?: boolean
}

export type VoiceEvent =
  | { type: 'voice_command', command: string, transcript: string, wakeWord: string }
  | { type: 'wake_word_detected', wakeWord: string }
  | { type: 'listening_state', isListening: boolean, wakeWord?: string }
  | { type: 'listen_error', error: string }

export interface VoiceRequest {
  id: string
  action: VoiceAction
  payload?: SpeakPayload | ListenPayload
}

export interface VoiceDaemonTimings {
  queueWaitMs: number
  queueDepthOnEnqueue: number
  textCleanMs?: number
  rawTextLength?: number
  cleanTextLength?: number
  chunkCount?: number
  modelAlreadyLoaded?: boolean
  modelLoadMs?: number
  modelImportMs?: number
  modelInitMs?: number
  dtype?: VoiceDtype
  timeToFirstAudioMs?: number
  firstChunkSynthesisMs?: number
  synthesisMs?: number
  voice?: string
  audioDurationMs?: number
  audioSampleRate?: number
  trimmedSilenceMs?: number
  audioSaveMs?: number
  audioBytes?: number
  playbackResolveCmdMs?: number
  playbackSpawnMs?: number
  playbackMs?: number
  playerCommand?: string
  daemonTotalMs: number
}

export interface VoiceClientTimings {
  daemonWasRunning: boolean
  daemonCheckMs: number
  daemonStartMs: number
  daemonSpawnMs?: number
  daemonReadyWaitMs?: number
  daemonReadyPolls?: number
  socketConnectMs: number
  ipcRoundTripMs: number
  ipcOverheadMs?: number
  totalClientMs: number
}

export interface VoiceResponse<T = unknown> {
  id: string
  success: boolean
  data?: T
  error?: string
  timings?: VoiceDaemonTimings
  clientTimings?: VoiceClientTimings
}

export interface VoiceDaemonStatus {
  running: boolean
  pid: number
  modelLoaded: boolean
  sttModelLoaded?: boolean
  isSpeaking: boolean
  isListening: boolean
  wakeWord?: string
  utteranceCount?: number
  lastTranscript?: string
  lastListenError?: string
  queueLength: number
  defaultVoice: string
  dtype?: VoiceDtype
  lastSpeakTimings?: VoiceDaemonTimings
}
