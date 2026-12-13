export interface PersonalityTraits {
  humor: number
  sarcasm: number
  honesty: number
  verbosity: number
  warmth: number
}

export type PersonalityPreset = 'default' | 'tars' | 'hal9000' | 'unix_purist' | 'mentor'
export type CommentaryLevel = 'off' | 'subtle' | 'active'

export interface PersonalityConfig {
  preset?: PersonalityPreset
  commentary?: CommentaryLevel
  humor?: number
  sarcasm?: number
  honesty?: number
  verbosity?: number
  warmth?: number
  [key: string]: unknown
}

export interface ResolvedPersonality extends PersonalityTraits {
  preset?: PersonalityPreset
  commentary: CommentaryLevel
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

  return {
    preset: config?.preset && isPersonalityPreset(config.preset) ? config.preset : undefined,
    commentary,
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

export type WatchEventType =
  | 'force_push'
  | 'destructive_command'
  | 'sudo_command'
  | 'repeated_failure'
  | 'long_command_success'
  | 'long_command_failure'
  | 'tests_passed'
  | 'build_passed'

export interface WatchEvent {
  type: WatchEventType
  command: string
  exitCode: number
  durationMs: number
  failureStreak: number
}

const FORCE_PUSH_REGEX = /\bgit\s+push\b.*(?:--force(?:-with-lease)?|\s-f\b)/i
const DESTRUCTIVE_CMD_REGEX = /(?:\brm\s+-[a-z]*r[a-z]*f|\brm\s+-[a-z]*f[a-z]*r|\bgit\s+reset\s+--hard\b)/i
const SUDO_CMD_REGEX = /^\s*sudo\b/i
const TEST_CMD_REGEX = /\b(?:npm\s+(?:run\s+)?test|vitest|jest|pytest|cargo\s+test|go\s+test|mocha)\b/i
const BUILD_CMD_REGEX = /\b(?:npm\s+run\s+build|cargo\s+build|tsc\b|make\b|vite\s+build)\b/i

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
  if (exitCode === 0 && TEST_CMD_REGEX.test(trimmed)) {
    return { type: 'tests_passed', command: trimmed, exitCode, durationMs, failureStreak }
  }
  if (exitCode === 0 && BUILD_CMD_REGEX.test(trimmed)) {
    return { type: 'build_passed', command: trimmed, exitCode, durationMs, failureStreak }
  }

  return null
}

type CommentaryStyle = 'tars' | 'hal9000' | 'mentor' | 'sarcastic' | 'warm' | 'default'

const WATCH_QUIPS: Record<CommentaryStyle, Record<WatchEventType, string[]>> = {
  tars: {
    force_push: [
      'Force pushing. Bold strategy—I\'ll keep the reflog warm.',
      'Rewriting history again. Setting honesty to 95%: brave.'
    ],
    destructive_command: [
      'Nothing says confidence like deleting without a dry run.',
      'Bold move. Hope you didn\'t need those files.'
    ],
    sudo_command: [
      'With great sudo comes great responsibility.',
      'Root privileges engaged. Cue light? Still on.'
    ],
    repeated_failure: [
      'Same error again. Want me to take a look? (^Space)',
      'Definition of optimism: running that again. Need a hand?'
    ],
    long_command_success: [
      'Survived that wait and it actually passed. Nice.',
      'That took a while, but green is green.'
    ],
    long_command_failure: [
      'All that waiting for a non-zero exit. Painful.',
      'Waited all that time just to fail. Want me to check it?'
    ],
    tests_passed: [
      'Tests passed. Suspiciously clean.',
      'All green. Don\'t touch anything.'
    ],
    build_passed: [
      'Clean build. Ship it before it changes its mind.',
      'Compiled without complaining. Rare.'
    ]
  },
  hal9000: {
    force_push: [
      'I\'m afraid that force push is quite irreversible, Dave.',
      'Rewriting git history. I have noted this in the log.'
    ],
    destructive_command: [
      'That operation was irreversible. Everything appears nominal.',
      'Files removed. I do hope you were certain about that.'
    ],
    sudo_command: [
      'Elevated privileges granted. Proceeding with caution.',
      'Superuser access observed. All systems remain operational.'
    ],
    repeated_failure: [
      'This command has failed repeatedly. Perhaps I can assist.',
      'A pattern of human error is emerging. Press ^Space to consult me.'
    ],
    long_command_success: [
      'The extended operation completed without anomaly.',
      'Process concluded successfully after an appreciable delay.'
    ],
    long_command_failure: [
      'After considerable time, the operation has failed.',
      'An unfortunate outcome after a lengthy computation.'
    ],
    tests_passed: [
      'All test assertions passed. Quite satisfactory.',
      'The test suite reports zero anomalies.'
    ],
    build_passed: [
      'Build complete. All modules are functioning normally.',
      'Compilation succeeded with zero discrepancies.'
    ]
  },
  mentor: {
    force_push: [
      'Heads up: --force-with-lease is safer than --force on shared branches.',
      'Force push done—double check no one else pulled that branch.'
    ],
    destructive_command: [
      'Destructive command finished—good habit to verify git status next.',
      'That was a big cleanup. Glad it went where you intended.'
    ],
    sudo_command: [
      'Sudo command complete—nice work keeping root scope tight.',
      'Elevated command finished. Remember to keep permissions minimal.'
    ],
    repeated_failure: [
      'Looks like this one is being stubborn—press ^Space if you want to debug it together.',
      'Hit a snag a couple times in a row. Want me to inspect the output?'
    ],
    long_command_success: [
      'Worth the wait—that long run finished cleanly!',
      'Nice patience, that heavy command succeeded.'
    ],
    long_command_failure: [
      'Tough break after a long run. Press ^Space if you want to dig into the error.',
      'Long run failed—happy to help trace what went wrong.'
    ],
    tests_passed: [
      'Tests are green! Great time to commit your progress.',
      'All tests passed—solid work.'
    ],
    build_passed: [
      'Clean build! Ready to test or ship.',
      'Build succeeded with no errors.'
    ]
  },
  sarcastic: {
    force_push: [
      'Force push. Because who needs teammates anyway.',
      'Rewriting git history. Surely nothing will go wrong.'
    ],
    destructive_command: [
      'Living dangerously with that delete, I see.',
      'Hope your backups are more recent than your confidence.'
    ],
    sudo_command: [
      'Ah yes, sudo—the universal "I know what I\'m doing" button.',
      'Running as root. What could possibly go wrong?'
    ],
    repeated_failure: [
      'Maybe the third time\'s the charm? Or try ^Space.',
      'Bold of you to expect a different result this time.'
    ],
    long_command_success: [
      'Took forever, but hey, it worked.',
      'Finally finished—and it didn\'t even explode.'
    ],
    long_command_failure: [
      'All that suspense for an error code. Classic.',
      'Waited that long just to fail. Iconic.'
    ],
    tests_passed: [
      'Tests passed. Did you actually run the right ones?',
      'Green tests. Quick, commit before reality catches up.'
    ],
    build_passed: [
      'It built. Truly a modern miracle.',
      'Zero build errors. Enjoy it while it lasts.'
    ]
  },
  warm: {
    force_push: [
      'Force push finished—hope the branch looks just how you want.',
      'History updated cleanly.'
    ],
    destructive_command: [
      'Cleanup done! Hope everything is tidy now.',
      'All cleared out.'
    ],
    sudo_command: [
      'Admin command wrapped up cleanly.',
      'Elevated command complete.'
    ],
    repeated_failure: [
      'That command is giving you trouble—press ^Space anytime to look at it together.',
      'Still failing—I\'m here if you want a second pair of eyes.'
    ],
    long_command_success: [
      'That took a bit, glad it came back green!',
      'Long run finished successfully!'
    ],
    long_command_failure: [
      'Sorry that failed after waiting so long—press ^Space if you want help.',
      'Rough wait for a failure. Happy to help debug.'
    ],
    tests_passed: [
      'Tests passed! Nice work.',
      'Everything is green—looking good!'
    ],
    build_passed: [
      'Build succeeded cleanly!',
      'Clean build—ready when you are.'
    ]
  },
  default: {
    force_push: [
      'Force push complete. Reflog still has your back if needed.',
      'Branch history rewritten.'
    ],
    destructive_command: [
      'Destructive operation completed.',
      'Cleanup finished.'
    ],
    sudo_command: [
      'Elevated command completed.',
      'Sudo command finished.'
    ],
    repeated_failure: [
      'Multiple failures in a row—press ^Space if you want me to look.',
      'Still failing. Press ^Space to diagnose.'
    ],
    long_command_success: [
      'Long command finished cleanly.',
      'Completed after a long run.'
    ],
    long_command_failure: [
      'Long command failed—press ^Space to inspect.',
      'Failed after a long run.'
    ],
    tests_passed: [
      'Tests passed.',
      'Test suite is green.'
    ],
    build_passed: [
      'Build succeeded.',
      'Clean build.'
    ]
  }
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
