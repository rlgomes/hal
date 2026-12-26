export interface PersonalityTraits {
  humor: number
  sarcasm: number
  honesty: number
  verbosity: number
  warmth: number
}

export type PersonalityPreset = 'default' | 'tars' | 'hal9000' | 'unix_purist' | 'mentor' | 'noir' | 'coach'
export type CommentaryLevel = 'off' | 'subtle' | 'active'

export interface PersonalityConfig {
  preset?: PersonalityPreset
  commentary?: CommentaryLevel
  customPrompt?: string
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
  customPrompt?: string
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
  | 'git_commit'
  | 'git_push'
  | 'git_merge_rebase'
  | 'package_install'
  | 'container_action'
  | 'repeated_command'
  | 'repeated_workflow'

export interface WatchEvent {
  type: WatchEventType
  command: string
  exitCode: number
  durationMs: number
  failureStreak: number
  repeatCount?: number
  sequence?: string[]
}

export type CommentaryStyle = 'tars' | 'hal9000' | 'mentor' | 'sarcastic' | 'warm' | 'default'
