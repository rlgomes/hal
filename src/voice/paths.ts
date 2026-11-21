import * as path from 'path'
import * as fs from 'fs'
import { getHalDir } from '../config'

export function getVoiceDir(): string {
  return path.join(getHalDir(), 'voice')
}

export function ensureVoiceDir(): string {
  const voiceDir = getVoiceDir()
  if (!fs.existsSync(voiceDir)) {
    fs.mkdirSync(voiceDir, { recursive: true })
  }
  return voiceDir
}

export function getVoiceSocketPath(): string {
  ensureVoiceDir()
  return path.join(getVoiceDir(), 'voice.sock')
}

export function getVoicePidPath(): string {
  ensureVoiceDir()
  return path.join(getVoiceDir(), 'voice.pid')
}

export function getVoiceLogPath(): string {
  ensureVoiceDir()
  return path.join(getVoiceDir(), 'voice.log')
}
