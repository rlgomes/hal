import {
  PERSONALITY_PRESETS,
  isPersonalityPreset
} from './presets'
import { WATCH_QUIPS } from './quips'
import {
  CommentaryLevel,
  CommentaryStyle,
  PersonalityConfig,
  PersonalityPreset,
  ResolvedPersonality,
  WatchEvent
} from './types'

export type {
  CommentaryLevel,
  PersonalityConfig,
  PersonalityPreset,
  PersonalityTraits,
  ResolvedPersonality,
  WatchEvent
} from './types'
export {
  RepetitionDetector,
  isTrivialCommand,
  normalizeCommandForRepetition
} from './repetition'
export type {
  RepetitionDetectorOptions,
  RepetitionEntry
} from './repetition'
export {
  PERSONALITY_PRESETS,
  isPersonalityPreset
} from './presets'
export { WATCH_QUIPS } from './quips'

export function clampTrait(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || isNaN(value)) {
    return fallback
  }
  return Math.max(0, Math.min(100, Math.round(value)))
}

export function isCommentaryLevel(level: string): level is CommentaryLevel {
  return level === 'off' || level === 'subtle' || level === 'active'
}

export function getCommentaryCooldownMs(level: CommentaryLevel): number {
  if (level === 'off') return Infinity
  if (level === 'active') return 25_000
  return 120_000
}

export function resolvePersonality(config?: PersonalityConfig): ResolvedPersonality {
  const presetKey: PersonalityPreset = config?.preset && isPersonalityPreset(config.preset)
    ? config.preset
    : 'default'
  const baseTraits = PERSONALITY_PRESETS[presetKey]
  const defaultCommentary: CommentaryLevel = presetKey === 'unix_purist' ? 'off' : 'subtle'
  const commentary: CommentaryLevel = typeof config?.commentary === 'string' && isCommentaryLevel(config.commentary)
    ? config.commentary
    : defaultCommentary
  const customPrompt = typeof config?.customPrompt === 'string' && config.customPrompt.trim()
    ? config.customPrompt.trim()
    : undefined

  return {
    preset: config?.preset && isPersonalityPreset(config.preset) ? config.preset : undefined,
    commentary,
    ...(customPrompt ? { customPrompt } : {}),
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
  if (personality.customPrompt) {
    lines.push(`Custom Voice Instructions: ${personality.customPrompt}`)
  }

  return lines.join('\n')
}

const FORCE_PUSH_REGEX = /\bgit\s+push\b.*(?:--force(?:-with-lease)?|\s-f\b)/i
const DESTRUCTIVE_CMD_REGEX = /(?:\brm\s+-[a-z]*r[a-z]*f|\brm\s+-[a-z]*f[a-z]*r|\bgit\s+reset\s+--hard\b)/i
const SUDO_CMD_REGEX = /^\s*sudo\b/i
const TEST_CMD_REGEX = /\b(?:npm\s+(?:run\s+)?test|vitest|jest|pytest|cargo\s+test|go\s+test|mocha)\b/i
const BUILD_CMD_REGEX = /\b(?:npm\s+run\s+build|cargo\s+build|tsc\b|make\b|vite\s+build)\b/i
const GIT_COMMIT_REGEX = /\bgit\s+commit\b/i
const GIT_PUSH_REGEX = /\bgit\s+push\b/i
const GIT_MERGE_REBASE_REGEX = /\bgit\s+(?:merge|rebase|cherry-pick)\b/i
const PACKAGE_INSTALL_REGEX = /\b(?:npm\s+(?:install|i|ci)|pnpm\s+(?:install|add)|yarn\s+(?:install|add)|pip3?\s+install|brew\s+install|apt(?:-get)?\s+install)\b/i
const CONTAINER_CMD_REGEX = /\b(?:docker(?:\s+compose)?|docker-compose|podman|kubectl)\b/i

export function classifyWatchEvent(
  command: string,
  exitCode: number,
  durationMs: number,
  failureStreak: number
): WatchEvent | null {
  const trimmed = command.trim()
  if (!trimmed) return null

  if (FORCE_PUSH_REGEX.test(trimmed)) {
    return { type: 'force_push', command: trimmed, exitCode, durationMs, failureStreak }
  }
  if (DESTRUCTIVE_CMD_REGEX.test(trimmed)) {
    return { type: 'destructive_command', command: trimmed, exitCode, durationMs, failureStreak }
  }
  if (SUDO_CMD_REGEX.test(trimmed)) {
    return { type: 'sudo_command', command: trimmed, exitCode, durationMs, failureStreak }
  }
  if (exitCode !== 0 && failureStreak >= 2) {
    return { type: 'repeated_failure', command: trimmed, exitCode, durationMs, failureStreak }
  }
  if (durationMs >= 15_000) {
    return {
      type: exitCode === 0 ? 'long_command_success' : 'long_command_failure',
      command: trimmed,
      exitCode,
      durationMs,
      failureStreak
    }
  }
  if (exitCode === 0 && PACKAGE_INSTALL_REGEX.test(trimmed)) {
    return { type: 'package_install', command: trimmed, exitCode, durationMs, failureStreak }
  }
  if (exitCode === 0 && TEST_CMD_REGEX.test(trimmed)) {
    return { type: 'tests_passed', command: trimmed, exitCode, durationMs, failureStreak }
  }
  if (exitCode === 0 && BUILD_CMD_REGEX.test(trimmed)) {
    return { type: 'build_passed', command: trimmed, exitCode, durationMs, failureStreak }
  }
  if (exitCode === 0 && GIT_COMMIT_REGEX.test(trimmed)) {
    return { type: 'git_commit', command: trimmed, exitCode, durationMs, failureStreak }
  }
  if (exitCode === 0 && GIT_PUSH_REGEX.test(trimmed)) {
    return { type: 'git_push', command: trimmed, exitCode, durationMs, failureStreak }
  }
  if (exitCode === 0 && GIT_MERGE_REBASE_REGEX.test(trimmed)) {
    return { type: 'git_merge_rebase', command: trimmed, exitCode, durationMs, failureStreak }
  }
  if (exitCode === 0 && CONTAINER_CMD_REGEX.test(trimmed)) {
    return { type: 'container_action', command: trimmed, exitCode, durationMs, failureStreak }
  }

  return null
}

function resolveCommentaryStyle(personality: ResolvedPersonality): CommentaryStyle {
  if (personality.preset === 'tars') return 'tars'
  if (personality.preset === 'hal9000') return 'hal9000'
  if (personality.preset === 'mentor') return 'mentor'
  if (personality.sarcasm >= 60) return 'sarcastic'
  if (personality.humor >= 65) return 'tars'
  if (personality.warmth >= 75) return 'warm'
  return 'default'
}

export function generateWatchCommentary(
  event: WatchEvent,
  personality: ResolvedPersonality,
  rng: () => number = Math.random
): string | null {
  if (personality.commentary === 'off') {
    return null
  }
  if (personality.preset === 'unix_purist' && event.exitCode === 0) {
    return null
  }
  if (personality.verbosity <= 15 && personality.humor <= 15 && event.exitCode === 0) {
    return null
  }

  const style = resolveCommentaryStyle(personality)
  const pool = WATCH_QUIPS[style][event.type]
  if (!pool || pool.length === 0) {
    return null
  }

  const idx = Math.floor(Math.max(0, Math.min(0.999999, rng())) * pool.length)
  return pool[idx]
}

export function buildContextualCommentaryMessages(
  event: WatchEvent,
  personality: ResolvedPersonality,
  options?: { seedQuip?: string, consoleOutput?: string }
): { system: string, user: string } {
  const durationSec = (event.durationMs / 1000).toFixed(1)
  const outputSnippet = options?.consoleOutput ? options.consoleOutput.trim().slice(-600) : ''
  const system = [
    buildPersonalityPrompt(personality),
    '',
    'You are reacting to a terminal event in a single short status-bar message (max 90 characters, one line, no markdown, no surrounding quotes).',
    'Stay strictly in-character for the calibrated personality above. Be witty, observant, or concisely helpful using the actual console output when relevant.'
  ].join('\n')

  const userLines = [
    `Event: ${event.type}`,
    `Command: ${event.command}`,
    `Exit code: ${event.exitCode}`,
    `Duration: ${durationSec}s`,
    `Consecutive failures: ${event.failureStreak}`
  ]
  if (event.repeatCount && event.repeatCount > 1) {
    userLines.push(`Repeat count: ${event.repeatCount}`)
  }
  if (event.sequence && event.sequence.length > 0) {
    userLines.push(`Repeated sequence: ${event.sequence.join(' -> ')}`)
  }
  if (event.type === 'repeated_command' || event.type === 'repeated_workflow') {
    userLines.push('Goal: Comment in-character on the repetition and concisely suggest automating it as a Hal recipe (press ^Space) or routine.')
  }
  if (options?.seedQuip) {
    userLines.push(`Example tone/quip inspiration (reword or riff on this, do not copy verbatim): ${options.seedQuip}`)
  }
  if (outputSnippet) {
    userLines.push(`Current console output:\n${outputSnippet}`)
  }
  userLines.push('', 'Reply with ONLY the single-line status-bar reaction:')

  return {
    system,
    user: userLines.join('\n')
  }
}

export function buildContextualCommentaryPrompt(
  event: WatchEvent,
  personality: ResolvedPersonality,
  recentOutput?: string
): string {
  const { system, user } = buildContextualCommentaryMessages(event, personality, {
    consoleOutput: recentOutput
  })
  return `${system}\n\n${user}`
}

export function sanitizeCommentaryLine(raw: string, maxLen = 100): string | null {
  const cleaned = raw
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["'`]+|["'`]+$/g, '')
    .trim()
  if (!cleaned) return null
  if (cleaned.length <= maxLen) return cleaned
  return `${cleaned.slice(0, maxLen - 1).trimEnd()}…`
}
