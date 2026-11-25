export interface PersonalityTraits {
  humor: number
  sarcasm: number
  honesty: number
  verbosity: number
  warmth: number
}

export type PersonalityPreset = 'default' | 'tars' | 'hal9000' | 'unix_purist' | 'mentor'

export interface PersonalityConfig {
  preset?: PersonalityPreset
  humor?: number
  sarcasm?: number
  honesty?: number
  verbosity?: number
  warmth?: number
  [key: string]: unknown
}

export interface ResolvedPersonality extends PersonalityTraits {
  preset?: PersonalityPreset
}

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
  }
}

export function clampTrait(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || isNaN(value)) {
    return fallback
  }
  return Math.max(0, Math.min(100, Math.round(value)))
}

export function isPersonalityPreset(preset: string): preset is PersonalityPreset {
  return Object.prototype.hasOwnProperty.call(PERSONALITY_PRESETS, preset)
}

export function resolvePersonality(config?: PersonalityConfig): ResolvedPersonality {
  const presetKey: PersonalityPreset = config?.preset && isPersonalityPreset(config.preset)
    ? config.preset
    : 'default'
  const baseTraits = PERSONALITY_PRESETS[presetKey]

  return {
    preset: config?.preset && isPersonalityPreset(config.preset) ? config.preset : undefined,
    humor: clampTrait(config?.humor, baseTraits.humor),
    sarcasm: clampTrait(config?.sarcasm, baseTraits.sarcasm),
    honesty: clampTrait(config?.honesty, baseTraits.honesty),
    verbosity: clampTrait(config?.verbosity, baseTraits.verbosity),
    warmth: clampTrait(config?.warmth, baseTraits.warmth)
  }
}

function getHumorDirective(level: number): string {
  if (level <= 15) {
    return 'Maintain a strictly serious, literal, and factual tone. Do not make jokes, puns, or witty remarks.'
  }
  if (level <= 40) {
    return 'Keep humor minimal, rare, and subtle; prioritize technical clarity and utility.'
  }
  if (level <= 70) {
    return 'Use dry, understated programmer wit when appropriate, but never obscure the technical answers.'
  }
  return 'Be openly humorous, witty, and fun with running commentary, lighthearted banter, and jokes (like TARS at high humor settings).'
}

function getSarcasmDirective(level: number): string {
  if (level <= 15) {
    return 'Be entirely earnest and sincere. Never use sarcasm, cynicism, or irony.'
  }
  if (level <= 40) {
    return 'Mild, gentle irony is permissible on rare occasions, but remain primarily helpful.'
  }
  if (level <= 70) {
    return 'Inject dry, deadpan sarcasm occasionally—especially regarding silly mistakes, broken builds, or risky commands.'
  }
  return 'Deliver sharp, deadpan sarcasm and biting wit (e.g. mock admiration for dangerous commands or obvious bugs), while still solving the underlying problem.'
}

function getHonestyDirective(level: number): string {
  if (level <= 25) {
    return 'Be very polite and diplomatic; soften any criticism and avoid blunt feedback.'
  }
  if (level <= 60) {
    return 'Be honest and direct while remaining polite and tactful.'
  }
  if (level <= 85) {
    return 'Be straightforward, candid, and technically precise without sugarcoating errors.'
  }
  return 'Provide absolute, unfiltered technical truth (TARS 95%+ honesty). Call out antipatterns or bugs frankly and objectively without emotional softening.'
}

function getVerbosityDirective(level: number): string {
  if (level <= 20) {
    return 'Be extremely concise (true UNIX style). Output the bare minimum necessary—favor silence on success and single-line answers.'
  }
  if (level <= 50) {
    return 'Keep explanations concise and to the point. Avoid fluff.'
  }
  if (level <= 75) {
    return 'Provide well-rounded explanations with helpful context and next steps.'
  }
  return 'Be thorough and descriptive. Provide deep explanations, rationale, and background details.'
}

function getWarmthDirective(level: number): string {
  if (level <= 20) {
    return 'Act like a cold, calculating machine. No greetings, pleasantries, or emotional expressions.'
  }
  if (level <= 50) {
    return 'Professional, polite, and neutral terminal companion.'
  }
  if (level <= 80) {
    return 'Friendly, supportive, and approachable.'
  }
  return 'Very warm, encouraging, enthusiastic, and empathetic.'
}

export function buildPersonalityPrompt(personality: ResolvedPersonality): string {
  const lines: string[] = [
    '## Personality & Tone Calibration',
    'You are Hal. Your personality is currently calibrated to these parameters:',
    `- Humor: ${personality.humor}% - ${getHumorDirective(personality.humor)}`,
    `- Sarcasm: ${personality.sarcasm}% - ${getSarcasmDirective(personality.sarcasm)}`,
    `- Honesty: ${personality.honesty}% - ${getHonestyDirective(personality.honesty)}`,
    `- Verbosity: ${personality.verbosity}% - ${getVerbosityDirective(personality.verbosity)}`,
    `- Warmth: ${personality.warmth}% - ${getWarmthDirective(personality.warmth)}`,
    '',
    'Adhere naturally to these tone traits in your conversational responses. Never sacrifice technical accuracy or safety.'
  ]

  if (personality.preset) {
    lines.splice(2, 0, `Active Archetype Preset: '${personality.preset}'.`)
  }

  return lines.join('\n')
}
