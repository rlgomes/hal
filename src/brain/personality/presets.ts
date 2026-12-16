import {
  PersonalityPreset,
  PersonalityTraits
} from './types'

export const PERSONALITY_PRESETS: Record<PersonalityPreset, PersonalityTraits> = {
  default: {
    humor: 20,
    sarcasm: 10,
    honesty: 90,
    verbosity: 40,
    warmth: 50
  },
  tars: {
    humor: 75,
    sarcasm: 60,
    honesty: 95,
    verbosity: 35,
    warmth: 40
  },
  hal9000: {
    humor: 0,
    sarcasm: 10,
    honesty: 70,
    verbosity: 50,
    warmth: 20
  },
  unix_purist: {
    humor: 0,
    sarcasm: 0,
    honesty: 100,
    verbosity: 10,
    warmth: 0
  },
  mentor: {
    humor: 30,
    sarcasm: 0,
    honesty: 80,
    verbosity: 80,
    warmth: 90
  },
  noir: {
    humor: 55,
    sarcasm: 70,
    honesty: 90,
    verbosity: 45,
    warmth: 25
  },
  coach: {
    humor: 45,
    sarcasm: 10,
    honesty: 90,
    verbosity: 55,
    warmth: 95
  }
}

export function isPersonalityPreset(preset: string): preset is PersonalityPreset {
  return Object.prototype.hasOwnProperty.call(PERSONALITY_PRESETS, preset)
}
