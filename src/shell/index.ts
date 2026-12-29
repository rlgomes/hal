import * as pty from 'node-pty'
import headless from '@xterm/headless'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  unlinkSync,
  readFileSync,
  readlinkSync,
  mkdtempSync,
  writeFileSync,
  rmSync
} from 'fs'
import * as crypto from 'crypto'
import * as net from 'net'
import * as os from 'os'
import * as path from 'path'
import stripAnsi from 'strip-ansi'
import * as YAML from 'yaml'
import {
  execFile,
  spawn,
  spawnSync,
  execSync
} from 'child_process'

import type { Terminal as TerminalType } from '@xterm/headless'
import chalk from 'chalk'
import { ProcessTerminalTransport, TerminalTransport } from './transport'
import { handleConfigSyncSlash, handleExtendedSlashCommand, SlashCommandContext } from './slash'
import { formatHalBuildInfo } from '../build-info'
import { UpdateCheckResult, checkForHalUpdate, isDevVersion, runHalUpdate } from '../update'
import {
  CveWatcherHandle,
  getWorkspaceCveStatusBarSummary,
  initializeSessionCveMonitoring,
  notifySessionCommandCompleted,
  watchCveStateChanges
} from '../cve/service'
import { ensureWatchServiceRunning } from '../watch/service'
import { stopSecurityServicesForReload } from '../tools/security'
import {
  LLMOptions,
  isMockLLM
} from '../llm'
import { Brain } from '../brain'
import { HumanMessage, SystemMessage } from '@langchain/core/messages'
import {
  buildContextualCommentaryMessages,
  classifyWatchEvent,
  RepetitionDetector,
  generateWatchCommentary,
  getCommentaryCooldownMs,
  isCommentaryLevel,
  isPersonalityPreset,
  PersonalityConfig,
  sanitizeCommentaryLine
} from '../brain/personality'
import {
  RecipeRunResult,
  formatRecipeCompletionMessage
} from '../recipes'
import { ShellHistory } from './history'
import { appendHalMessage } from './messages'
import {
  OSC_11_QUERY,
  Spinner,
  SpinnerColor,
  SpinnerStatusSnapshot,
  TabBarHitTarget,
  TabBarItem,
  TerminalTheme,
  detectThemeFromColorFgBg,
  parseOsc11Theme
} from './spinner'
import { InteractionHandler } from '../interaction'
import { RoutineScheduler } from '../routines/scheduler'
import {
  cleanStaleSessions,
  generateSessionId,
  generateSessionToken,
  registerSession,
  unregisterSession,
  updateSessionCwd
} from '../mcp/registry'
import {
  startHalMcpServer,
  RunningMcpServer
} from '../mcp/server'
import { SessionState } from '../mcp/types'
import {
  loadConfig,
  isCommandAllowed,
  PermissionsConfig,
  parseShortcutToSequence,
  SecurityConfig,
  ResolvedSecurityConfig,
  getSecurityConfig,
  getSigningSecurityConfig,
  getMessagesConfig,
  getPersonalityConfig,
  updatePersonalityConfig,
  getMissingConfigOptions,
  DiagnosticsConfig,
  ResolvedDiagnosticsConfig,
  getDiagnosticsConfig,
  TabsConfig,
  ResolvedTabsConfig,
  getTabsConfig,
  expandShortcutBindings,
  formatShortcutsMenu,
  getShortcutModifiers,
  matchesShortcutInput,
  getConfigPath,
  getConfigValue,
  getEffectiveConfig,
  setConfigValue,
  addAllowedCommand,
  addBlockedCommand,
  getHiddenApps,
  matchesHiddenApp,
  StatusBarPosition,
  getStatusBarPosition,
  ScrollMode,
  getScrollMode,
  ChatDialogMode,
  getChatDialogMode,
  SessionsConfig,
  ResolvedSessionsConfig,
  getSessionsConfig
} from '../config'
import {
  SecurityAgent,
  SecurityCheckResult,
  isPasswordPromptText
} from '../security'
import {
  describeSecurityPolicyChanges,
  promptAndSignSecurityState,
  verifySecurityState
} from '../signing'
import { analyzeCommandFailure } from '../diagnostics'
import {
  MANAGED_MOUSE_DISABLE,
  MANAGED_MOUSE_ENABLE,
  OSC_22_RESET_CURSOR,
  OSC_22_TEXT_CURSOR,
  SgrMouseEvent,
  TerminalSelectionPoint,
  TerminalSelectionRange,
  buildOsc52CopySequence,
  extractSelectionText,
  findLinkTargetAtBufferPoint,
  getLineBoundsAt,
  getWordBoundsAt,
  openExternalTarget,
  readTerminalScreen,
  renderTerminalBufferLine,
  renderTerminalRows,
  serializeTerminalBuffer,
  buildNativeScrollbackPushSequence,
  getTerminalCursorPosition,
  TopBarAnsiTransformer,
  stripAltScreenSequences,
  extractSgrMouseEvents,
  shiftInputRowsForTopBar,
  preserveBareLineFeeds,
  ScreenReadOptions,
  ScreenSnapshot
} from '../tools/screen'
import { ConversationLogger } from '../brain/conversation'
import { TabController } from '../tools/tabs'
import {
  AgyListRunner,
  SavedTabAppState,
  buildShellVimWrappers,
  clearStoredAgyConversationId,
  clearStoredClaudeSessionId,
  ensureVimHelperScript,
  extractAgyConversationIdFromArgs,
  extractClaudeSessionIdFromArgs,
  findExistingVimSessionFile,
  listAgyConversationsAsync,
  listClaudeSessionsForCwd,
  readStoredAgyConversationId,
  readStoredClaudeSessionId,
  selectAgyConversationForTab,
  selectClaudeSessionForTab,
  splitCommandArgs,
  writeStoredAgyConversationId,
  writeStoredClaudeSessionId
} from '../sessions/restore'
import {
  PersistentSessionOptions,
  buildReloadArgs,
  extractCommandProgram,
  formatSessionRestoreHint,
  formatShellArgs,
  getSessionAppsDir,
  getSessionConversationsDir,
  normalizeRunningCommand,
  resolveRestoredCommand,
  saveSession
} from '../sessions'

const { Terminal } = headless
const INLINE_INTERACTIVE_APPS = new Set([
  'agy',
  'claude',
  'codex',
  'gemini',
  'ssh',
  'mosh',
  'python',
  'python3',
  'node',
  'irb',
  'psql',
  'mysql',
  'sqlite3',
  'bash',
  'zsh',
  'sh',
  'fish'
])

function isInlineInteractiveCommand(command?: string): boolean {
  const program = command ? extractCommandProgram(command)?.program : undefined
  return Boolean(program && INLINE_INTERACTIVE_APPS.has(program))
}
let sharedPrimarySelection = ''
// eslint-disable-next-line no-control-regex
const ALT_SCREEN_ENTER_REGEX = /\x1b\[\?(?:\d+;)*(?:1049|1047|47)(?:;\d+)*h/g
// eslint-disable-next-line no-control-regex
const ALT_SCREEN_EXIT_REGEX = /\x1b\[\?(?:\d+;)*(?:1049|1047|47)(?:;\d+)*l/g
// eslint-disable-next-line no-control-regex
const SCROLL_REGION_RESET_REGEX = /\x1b\[(?:0;0)?r|\x1bc/
// eslint-disable-next-line no-control-regex
const CLEAR_SCREEN_REGEX = /\x1b\[[123]J/
// eslint-disable-next-line no-control-regex
const CLEAR_BELOW_REGEX = /\x1b\[(?:0)?J/g
// eslint-disable-next-line no-control-regex
const SYNC_OUTPUT_BEGIN_REGEX = /\x1b\[\?(?:\d+;)*2026(?:;\d+)*h/g
// eslint-disable-next-line no-control-regex
const SYNC_OUTPUT_END_REGEX = /\x1b\[\?(?:\d+;)*2026(?:;\d+)*l/g
// eslint-disable-next-line no-control-regex
const CURSOR_HIDE_REGEX = /\x1b\[\?(?:\d+;)*25(?:;\d+)*l/g
// eslint-disable-next-line no-control-regex
const CURSOR_SHOW_REGEX = /\x1b\[\?(?:\d+;)*25(?:;\d+)*h/g
const HEADLESS_SCROLLBACK_LIMIT = 10000

export interface LastCommandInfo {
  command: string
  output: string
  exitCode?: number
  cwd: string
  timestamp: Date
}

const PROGRAM_INTERPRETERS = new Set([
  'node',
  'nodejs',
  'python',
  'python2',
  'python3',
  'ruby',
  'perl',
  'bun',
  'deno',
  'tsx'
])

function normalizeProgramToken(token: string): string {
  const cleaned = token.trim().replace(/^-+/, '')
  return cleaned ? path.basename(cleaned) : ''
}

export function extractProgramName(args: string[], fallbackComm?: string): string | undefined {
  const tokens = args.map(arg => arg.trim()).filter(Boolean)
  let index = 0
  let program = ''
  let lower = ''
  let isInterpreter = false
  let scriptName = ''

  if (tokens.length > 0) {
    program = normalizeProgramToken(tokens[0])

    if (program === 'env') {
      index = 1
      while (index < tokens.length && (tokens[index].startsWith('-') || tokens[index].includes('='))) {
        index++
      }
      if (index < tokens.length) {
        program = normalizeProgramToken(tokens[index])
      }
    }

    lower = program.toLowerCase()
    isInterpreter = PROGRAM_INTERPRETERS.has(lower) || /^python3?\.\d+$/.test(lower)
    if (isInterpreter && index + 1 < tokens.length && !tokens[index + 1].startsWith('-')) {
      scriptName = normalizeProgramToken(tokens[index + 1])
      if (scriptName) {
        program = scriptName
      }
    }
  }

  if (!program && fallbackComm) {
    program = normalizeProgramToken(fallbackComm)
  }

  return program || undefined
}

const MAX_OUTPUT_BUFFER_CHARS = 65536
const MAX_TAB_STATUS_OUTPUT_CHARS = 1000
const PROCESS_CACHE_TTL_MS = 500

export function isBuildInfoQuery(query: string): boolean {
  const normalized = query.trim().toLowerCase().replace(/[?!.]+$/g, '').trim()
  if (!normalized) return false
  if (normalized === '/info' || normalized === '/version') return true
  return /^(?:what|which)\s+(?:version|build)(?:\s+of\s+hal)?\s+(?:are\s+you(?:\s+running)?|is\s+(?:this|hal)(?:\s+running)?)$/.test(normalized)
    || /^(?:hal\s+)?(?:version|build\s+info)$/.test(normalized)
}

export function isUpdateCheckQuery(query: string): boolean {
  const normalized = query.trim().toLowerCase().replace(/[?!.]+$/g, '').trim()
  if (!normalized) return false
  if (normalized === '/update check' || normalized === '/update --check' || normalized === '/check-update') {
    return true
  }
  return /^(?:please\s+)?(?:check(?:\s+for)?\s+(?:hal\s+)?updates?|update\s+check)$/.test(normalized)
    || /^(?:are\s+there\s+(?:any\s+)?(?:hal\s+)?updates?(?:\s+available)?|is\s+there\s+(?:a\s+)?(?:new(?:er)?\s+(?:hal\s+)?(?:version|release|update)|an\s+update)(?:\s+available)?)$/.test(normalized)
    || /^(?:any\s+(?:hal\s+)?updates?(?:\s+available)?|is\s+(?:hal|this)\s+up\s+to\s+date|am\s+i\s+(?:on|running)\s+the\s+latest(?:\s+(?:hal\s+)?version)?|do\s+i\s+have\s+the\s+latest(?:\s+(?:hal\s+)?version)?)$/.test(normalized)
}

export function hasMeaningfulTabActivity(raw: string): boolean {
  const withoutEscapes = stripAnsi(
    raw
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
  )
  // eslint-disable-next-line no-control-regex
  const visible = withoutEscapes.replace(/[\x00-\x1f\x7f]/g, '').trim()
  return visible.length > 0
}

function formatTabStatusChangeOutput(raw: string, maxChars = MAX_TAB_STATUS_OUTPUT_CHARS): string {
  const cleaned = stripAnsi(raw)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim()

  if (!cleaned) return ''
  return cleaned.length > maxChars ? cleaned.slice(-maxChars) : cleaned
}

export type TabAction =
  | { type: 'new' }
  | { type: 'next' }
  | { type: 'prev' }
  | { type: 'close' }
  | { type: 'switch', index: number }
  | { type: 'move', position?: number, direction?: 'left' | 'right', steps?: number }
  | { type: 'split', direction: 'horizontal' | 'vertical', firstIndex?: number, secondIndex?: number }
  | { type: 'split_switch' }
  | { type: 'unsplit' }

export interface ViewportBounds {
  rowOffset: number
  colOffset: number
  rows: number
  cols: number
}

export function parseTabCommand(query: string): TabAction | null {
  const parts = query.trim().toLowerCase().split(/\s+/)
  if (parts[0] !== '/tab' || parts.length < 2) {
    return null
  }
  const sub = parts[1]
  if (parts.length === 2) {
    if (sub === 'new' || sub === 'create' || sub === 'open') return { type: 'new' }
    if (sub === 'close') return { type: 'close' }
    if (sub === 'next') return { type: 'next' }
    if (sub === 'previous' || sub === 'prev') return { type: 'prev' }
    if (sub === 'split') return { type: 'split', direction: 'horizontal' }
    if (sub === 'vsplit') return { type: 'split', direction: 'vertical' }
    if (sub === 'unsplit') return { type: 'unsplit' }
    if (/^[1-9]$/.test(sub)) {
      return { type: 'switch', index: parseInt(sub, 10) - 1 }
    }
    return null
  }
  if ((sub === 'split' || sub === 'vsplit') && parts.length === 3 && parts[2] === 'switch') {
    return { type: 'split_switch' }
  }
  if ((sub === 'split' || sub === 'vsplit') && parts.length === 4 && /^[1-9]$/.test(parts[2]) && /^[1-9]$/.test(parts[3])) {
    return {
      type: 'split',
      direction: sub === 'vsplit' ? 'vertical' : 'horizontal',
      firstIndex: parseInt(parts[2], 10) - 1,
      secondIndex: parseInt(parts[3], 10) - 1
    }
  }
  if (sub === 'move' && (parts.length === 3 || parts.length === 4)) {
    const target = parts[2]
    if (parts.length === 3 && /^[1-9]\d*$/.test(target)) {
      return { type: 'move', position: parseInt(target, 10) }
    }
    if (target === 'left' || target === 'right') {
      if (parts.length === 3) {
        return { type: 'move', direction: target, steps: 1 }
      }
      if (/^[1-9]\d*$/.test(parts[3])) {
        return { type: 'move', direction: target, steps: parseInt(parts[3], 10) }
      }
    }
  }
  return null
}

export interface ShellOptions extends LLMOptions {
  shortcut?: string | string[]
  shortcutModifiers?: string | string[]
  permissions?: PermissionsConfig
  security?: SecurityConfig
  diagnostics?: DiagnosticsConfig
  conversationsDir?: string
  isolateConversation?: boolean
  cwd?: string
  managed?: boolean
  headless?: boolean
  enableAttachServer?: boolean
  transport?: TerminalTransport
  scrollMode?: ScrollMode
  statusBarPosition?: StatusBarPosition
  tabs?: TabsConfig
  tabModifier?: string | string[]
  tabBarProvider?: () => TabBarItem[]
  onStateChange?: () => void
  onExit?: (session: ShellSession) => void
  onReload?: (cwd: string) => void
  onQuit?: () => void
  onTabAction?: (action: TabAction) => Promise<void> | void
  onStatusBarPositionChange?: (position: StatusBarPosition) => void
  tabController?: TabController
  sessionId?: string
  persistentSession?: PersistentSessionOptions
  persistentSessionId?: string
  sessions?: SessionsConfig
  tabStateDir?: string
  restoredScreen?: string
  restoredPromptHistory?: string[]
  restoredCommand?: string
  restoredAppState?: SavedTabAppState
  onSessionDirty?: (includeScreen?: boolean) => void
  agyListRunner?: AgyListRunner
  getClaimedAgyConversationIds?: (excludeSessionId: string) => Set<string>
  getClaimedClaudeSessionIds?: (excludeSessionId: string) => Set<string>
}

function normalizeSingleEnhancedKey(
  original: string,
  code: number,
  modifier: number,
  shiftedCode?: number
): string {
  const effectiveModifier = modifier > 1 ? ((modifier - 1) & ~(64 | 128)) + 1 : modifier

  if (code === 27 && effectiveModifier === 1) {
    return '\x1b'
  }
  if (effectiveModifier === 2) {
    if (code === 9) return '\x1b[Z'
    if (code === 32) return ' '
    if (code === 127) return '\x7f'
    return original
  }
  if (effectiveModifier === 3 || effectiveModifier === 4) {
    if (code === 13) return '\x1b\r'
    if (code === 9) return '\x1b\t'
    if (code === 127) return '\x1b\x7f'
    if (effectiveModifier === 4) {
      if (shiftedCode !== undefined && shiftedCode >= 32 && shiftedCode <= 126) {
        return `\x1b${String.fromCharCode(shiftedCode)}`
      }
      if (code >= 97 && code <= 122) {
        return `\x1b${String.fromCharCode(code - 32)}`
      }
    }
    if (code >= 32 && code <= 126) {
      return `\x1b${String.fromCharCode(code)}`
    }
    return original
  }
  if (effectiveModifier === 5) {
    if (code === 13) return '\n'
    if (code === 9) return '\t'
    if (code === 127) return '\x08'
    if (code === 32 || (code >= 64 && code <= 95) || (code >= 97 && code <= 122)) {
      return String.fromCharCode(code & 0x1f)
    }
    return original
  }
  if (effectiveModifier === 7) {
    if (code === 32 || (code >= 64 && code <= 95) || (code >= 97 && code <= 122)) {
      return `\x1b${String.fromCharCode(code & 0x1f)}`
    }
    return original
  }
  return original
}

// eslint-disable-next-line no-control-regex
const KITTY_KEY_REGEX = /^\x1b\[(\d+)(?::(\d*))?(?::\d*)*(?:;(\d+)(?::(\d+))?)?u$/
// eslint-disable-next-line no-control-regex
const MODIFY_OTHER_KEYS_REGEX = /^\x1b\[27;(\d+);(\d+)~$/

function isCopyShortcut(chunk: string): boolean {
  const kittyMatch = chunk.match(KITTY_KEY_REGEX)
  if (kittyMatch) {
    if (kittyMatch[4] === '3') return false
    const code = parseInt(kittyMatch[1], 10)
    const shifted = kittyMatch[2] ? parseInt(kittyMatch[2], 10) : undefined
    const modifier = kittyMatch[3] ? parseInt(kittyMatch[3], 10) : 1
    const effectiveModifier = modifier > 1 ? ((modifier - 1) & ~(64 | 128)) + 1 : modifier
    return effectiveModifier === 6 && (code === 99 || code === 67 || shifted === 67)
  }
  const modOtherMatch = chunk.match(MODIFY_OTHER_KEYS_REGEX)
  if (modOtherMatch) {
    const modifier = parseInt(modOtherMatch[1], 10)
    const code = parseInt(modOtherMatch[2], 10)
    const effectiveModifier = modifier > 1 ? ((modifier - 1) & ~(64 | 128)) + 1 : modifier
    return effectiveModifier === 6 && (code === 99 || code === 67)
  }
  return false
}

function isEnhancedKeySequence(chunk: string): boolean {
  return KITTY_KEY_REGEX.test(chunk) || MODIFY_OTHER_KEYS_REGEX.test(chunk)
}

export function normalizeKeyboardSequence(chunk: string): string {
  if (!chunk.includes('\x1b[')) {
    return chunk
  }
  // Normalize Kitty keyboard protocol (\x1b[<codepoint>(:<shifted>)?;(<mod>)(:<event>)?u)
  // and xterm modifyOtherKeys (\x1b[27;<mod>;<codepoint>~) back to standard terminal sequences
  // eslint-disable-next-line no-control-regex
  return chunk.replace(/\x1b\[(\d+)(?::(\d*))?(?::\d*)*(?:;(\d+)(?::(\d+))?)?u/g, (match, codeStr, shiftedStr, modStr, event) => {
    if (event === '3') return ''
    const code = parseInt(codeStr, 10)
    const modifier = modStr ? parseInt(modStr, 10) : 1
    const shifted = shiftedStr ? parseInt(shiftedStr, 10) : undefined
    return normalizeSingleEnhancedKey(match, code, modifier, shifted)
  // eslint-disable-next-line no-control-regex
  }).replace(/\x1b\[27;(\d+);(\d+)~/g, (match, modStr, codeStr) => {
    const modifier = parseInt(modStr, 10)
    const code = parseInt(codeStr, 10)
    return normalizeSingleEnhancedKey(match, code, modifier)
  })
}

export function formatResponseStats(stats: {
  tokensIn: number
  tokensOut: number
  timeMs: number
  ttftMs?: number
  evalDurationMs?: number
}): string {
  const parts: string[] = []
  // Prefer provider-reported generation duration (e.g. Ollama eval_duration) over client-side stream delta
  const genMs = (stats.evalDurationMs !== undefined && stats.evalDurationMs > 0)
    ? stats.evalDurationMs
    : (stats.ttftMs !== undefined && stats.timeMs > stats.ttftMs
      ? stats.timeMs - stats.ttftMs
      : stats.timeMs)
  if (stats.tokensOut > 0 && genMs > 0) {
    parts.push(`${(stats.tokensOut / (genMs / 1000)).toFixed(1)} tok/s`)
  }
  if (stats.ttftMs !== undefined) {
    const ttft = stats.ttftMs < 1000 ? `${Math.round(stats.ttftMs)}ms` : `${(stats.ttftMs / 1000).toFixed(2)}s`
    parts.push(`ttft ${ttft}`)
  }
  parts.push(`${stats.tokensIn} in / ${stats.tokensOut} out`)
  const total = stats.timeMs < 1000 ? `${Math.round(stats.timeMs)}ms` : `${(stats.timeMs / 1000).toFixed(1)}s`
  parts.push(total)
  return parts.join(' • ')
}

export class ShellSession implements InteractionHandler {
  private ptyProcess: pty.IPty
  private terminal: TerminalType
  private conversationLogger: ConversationLogger
  private inputBuffer: string = '' // Tracks current user input line
  private inputBufferDirty = false
  private promptStartRow: number | null = null
  private promptStartCol: number | null = null
  private outputBuffer: string = ''
  private commandStartTime = new Date()
  private pendingInput: string = ''
  private pendingStartTime = new Date()
  private llmOptions: LLMOptions
  private shortcutSequence: string | null = null
  private shortcutBindings: string[] = []
  private shortcutModifiers: ReturnType<typeof getShortcutModifiers> = ['ctrl']
  private rawShortcut: string | string[] | undefined
  private diagnosticsConfig: ResolvedDiagnosticsConfig
  private diagnosticsRawShortcut: string | string[] | undefined
  private diagnosticsShortcutSequence: string | null = null
  private diagnosticsShortcutBindings: string[] = []
  private lastCommand: LastCommandInfo | null = null
  private lastFailedCommand: LastCommandInfo | null = null
  private lastExitCode: number | null = null
  private pendingFixCommand: string = ''
  private ipcServer: net.Server | null = null
  private socketPath: string | null = null
  private ipcToken: string = crypto.randomBytes(32).toString('hex')
  private zshIntegrationDir?: string
  private bashIntegrationDir?: string
  private brain: Brain
  private history: ShellHistory
  private routineScheduler: RoutineScheduler | null = null
  private spinner: Spinner
  private sessionId: string
  private sessionToken: string
  private shell: string
  private initialCwd: string
  private managed: boolean
  private statusBarPosition: StatusBarPosition
  private scrollMode: ScrollMode
  private scrollOffset = 0
  private ptyMouseModes = new Set<number>()
  private pendingAltExitRepaint = false
  private selectionAnchor: TerminalSelectionPoint | null = null
  private selectionEnd: TerminalSelectionPoint | null = null
  private isSelecting = false
  private selectionDragged = false
  private isSelectingOverlay = false
  private overlaySelectionAnchor: { row: number, col: number } | null = null
  private overlaySelectionDragged = false
  private overlayMultiClick = false
  private overlayLastClickAt = 0
  private overlayLastClickPoint: { row: number, col: number } | null = null
  private overlayClickStreak = 0
  private lastClickAt = 0
  private lastClickPoint: TerminalSelectionPoint | null = null
  private clickStreak = 0
  private pendingLinkUrl: string | null = null
  private tabsConfig: ResolvedTabsConfig
  private isActive = true
  private isPaneFocused = true
  private viewportBounds: ViewportBounds | null = null
  private onUnfocusedRepaintCallback?: () => void
  private onOverlayClearCallback?: () => void
  private hasUnreadActivity = false
  private hasUnreadFailure = false
  private lastTabStatusChangeOutput = ''
  private infoPopupOpen = false
  private infoPopupSnapshot: SpinnerStatusSnapshot | null = null
  private availableUpdate: UpdateCheckResult | null = null
  private cveNotice: string | null = null
  private cveStartupNotice: string | null = null
  private cveStateWatcher: CveWatcherHandle | null = null
  private cveStatusActive = false
  private onStateChangeCallback?: () => void
  private onExitCallback?: (session: ShellSession) => void
  private onReloadCallback?: (cwd: string) => void
  private onQuitCallback?: () => void
  private onTabActionCallback?: (action: TabAction) => Promise<void> | void
  private onStatusBarPositionChangeCallback?: (position: StatusBarPosition) => void
  private transport: TerminalTransport
  private unsubscribeResize?: () => void
  private isCleanedUp = false
  private startedAt = new Date().toISOString()
  private mcpServer: RunningMcpServer | null = null
  private isFocused = true
  private lastKeypressTime = Date.now()
  private deliveryTimeout: NodeJS.Timeout | null = null
  private pendingResponse = ''
  private pendingCommand = ''
  private permissions?: PermissionsConfig
  private responseDeliveryTimer: NodeJS.Timeout | null = null
  private isProcessing = false
  private isBackgroundProcessing = false
  private activeQuery = ''
  private isDiagnosing = false
  private ambientDiagnosisId = 0
  private responseReadyForDelivery = false
  private waitingForCommandConfirm = false
  private idleTimeoutMs = 800
  private savedInput = ''
  private wasRaw = false
  private unsubscribeData?: () => void
  private queryQueue: string[] = []
  private commandPollTimer: NodeJS.Timeout | null = null
  private tabTitleTimer: NodeJS.Timeout | null = null
  private lastTabTitle = ''
  private cachedCwd = ''
  private cachedCwdAt = 0
  private cwdRefreshInFlight = false
  private cachedForegroundRunning = false
  private cachedForegroundRunningAt = 0
  private foregroundRunningRefreshInFlight = false
  private cachedForegroundProgram: string | undefined = undefined
  private cachedForegroundProgramAt = 0
  private foregroundProgramRefreshInFlight = false
  private activeInteractionPrompt: ((answer: string | null) => void) | null = null
  private interactionBuffer = ''
  private activeSecretPrompt: ((answer: string | null) => void) | null = null
  private secretPromptBuffer = ''
  private secretPromptTitle = ''
  private securityConfig: ResolvedSecurityConfig
  private securityAgent: SecurityAgent
  private waitingForSecurityConfirm = false
  private pendingSecurityCommand = ''
  private pendingSecurityResult: SecurityCheckResult | null = null
  private pendingSecurityContinuation?: () => Promise<void> | void
  private inAlternateScreen = false
  private ptyBracketedPasteEnabled = false
  private ptyCursorHidden = false
  private inSynchronizedUpdate = false
  private pendingTerminalWrites = 0
  private pendingStatusBarRefresh = false
  private pendingScrollRegionReapply = false
  private lastStdoutEndedWithCR = false
  private topBarTransformer = new TopBarAnsiTransformer()
  private hiddenApps: string[] = []
  private isHiddenForApp = false
  private isPromptMode = false
  private isPersistentPromptMode = false
  private prePromptStatusSnapshot: SpinnerStatusSnapshot | null = null
  private promptBuffer = ''
  private promptCursor = 0
  private promptHistory: string[] = []
  private promptHistoryIndex = -1
  private promptSavedDraft = ''
  private inBracketedPaste = false
  private bracketedPasteBuffer = ''
  private ptyOutputWhileOverlayOpen = false
  private overlayBackgroundRepaintTimer: NodeJS.Timeout | null = null
  private lastScrollbackBaseY = 0
  private pendingScrollbackLines: string[] = []
  private nativeScrollbackFlushTimer: NodeJS.Timeout | null = null
  private isReloading = false
  private persistentSessionId: string | null = null
  private persistOwnSession = false
  private sessionsConfig: ResolvedSessionsConfig
  private tabStateDir?: string
  private agyConversationId?: string
  private agyPreLaunchIds?: Set<string>
  private agyTrackingInFlight = false
  private agyFollowUpTimer: NodeJS.Timeout | null = null
  private agyListRunner: AgyListRunner
  private hasCustomAgyListRunner = false
  private getClaimedAgyConversationIds?: (excludeSessionId: string) => Set<string>
  private claudeSessionId?: string
  private claudePreLaunchIds?: Set<string>
  private claudeFollowUpTimer: NodeJS.Timeout | null = null
  private getClaimedClaudeSessionIds?: (excludeSessionId: string) => Set<string>
  private onSessionDirtyCallback?: (includeScreen?: boolean) => void
  private checkpointTimer: NodeJS.Timeout | null = null
  private dirtyPersistTimer: NodeJS.Timeout | null = null
  private restoredScreen = ''
  private lastSerializedScreen = ''
  private pendingRestoredCommand: string | null = null
  private restoredCommandTimer: NodeJS.Timeout | null = null
  private pendingDsrCount = 0
  private activeShellCommand: string | undefined = undefined
  private lastCommandStartMs = 0
  private consecutiveFailureCount = 0
  private lastCommentaryAtMs = 0
  private readonly repetitionDetector = new RepetitionDetector()

  private exitHandler = () => {
    this.cleanup()
  }

  private signalHandler = () => {
    this.cleanup()
    process.exit(0)
  }

  constructor(options: ShellOptions = {}) {
    const transport = options.transport ?? new ProcessTerminalTransport()
    this.transport = transport
    const shell = process.env.SHELL || 'bash'
    const isZsh = path.basename(shell).includes('zsh')
    const shellArgs = isZsh ? ['-o', 'histignorespace'] : (isMockLLM() ? ['--norc', '--noprofile'] : [])
    const cleanEnv: Record<string, string> = {}
    const cols = transport.cols
    const totalRows = transport.rows
    const config = loadConfig()
    const shortcut = options.shortcut !== undefined ? options.shortcut : (config.shortcut || 'ctrl+space')

    this.llmOptions = options
    this.shortcutModifiers = getShortcutModifiers({
      shortcutModifiers: options.shortcutModifiers ?? config.shortcutModifiers ?? config.shortcut_modifiers
    })
    this.rawShortcut = shortcut || undefined
    this.shortcutBindings = expandShortcutBindings(shortcut, this.shortcutModifiers)
    this.shortcutSequence = parseShortcutToSequence(this.shortcutBindings[0])
    this.permissions = options.permissions ?? config.permissions
    this.securityConfig = getSecurityConfig(options.security ?? config.security)
    this.securityAgent = new SecurityAgent(this.securityConfig)

    const diagConfig = options.diagnostics ?? config.diagnostics
    this.diagnosticsConfig = getDiagnosticsConfig(diagConfig)
    this.diagnosticsRawShortcut = this.diagnosticsConfig.shortcut
    this.diagnosticsShortcutBindings = expandShortcutBindings(this.diagnosticsRawShortcut, this.shortcutModifiers)
    this.diagnosticsShortcutSequence = parseShortcutToSequence(this.diagnosticsShortcutBindings[0])
    this.hiddenApps = getHiddenApps(config)

    this.sessionId = options.sessionId ?? options.persistentSession?.id ?? generateSessionId()
    this.persistentSessionId = options.persistentSessionId ?? options.persistentSession?.id ?? null
    this.persistOwnSession = Boolean(options.persistentSession)
    this.sessionsConfig = getSessionsConfig(options.sessions ?? config.sessions)
    this.tabStateDir = options.tabStateDir ?? (this.persistOwnSession && this.persistentSessionId ? getSessionAppsDir(this.persistentSessionId) : undefined)
    this.agyListRunner = options.agyListRunner ?? listAgyConversationsAsync
    this.hasCustomAgyListRunner = Boolean(options.agyListRunner)
    this.getClaimedAgyConversationIds = options.getClaimedAgyConversationIds
    this.getClaimedClaudeSessionIds = options.getClaimedClaudeSessionIds
    this.onSessionDirtyCallback = options.onSessionDirty
    this.restoredScreen = options.restoredScreen ?? options.persistentSession?.saved?.screen ?? ''
    this.promptHistory = [...(options.restoredPromptHistory ?? options.persistentSession?.saved?.promptHistory ?? [])]
    const rawRestoredCommand = options.restoredCommand ?? options.persistentSession?.saved?.runningCommand
    const restoredAppState = options.restoredAppState ?? options.persistentSession?.saved?.appState
    const parsedRestored = rawRestoredCommand ? extractCommandProgram(rawRestoredCommand) : null
    if (parsedRestored?.program === 'agy') {
      this.agyConversationId = restoredAppState?.agyConversationId ??
        extractAgyConversationIdFromArgs(splitCommandArgs(parsedRestored.args)) ??
        readStoredAgyConversationId(this.tabStateDir)
    } else if (parsedRestored?.program === 'claude') {
      this.claudeSessionId = restoredAppState?.claudeSessionId ??
        extractClaudeSessionIdFromArgs(splitCommandArgs(parsedRestored.args)) ??
        readStoredClaudeSessionId(this.tabStateDir)
    }
    this.pendingRestoredCommand = resolveRestoredCommand(
      rawRestoredCommand,
      this.sessionsConfig,
      { tabStateDir: this.tabStateDir, appState: restoredAppState }
    )
    this.sessionToken = generateSessionToken()
    this.initialCwd = options.cwd || process.cwd()
    this.cachedCwd = this.initialCwd
    this.managed = Boolean(options.managed)
    this.statusBarPosition = options.statusBarPosition ?? getStatusBarPosition(config)
    this.scrollMode = options.scrollMode ?? getScrollMode(config)
    this.tabsConfig = getTabsConfig({
      tabs: options.tabs ?? config.tabs,
      tabModifier: options.tabModifier ?? config.tabModifier ?? config.tab_modifier,
      shortcutModifiers: options.shortcutModifiers ?? config.shortcutModifiers ?? config.shortcut_modifiers
    })
    this.onStateChangeCallback = options.onStateChange
    this.onExitCallback = options.onExit
    this.onReloadCallback = options.onReload
    this.onQuitCallback = options.onQuit
    this.onTabActionCallback = options.onTabAction
    this.onStatusBarPositionChangeCallback = options.onStatusBarPositionChange

    this.brain = new Brain({
      interaction: this,
      sessionId: this.sessionId,
      getScreenText: (screenOptions) => this.getScreenText(screenOptions),
      getCwd: () => this.getShellCwd(),
      onRecipeComplete: (result) => this.handleRecipeComplete(result),
      tabController: options.tabController,
      shellControl: {
        clearChat: () => {
          this.conversationLogger.rotate()
          this.spinner.clearChatHistory()
        },
        reloadHal: () => this.reloadSelf(),
        exitHal: () => this.exitAll(),
        getShortcutsText: () => formatShortcutsMenu({
          shortcut: this.rawShortcut,
          diagnosticsShortcut: this.diagnosticsRawShortcut,
          shortcutModifiers: this.shortcutModifiers,
          tabsConfig: this.tabsConfig,
          configPath: getConfigPath()
        }),
        getHelpText: () => this.getHelpText(),
        runUpdate: (checkOnly, version) => this.handleUpdateCommand({ checkOnly, version }),
        notify: (message, opts) => this.spinner.say(message, opts),
        setStatusBarPosition: (position) => this.changeStatusBarPosition(position)
      }
    })
    this.history = new ShellHistory(this.brain.llm)
    this.conversationLogger = new ConversationLogger({
      dir: options.conversationsDir ?? ((this.persistOwnSession && this.persistentSessionId && !process.env.HAL_CONVERSATIONS_DIR) ? getSessionConversationsDir(this.persistentSessionId) : undefined),
      sessionId: options.isolateConversation ? this.sessionId : undefined
    })
    this.spinner = new Spinner(this.statusBarPosition, this.transport)
    if (!isMockLLM() || process.env.HAL_LOG_MESSAGES === '1') {
      this.spinner.setMessageLogHandler((entry) => {
        try {
          const retentionHours = getMessagesConfig(loadConfig(this.configPath)).retentionHours
          appendHalMessage(
            {
              timestamp: new Date().toISOString(),
              kind: entry.kind,
              ...(entry.status ? { status: entry.status } : {}),
              ...(entry.color ? { color: entry.color } : {}),
              message: entry.message,
              source: this.sessionId
            },
            { retentionHours }
          )
        } catch {
          // Non-fatal message log failure
        }
      })
    }
    this.spinner.setShortcutHint(this.shortcutBindings.join(' / ') || (typeof this.rawShortcut === 'string' ? this.rawShortcut : undefined))
    if (options.tabBarProvider) {
      this.spinner.setTabBarProvider(options.tabBarProvider)
    }
    this.spinner.setStateChangeHandler(() => {
      if (!this.isActive) {
        this.hasUnreadActivity = this.hasUnreadActivity || this.spinner.isShowingResponse() || this.spinner.getStatusColor() !== 'green'
        this.onStateChangeCallback?.()
      }
    })
    this.spinner.setCursorPositionProvider(() => {
      if (this.inAlternateScreen || this.pendingTerminalWrites > 0 || this.spinner.getStatus() === 'Working') return null
      return this.getPhysicalCursorPosition()
    })
    this.spinner.setCursorHiddenProvider(() => this.ptyCursorHidden)
    this.spinner.setOverlayClearHandler((startRow, endRow) => {
      if (!this.isActive) return
      const rowOffset = this.getViewportRowOffset()
      const repaintStart = this.ptyOutputWhileOverlayOpen ? 1 : Math.max(1, startRow - rowOffset)
      const repaintEnd = this.ptyOutputWhileOverlayOpen ? this.terminal.rows : Math.min(this.terminal.rows, endRow - rowOffset)
      this.ptyOutputWhileOverlayOpen = false
      const rendered = renderTerminalRows(
        this.terminal,
        repaintStart,
        repaintEnd,
        rowOffset,
        this.scrollOffset,
        this.getActiveSelectionRange(),
        this.getViewportColOffset(),
        this.viewportBounds?.cols
      )
      if (this.scrollOffset > 0) {
        this.transport.write(`\x1b[?25l${rendered}`)
      } else if (!this.isPaneFocused) {
        this.transport.write(`\x1b7\x1b[?25l${rendered}\x1b8`)
        this.onUnfocusedRepaintCallback?.()
      } else {
        const cursor = this.getPhysicalCursorPosition()
        const showCursor = this.ptyCursorHidden ? '' : '\x1b[?25h'
        this.transport.write(`\x1b[?25l${rendered}\x1b[${cursor.row};${cursor.col}H${showCursor}`)
      }
      this.onOverlayClearCallback?.()
    })
    this.spinner.setOverlayHeightChangeHandler((newHeight, oldHeight) => {
      this.handleOverlayHeightChange(newHeight, oldHeight)
    })
    if (!this.managed) {
      this.routineScheduler = new RoutineScheduler()
    }
    this.shell = shell

    // Initialize headless terminal for state tracking
    const rows = Math.max(1, totalRows - this.getActiveReservedBarHeight())
    this.terminal = new Terminal({
      cols,
      rows,
      scrollback: HEADLESS_SCROLLBACK_LIMIT,
      allowProposedApi: true,
      logLevel: 'off'
    })
    this.terminal.onScroll(() => {
      this.captureScrolledLines()
    })

    this.setupIpcServer()

    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined) {
        cleanEnv[key] = String(value)
      }
    }

    const isBash = path.basename(shell).includes('bash')
    let vimHelperPath: string | undefined

    if (this.tabStateDir && this.sessionsConfig.restoreApps) {
      mkdirSync(this.tabStateDir, { recursive: true, mode: 0o700 })
      vimHelperPath = ensureVimHelperScript()
      cleanEnv.HAL_TAB_STATE_DIR = this.tabStateDir
      cleanEnv.HAL_VIM_HELPER = vimHelperPath
      cleanEnv.HAL_VIM_SESSION_INTERVAL = String(this.sessionsConfig.vimSessionIntervalSeconds)
      cleanEnv.HAL_VIM_RESTORE_SWAP = this.sessionsConfig.vimRestoreSwap ? '1' : '0'
    }

    if (isZsh) {
      this.setupZshIntegration(cleanEnv)
    } else if (isBash && !isMockLLM()) {
      this.setupBashIntegration(cleanEnv, shellArgs)
    } else {
      const pc = 'printf "\\033]133;D;%d\\007" "$?"'
      cleanEnv.PROMPT_COMMAND = cleanEnv.PROMPT_COMMAND ? `${pc}; history -a; ${cleanEnv.PROMPT_COMMAND}` : `${pc}; history -a`
      const userHome = process.env.HOME || os.homedir()
      if (!cleanEnv.HISTFILE) {
        cleanEnv.HISTFILE = path.join(userHome, '.bash_history')
      }
      if (!cleanEnv.HISTSIZE) {
        cleanEnv.HISTSIZE = '10000'
      }
      if (!cleanEnv.HISTFILESIZE) {
        cleanEnv.HISTFILESIZE = '20000'
      }
    }

    // Spawn PTY
    this.ptyProcess = pty.spawn(this.shell, shellArgs, {
      name: 'xterm-256color',
      cols,
      rows,
      cwd: this.initialCwd,
      env: {
        ...cleanEnv,
        HAL_SHELL: '1',
        HAL_SHELL_SOCKET: this.socketPath || '',
        HAL_SHELL_TOKEN: this.ipcToken,
        HAL_SESSION_ID: this.sessionId
      }
    })

    this.terminal.resize(cols, rows)
    this.lastScrollbackBaseY = this.terminal.buffer.active.baseY

    // Setup resize handling (when not managed by TabManager)
    if (!this.managed) {
      this.unsubscribeResize = this.transport.onResize((nextCols, nextTotalRows) => {
        this.handleResize(nextCols, nextTotalRows)
      })
    }
  }

  handleResize(cols: number, totalRows: number) {
    if (this.viewportBounds) {
      return
    }
    const rows = this.isHiddenForApp ? totalRows : Math.max(1, totalRows - this.getActiveReservedBarHeight())
    this.clearSelection(false)
    this.ptyProcess.resize(cols, rows)
    this.terminal.resize(cols, rows)
    this.lastScrollbackBaseY = this.terminal.buffer.active.baseY
    if (this.scrollOffset > this.terminal.buffer.active.baseY) {
      this.scrollOffset = this.terminal.buffer.active.baseY
    }
    this.spinner.setConsoleScrollIndicator(this.scrollOffset, this.terminal.buffer.active.baseY, false)
    if (this.isActive && this.transport.isTTY && !this.isHiddenForApp) {
      if (this.scrollOffset > 0) {
        this.repaintConsoleViewport()
      }
      this.spinner.applyScrollRegion()
      if (this.isPromptMode) {
        this.spinner.prompt(this.promptBuffer, this.promptCursor)
      } else {
        this.spinner.refresh()
      }
    }
  }

  getSessionId(): string {
    return this.sessionId
  }

  getPersistentSessionId(): string | null {
    return this.persistentSessionId
  }

  getPromptHistory(): string[] {
    return [...this.promptHistory]
  }

  getSerializedScreen(): string {
    if (this.isCleanedUp) {
      return this.lastSerializedScreen
    }
    return serializeTerminalBuffer(this.terminal)
  }

  getTabStateDir(): string | undefined {
    return this.tabStateDir
  }

  getAgyConversationId(): string | undefined {
    return this.agyConversationId
  }

  getClaudeSessionId(): string | undefined {
    return this.claudeSessionId
  }

  getAppState(runningCommandOverride?: string): SavedTabAppState | undefined {
    const runningCommand = runningCommandOverride ?? this.getRunningCommand()
    const parsed = runningCommand ? extractCommandProgram(runningCommand) : null
    let vimSessionFile: string | undefined
    let agyConversationId: string | undefined
    let claudeSessionId: string | undefined

    if (!parsed) return undefined

    if (parsed.program === 'vim' || parsed.program === 'nvim') {
      vimSessionFile = findExistingVimSessionFile(this.tabStateDir)
    } else if (parsed.program === 'agy') {
      agyConversationId = this.agyConversationId ??
        extractAgyConversationIdFromArgs(splitCommandArgs(parsed.args)) ??
        readStoredAgyConversationId(this.tabStateDir)
    } else if (parsed.program === 'claude') {
      claudeSessionId = this.claudeSessionId ??
        extractClaudeSessionIdFromArgs(splitCommandArgs(parsed.args)) ??
        readStoredClaudeSessionId(this.tabStateDir)
    }

    if (!vimSessionFile && !agyConversationId && !claudeSessionId) {
      return undefined
    }

    return {
      ...(vimSessionFile ? { vimSessionFile } : {}),
      ...(agyConversationId ? { agyConversationId } : {}),
      ...(claudeSessionId ? { claudeSessionId } : {})
    }
  }

  signalForegroundVimSave(): boolean {
    let statStr = ''
    let closeParen = -1
    let rest: string[] = []
    let pgrp = ''
    let tpgid = ''
    let comm = ''
    let childPids: string[] = []
    let lastPid = ''

    if (!this.ptyProcess || !this.ptyProcess.pid) return false

    if (process.platform === 'linux') {
      try {
        statStr = readFileSync(`/proc/${this.ptyProcess.pid}/stat`, 'utf8')
        closeParen = statStr.lastIndexOf(')')
        rest = statStr.slice(closeParen + 2).split(' ')
        pgrp = rest[2]
        tpgid = rest[5]
        if (!tpgid || tpgid === '-1' || tpgid === '0' || pgrp === tpgid) return false
        comm = readFileSync(`/proc/${tpgid}/comm`, 'utf8').trim().toLowerCase()
        if (comm !== 'vim' && comm !== 'nvim') return false
        process.kill(parseInt(tpgid, 10), 'SIGUSR1')
        return true
      } catch {
        return false
      }
    }

    if (process.platform === 'darwin' && !isMockLLM()) {
      try {
        childPids = execSync(`pgrep -P ${this.ptyProcess.pid}`, { stdio: ['pipe', 'pipe', 'ignore'] })
          .toString()
          .trim()
          .split(/\s+/)
          .filter(Boolean)
        if (childPids.length === 0) return false
        lastPid = childPids[childPids.length - 1]
        comm = path.basename(execSync(`ps -o comm= -p ${lastPid}`, { stdio: ['pipe', 'pipe', 'ignore'] }).toString().trim()).toLowerCase()
        if (comm !== 'vim' && comm !== 'nvim') return false
        process.kill(parseInt(lastPid, 10), 'SIGUSR1')
        return true
      } catch {
        return false
      }
    }

    return false
  }

  async refreshAgyConversationId(): Promise<string | undefined> {
    const command = this.activeShellCommand ?? this.getRunningCommand()
    const parsed = command ? extractCommandProgram(command) : null
    let entries: Awaited<ReturnType<AgyListRunner>>
    let claimedIds: Set<string>
    let selected: string | undefined

    if (this.isCleanedUp || !parsed || parsed.program !== 'agy') {
      return undefined
    }

    const explicitId = extractAgyConversationIdFromArgs(splitCommandArgs(parsed.args))
    if (explicitId && !this.agyConversationId) {
      this.agyConversationId = explicitId
      if (this.tabStateDir) {
        writeStoredAgyConversationId(this.tabStateDir, explicitId)
      }
      this.notifySessionDirty(false)
      return explicitId
    }

    if (this.agyTrackingInFlight || (isMockLLM() && !this.hasCustomAgyListRunner)) {
      return this.agyConversationId
    }

    this.agyTrackingInFlight = true
    try {
      entries = await this.agyListRunner()
      if (this.isCleanedUp) return undefined
      claimedIds = this.getClaimedAgyConversationIds?.(this.sessionId) ?? new Set<string>()
      selected = selectAgyConversationForTab(entries, {
        claimedIds,
        previousIds: this.agyPreLaunchIds,
        currentId: this.agyConversationId
      })
      if (selected && selected !== this.agyConversationId) {
        this.agyConversationId = selected
        if (this.tabStateDir) {
          writeStoredAgyConversationId(this.tabStateDir, selected)
        }
        this.notifySessionDirty(false)
      }
      return this.agyConversationId
    } finally {
      this.agyTrackingInFlight = false
    }
  }

  refreshClaudeSessionId(claudeDir?: string): string | undefined {
    const command = this.activeShellCommand ?? this.getRunningCommand()
    const parsed = command ? extractCommandProgram(command) : null

    if (this.isCleanedUp || !parsed || parsed.program !== 'claude') {
      return undefined
    }

    const explicitId = extractClaudeSessionIdFromArgs(splitCommandArgs(parsed.args))
    if (explicitId && !this.claudeSessionId) {
      this.claudeSessionId = explicitId
      if (this.tabStateDir) {
        writeStoredClaudeSessionId(this.tabStateDir, explicitId)
      }
      this.notifySessionDirty(false)
      return explicitId
    }

    const entries = listClaudeSessionsForCwd(this.getShellCwd(), claudeDir)
    const claimedIds = this.getClaimedClaudeSessionIds?.(this.sessionId) ?? new Set<string>()
    const selected = selectClaudeSessionForTab(entries, {
      claimedIds,
      previousIds: this.claudePreLaunchIds,
      currentId: this.claudeSessionId
    })
    if (selected && selected !== this.claudeSessionId) {
      this.claudeSessionId = selected
      if (this.tabStateDir) {
        writeStoredClaudeSessionId(this.tabStateDir, selected)
      }
      this.notifySessionDirty(false)
    }
    return this.claudeSessionId
  }

  private handleShellCommandStart(command: string): void {
    const parsed = extractCommandProgram(command)
    let explicitId: string | undefined

    this.activeShellCommand = command
    this.lastCommandStartMs = Date.now()
    if (this.agyFollowUpTimer) {
      clearTimeout(this.agyFollowUpTimer)
      this.agyFollowUpTimer = null
    }
    if (this.claudeFollowUpTimer) {
      clearTimeout(this.claudeFollowUpTimer)
      this.claudeFollowUpTimer = null
    }

    if (parsed?.program === 'agy') {
      explicitId = extractAgyConversationIdFromArgs(splitCommandArgs(parsed.args))
      if (explicitId) {
        this.agyConversationId = explicitId
        this.agyPreLaunchIds = undefined
        if (this.tabStateDir) {
          writeStoredAgyConversationId(this.tabStateDir, explicitId)
        }
      } else if (!isMockLLM() || this.hasCustomAgyListRunner) {
        this.agyListRunner().then((entries) => {
          if (this.isCleanedUp) return
          this.agyPreLaunchIds = new Set(entries.map(entry => entry.id))
          this.agyFollowUpTimer = setTimeout(() => {
            this.agyFollowUpTimer = null
            this.refreshAgyConversationId().catch(() => {})
          }, this.hasCustomAgyListRunner ? 25 : 2000)
          this.agyFollowUpTimer.unref?.()
        }).catch(() => {})
      }
      this.claudeSessionId = undefined
      this.claudePreLaunchIds = undefined
    } else if (parsed?.program === 'claude') {
      explicitId = extractClaudeSessionIdFromArgs(splitCommandArgs(parsed.args))
      if (explicitId) {
        this.claudeSessionId = explicitId
        this.claudePreLaunchIds = undefined
        if (this.tabStateDir) {
          writeStoredClaudeSessionId(this.tabStateDir, explicitId)
        }
      } else {
        this.claudeSessionId = undefined
        const preEntries = listClaudeSessionsForCwd(this.getShellCwd())
        this.claudePreLaunchIds = new Set(preEntries.map(entry => entry.id))
        this.claudeFollowUpTimer = setTimeout(() => {
          this.claudeFollowUpTimer = null
          this.refreshClaudeSessionId()
        }, isMockLLM() ? 25 : 2000)
        this.claudeFollowUpTimer.unref?.()
      }
      this.agyConversationId = undefined
      this.agyPreLaunchIds = undefined
    } else {
      this.agyConversationId = undefined
      this.agyPreLaunchIds = undefined
      this.claudeSessionId = undefined
      this.claudePreLaunchIds = undefined
    }

    this.notifySessionDirty(false)
  }

  private notifySessionDirty(includeScreen = false): void {
    if (this.isCleanedUp) return
    if (this.onSessionDirtyCallback) {
      this.onSessionDirtyCallback(includeScreen)
      return
    }
    if (!this.persistOwnSession || !this.persistentSessionId) return
    if (this.dirtyPersistTimer) {
      clearTimeout(this.dirtyPersistTimer)
    }
    this.dirtyPersistTimer = setTimeout(() => {
      this.dirtyPersistTimer = null
      if (!this.isCleanedUp) {
        this.persistSessionState(includeScreen)
      }
    }, isMockLLM() ? 10 : 250)
    this.dirtyPersistTimer.unref?.()
  }

  private persistSessionState(includeScreen: boolean): void {
    if (!this.persistOwnSession || !this.persistentSessionId) return
    const runningCommand = this.getRunningCommand()
    const appState = this.getAppState(runningCommand)
    saveSession({
      id: this.persistentSessionId,
      cwd: this.getShellCwd(),
      promptHistory: this.promptHistory,
      ...(runningCommand ? { runningCommand } : {}),
      ...(appState ? { appState } : {}),
      ...(includeScreen ? { screen: this.getSerializedScreen() } : {})
    })
  }

  private startCheckpointTimer(): void {
    const intervalSec = this.sessionsConfig.checkpointIntervalSeconds
    if (this.managed || !this.persistOwnSession || !this.persistentSessionId || intervalSec <= 0 || this.checkpointTimer) {
      return
    }
    this.checkpointTimer = setInterval(() => {
      if (this.isCleanedUp) return
      this.refreshAgyConversationId().catch(() => {})
      this.persistSessionState(true)
    }, intervalSec * 1000)
    this.checkpointTimer.unref?.()
  }

  private scheduleRestoredCommandFlush(delayMs: number): void {
    if (!this.pendingRestoredCommand || this.isCleanedUp) {
      return
    }
    if (this.restoredCommandTimer) {
      clearTimeout(this.restoredCommandTimer)
    }
    this.restoredCommandTimer = setTimeout(() => {
      this.flushRestoredCommand()
    }, delayMs)
  }

  private flushRestoredCommand(): void {
    if (this.restoredCommandTimer) {
      clearTimeout(this.restoredCommandTimer)
      this.restoredCommandTimer = null
    }
    if (!this.pendingRestoredCommand || this.isCleanedUp || !this.ptyProcess) {
      return
    }
    const command = this.pendingRestoredCommand
    this.pendingRestoredCommand = null
    this.pendingInput = command
    this.handleShellCommandStart(command)
    this.ptyProcess.write(`\x15${command}\r`)
  }

  getRunningCommand(): string | undefined {
    let statStr = ''
    let closeParen = -1
    let rest: string[] = []
    let pgrp = ''
    let tpgid = ''
    let cmdlineArgs: string[] = []
    let childPids: string[] = []
    let lastPid = ''
    let argsStr = ''

    if (this.pendingRestoredCommand) {
      return this.pendingRestoredCommand
    }
    if (!this.ptyProcess || !this.ptyProcess.pid) return undefined

    if (process.platform === 'linux') {
      try {
        statStr = readFileSync(`/proc/${this.ptyProcess.pid}/stat`, 'utf8')
        closeParen = statStr.lastIndexOf(')')
        rest = statStr.slice(closeParen + 2).split(' ')
        pgrp = rest[2]
        tpgid = rest[5]
        if (!tpgid || tpgid === '-1' || tpgid === '0' || pgrp === tpgid) return undefined
        if (this.activeShellCommand) {
          return this.activeShellCommand
        }
        cmdlineArgs = readFileSync(`/proc/${tpgid}/cmdline`, 'utf8').split('\0').filter(Boolean)
        return normalizeRunningCommand(formatShellArgs(cmdlineArgs))
      } catch {
        return undefined
      }
    }

    if (process.platform === 'darwin') {
      if (isMockLLM()) {
        return this.activeShellCommand
      }
      try {
        childPids = execSync(`pgrep -P ${this.ptyProcess.pid}`, { stdio: ['pipe', 'pipe', 'ignore'] })
          .toString()
          .trim()
          .split(/\s+/)
          .filter(Boolean)
        if (childPids.length === 0) return undefined
        if (this.activeShellCommand) {
          return this.activeShellCommand
        }
        lastPid = childPids[childPids.length - 1]
        argsStr = execSync(`ps -o args= -p ${lastPid}`, { stdio: ['pipe', 'pipe', 'ignore'] }).toString().trim()
        return normalizeRunningCommand(argsStr)
      } catch {
        return undefined
      }
    }

    return undefined
  }

  private async restoreScreen(startupLine?: string): Promise<void> {
    const trimmedRestored = this.restoredScreen.replace(/(?:\r?\n)+$/, '')
    const payload = trimmedRestored
      ? `${trimmedRestored}\x1b[0m\r\n${startupLine ? `${chalk.green(startupLine)}\r\n` : ''}`
      : (startupLine ? `${chalk.green(startupLine)}\r\n` : '')

    if (payload) {
      await new Promise<void>((resolve) => {
        this.terminal.write(payload, resolve)
      })
    }
    if (!this.isActive || !this.transport.isTTY) {
      this.pendingScrollbackLines = []
      return
    }
    if (this.pendingScrollbackLines.length > 0 && this.statusBarPosition === 'top' && this.scrollMode !== 'managed') {
      this.flushNativeScrollback()
      return
    }
    this.pendingScrollbackLines = []
    const cursor = this.getPhysicalCursorPosition()
    const rendered = renderTerminalRows(
      this.terminal,
      1,
      this.terminal.rows,
      this.getViewportRowOffset(),
      0,
      null,
      this.getViewportColOffset(),
      this.viewportBounds?.cols
    )
    const totalRows = this.transport.rows
    const rowOffset = this.getViewportRowOffset()
    const scrollRegionSeq = this.statusBarPosition === 'top'
      ? `\x1b[${rowOffset + 1};${totalRows}r`
      : `\x1b[1;${Math.max(1, totalRows - this.getActiveReservedBarHeight())}r`
    this.transport.write(`\x1b[?2026h\x1b[?25l${rendered}${scrollRegionSeq}\x1b[${cursor.row};${cursor.col}H`)
    this.spinner.refresh()
    const showCursor = this.ptyCursorHidden ? '' : '\x1b[?25h'
    this.transport.write(`\x1b[${cursor.row};${cursor.col}H${showCursor}\x1b[?2026l`)
  }

  getCachedRunningCommand(): string | undefined {
    if (process.platform === 'darwin' && !isMockLLM()) {
      return this.pendingRestoredCommand || this.activeShellCommand
    }
    return this.getRunningCommand()
  }

  getCwd(): string {
    return this.getShellCwd()
  }

  getCachedCwd(): string {
    if (process.platform === 'darwin' && !isMockLLM()) {
      if (Date.now() - this.cachedCwdAt > PROCESS_CACHE_TTL_MS) {
        this.refreshCwdAsync()
      }
      return this.cachedCwd
    }
    return this.getShellCwd()
  }

  getCachedForegroundProgram(): string | undefined {
    if (process.platform === 'darwin' && !isMockLLM()) {
      if (Date.now() - this.cachedForegroundProgramAt > PROCESS_CACHE_TTL_MS) {
        this.refreshForegroundProgramAsync()
      }
      return this.cachedForegroundProgram
    }
    return this.getForegroundProgram()
  }

  private refreshCwdAsync(): void {
    if (this.cwdRefreshInFlight || !this.ptyProcess?.pid || isMockLLM() || process.platform !== 'darwin') {
      return
    }
    const pid = this.ptyProcess.pid
    this.cwdRefreshInFlight = true
    execFile('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8' }, (err, stdout) => {
      this.cwdRefreshInFlight = false
      this.cachedCwdAt = Date.now()
      if (err || !stdout) return
      const line = stdout.split('\n').find(l => l.startsWith('n/'))
      if (!line) return
      const nextCwd = line.slice(1).trim()
      if (!nextCwd) return
      const changed = nextCwd !== this.cachedCwd
      this.cachedCwd = nextCwd
      try {
        updateSessionCwd(this.sessionId, nextCwd)
      } catch {
        // ignore
      }
      if (changed) {
        this.updateTabTitleIfChanged()
      }
    })
  }

  private refreshForegroundRunningAsync(): void {
    if (this.foregroundRunningRefreshInFlight || !this.ptyProcess?.pid || isMockLLM() || process.platform !== 'darwin') {
      return
    }
    const pid = this.ptyProcess.pid
    this.foregroundRunningRefreshInFlight = true
    execFile('pgrep', ['-P', String(pid)], { encoding: 'utf8' }, (err, stdout) => {
      this.foregroundRunningRefreshInFlight = false
      this.cachedForegroundRunningAt = Date.now()
      const running = !err && Boolean(stdout && stdout.trim().length > 0)
      const changed = running !== this.cachedForegroundRunning
      this.cachedForegroundRunning = running
      if (!running && this.cachedForegroundProgram !== undefined) {
        this.cachedForegroundProgram = undefined
        this.cachedForegroundProgramAt = this.cachedForegroundRunningAt
        this.updateTabTitleIfChanged()
      }
      if (!running && !this.isActive && this.spinner.getStatus() === 'Working') {
        this.spinner.idle(true)
      } else if (changed && !this.isActive) {
        this.onStateChangeCallback?.()
      }
    })
  }

  private refreshForegroundProgramAsync(): void {
    if (this.foregroundProgramRefreshInFlight || !this.ptyProcess?.pid || isMockLLM() || process.platform !== 'darwin') {
      return
    }
    const pid = this.ptyProcess.pid
    this.foregroundProgramRefreshInFlight = true
    execFile('pgrep', ['-P', String(pid)], { encoding: 'utf8' }, (pgrepErr, pgrepOut) => {
      const childPids = !pgrepErr && pgrepOut
        ? pgrepOut.trim().split(/\s+/).filter(Boolean)
        : []
      const now = Date.now()
      this.cachedForegroundRunning = childPids.length > 0
      this.cachedForegroundRunningAt = now
      if (childPids.length === 0) {
        this.foregroundProgramRefreshInFlight = false
        this.cachedForegroundProgram = undefined
        this.cachedForegroundProgramAt = now
        if (!this.isActive && this.spinner.getStatus() === 'Working') {
          this.spinner.idle(true)
        }
        this.updateTabTitleIfChanged()
        return
      }
      const lastPid = childPids[childPids.length - 1]
      execFile('ps', ['-o', 'args=', '-p', lastPid], { encoding: 'utf8' }, (argsErr, argsOut) => {
        execFile('ps', ['-o', 'comm=', '-p', lastPid], { encoding: 'utf8' }, (commErr, commOut) => {
          this.foregroundProgramRefreshInFlight = false
          const argsStr = !argsErr && argsOut ? argsOut.trim() : ''
          const comm = !commErr && commOut ? commOut.trim() : ''
          const cmdlineArgs = argsStr ? argsStr.split(/\s+/).filter(Boolean) : []
          this.cachedForegroundProgram = extractProgramName(cmdlineArgs, comm)
          this.cachedForegroundProgramAt = Date.now()
          this.updateTabTitleIfChanged()
        })
      })
    })
  }

  private updateTabTitleIfChanged(): void {
    const nextTitle = this.cachedForegroundProgram || this.cachedCwd
    if (nextTitle === this.lastTabTitle) return
    this.lastTabTitle = nextTitle
    if (this.isActive) {
      if (!this.inSynchronizedUpdate) {
        this.refreshStatusBar()
      }
    } else {
      this.onStateChangeCallback?.()
    }
  }

  getForegroundProgram(): string | undefined {
    let statStr = ''
    let closeParen = -1
    let rest: string[] = []
    let pgrp = ''
    let tpgid = ''
    let cmdlineArgs: string[] = []
    let comm = ''
    let childPids: string[] = []
    let lastPid = ''
    let argsStr = ''

    if (!this.ptyProcess || !this.ptyProcess.pid) return undefined

    if (process.platform === 'linux') {
      try {
        statStr = readFileSync(`/proc/${this.ptyProcess.pid}/stat`, 'utf8')
        closeParen = statStr.lastIndexOf(')')
        rest = statStr.slice(closeParen + 2).split(' ')
        pgrp = rest[2]
        tpgid = rest[5]
        if (!tpgid || tpgid === '-1' || tpgid === '0' || pgrp === tpgid) return undefined
        try {
          cmdlineArgs = readFileSync(`/proc/${tpgid}/cmdline`, 'utf8').split('\0').filter(Boolean)
        } catch {
          cmdlineArgs = []
        }
        try {
          comm = readFileSync(`/proc/${tpgid}/comm`, 'utf8').trim()
        } catch {
          comm = ''
        }
        return extractProgramName(cmdlineArgs, comm)
      } catch {
        return undefined
      }
    }

    if (process.platform === 'darwin' && !isMockLLM()) {
      try {
        childPids = execSync(`pgrep -P ${this.ptyProcess.pid}`, { stdio: ['pipe', 'pipe', 'ignore'] })
          .toString()
          .trim()
          .split(/\s+/)
          .filter(Boolean)
        if (childPids.length === 0) return undefined
        lastPid = childPids[childPids.length - 1]
        try {
          argsStr = execSync(`ps -o args= -p ${lastPid}`, { stdio: ['pipe', 'pipe', 'ignore'] }).toString().trim()
        } catch {
          argsStr = ''
        }
        try {
          comm = execSync(`ps -o comm= -p ${lastPid}`, { stdio: ['pipe', 'pipe', 'ignore'] }).toString().trim()
        } catch {
          comm = ''
        }
        cmdlineArgs = argsStr ? argsStr.split(/\s+/).filter(Boolean) : []
        return extractProgramName(cmdlineArgs, comm)
      } catch {
        return undefined
      }
    }

    return undefined
  }

  private syncTabTitle(): void {
    if (process.platform === 'darwin' && !isMockLLM()) {
      this.refreshCwdAsync()
      this.refreshForegroundProgramAsync()
      return
    }
    const cwd = this.getShellCwd()
    const program = this.getForegroundProgram()
    const nextTitle = program || cwd

    if (nextTitle === this.lastTabTitle) return
    this.lastTabTitle = nextTitle
    if (this.isActive) {
      if (!this.inSynchronizedUpdate) {
        this.refreshStatusBar()
      }
    } else {
      this.onStateChangeCallback?.()
    }
  }

  setTheme(theme: TerminalTheme, customBgHex?: string) {
    this.terminal.write('', () => {
      this.spinner.setTheme(theme, customBgHex)
    })
  }

  setFocused(focused: boolean) {
    this.isFocused = focused
  }

  getTabStatus(): { color: SpinnerColor, hasActivity: boolean } {
    const spinnerColor = this.spinner.getStatusColor()
    let color: SpinnerColor
    if (spinnerColor === 'red' || (!this.isActive && this.hasUnreadFailure)) {
      color = 'red'
    } else if (
      (!this.isActive && this.hasUnreadActivity) ||
      spinnerColor === 'orange' ||
      spinnerColor === 'yellow'
    ) {
      color = 'orange'
    } else {
      color = 'green'
    }
    const hasActivity = this.hasUnreadActivity || this.hasUnreadFailure || this.isProcessing || this.waitingForCommandConfirm || this.waitingForSecurityConfirm || Boolean(this.activeInteractionPrompt) || color !== 'green'
    return { color, hasActivity }
  }

  consumeLastTabStatusChangeOutput(): string | undefined {
    const output = this.lastTabStatusChangeOutput
    this.lastTabStatusChangeOutput = ''
    return output || undefined
  }

  getTabIndexAt(col: number, row: number): number | null {
    if (!this.isActive || this.isHiddenForApp) return null
    return this.spinner.getTabIndexAt(col, row)
  }

  getTabBarHitTargets(): TabBarHitTarget[] {
    if (!this.isActive || this.isHiddenForApp) return []
    return this.spinner.getTabBarHitTargets()
  }

  getLinkAtScreenPoint(col: number, row: number): string | null {
    if (!this.isActive || this.isHiddenForApp || this.inAlternateScreen || !this.isManagedScrollActive()) {
      return null
    }
    const isOverlayOpen = this.spinner.isChatMode() || this.spinner.isAlertMode() || this.spinner.isPrompting() || this.spinner.isShowingResponse()
    if (isOverlayOpen) {
      const barHeight = this.spinner.getBarHeight()
      const totalRows = this.transport.rows
      const insideOverlay = this.statusBarPosition === 'top'
        ? row <= barHeight
        : row > totalRows - barHeight
      if (insideOverlay) {
        return null
      }
    }
    const { point, logicalRow } = this.mapMouseToBufferPoint(row, col)
    if (logicalRow < 1 || logicalRow > this.terminal.rows) {
      return null
    }
    return findLinkTargetAtBufferPoint(this.terminal, point.line, point.col, this.cachedCwd)
  }

  isInfoPopupOpen(): boolean {
    return this.infoPopupOpen
  }

  showInfoPopup(): void {
    if (!this.isActive || this.isHiddenForApp) return
    if (!this.infoPopupOpen) {
      this.infoPopupSnapshot = this.spinner.getStatusSnapshot()
      this.infoPopupOpen = true
    }
    this.isPromptMode = false
    this.promptBuffer = ''
    this.promptCursor = 0
    const extraLines: string[] = []
    if (this.availableUpdate?.updateAvailable) {
      extraLines.push(`Update available: v${this.availableUpdate.latestVersion} (run /update)`)
    }
    if (this.cveNotice) {
      extraLines.push(this.cveNotice)
    }
    const infoBody = extraLines.length > 0
      ? `${formatHalBuildInfo()}\n\n${extraLines.join('\n')}`
      : formatHalBuildInfo()
    this.spinner.showAlert(
      infoBody,
      'Press Esc to close',
      'Watching',
      'green'
    )
  }

  closeInfoPopup(): void {
    if (!this.infoPopupOpen) return
    this.infoPopupOpen = false
    const snapshot = this.infoPopupSnapshot
    this.infoPopupSnapshot = null
    if (snapshot) {
      this.spinner.restoreStatusSnapshot(snapshot)
    } else {
      this.spinner.idle(true)
    }
  }

  refreshStatusBar() {
    if (!this.isActive || this.isHiddenForApp) return
    this.terminal.write('', () => {
      if (!this.isActive || this.isHiddenForApp) return
      if (this.isPromptMode && !this.spinner.isChatMode()) {
        this.spinner.prompt(this.promptBuffer, this.promptCursor)
      } else {
        this.spinner.refresh()
      }
    })
  }

  setViewportBounds(bounds: ViewportBounds | null) {
    this.viewportBounds = bounds
    if (bounds && this.isHiddenForApp) {
      this.isHiddenForApp = false
    }
    const totalRows = this.transport.rows
    const cols = bounds?.cols ?? this.transport.cols
    const rows = bounds?.rows ?? (this.isHiddenForApp ? totalRows : Math.max(1, totalRows - this.getActiveReservedBarHeight()))
    if (this.terminal.cols !== cols || this.terminal.rows !== rows) {
      this.ptyProcess.resize(cols, rows)
      this.terminal.resize(cols, rows)
      this.lastScrollbackBaseY = this.terminal.buffer.active.baseY
      if (this.scrollOffset > this.terminal.buffer.active.baseY) {
        this.scrollOffset = this.terminal.buffer.active.baseY
      }
    }
  }

  getViewportBounds(): ViewportBounds | null {
    return this.viewportBounds
  }

  setPaneFocused(focused: boolean) {
    this.isPaneFocused = focused
    if (focused) {
      this.spinner.resume()
    } else {
      this.spinner.pause()
    }
  }

  setOnUnfocusedRepaint(callback?: () => void) {
    this.onUnfocusedRepaintCallback = callback
  }

  setOnOverlayClear(callback?: () => void) {
    this.onOverlayClearCallback = callback
  }

  getStatusBarPosition(): StatusBarPosition {
    return this.statusBarPosition
  }

  getBaseBarHeight(): number {
    return this.spinner.getBaseBarHeight()
  }

  setStatusBarPosition(position: StatusBarPosition): void {
    if (this.statusBarPosition === position) return
    this.statusBarPosition = position
    this.spinner.setPosition(position)
    if (this.isActive && this.transport.isTTY && !this.isHiddenForApp) {
      this.spinner.applyScrollRegion()
      this.repaintConsoleViewport()
      if (this.isPromptMode) {
        this.spinner.prompt(this.promptBuffer, this.promptCursor)
      } else {
        this.spinner.refresh()
      }
    }
  }

  private changeStatusBarPosition(target?: StatusBarPosition): StatusBarPosition {
    const next: StatusBarPosition = target ?? (this.statusBarPosition === 'top' ? 'bottom' : 'top')
    if (this.onStatusBarPositionChangeCallback) {
      this.onStatusBarPositionChangeCallback(next)
    } else {
      setConfigValue('status_bar_position', next)
      this.setStatusBarPosition(next)
    }
    return next
  }

  repaintViewport() {
    this.repaintConsoleViewport()
  }

  focusCursor() {
    if (!this.isActive || !this.transport.isTTY || this.isHiddenForApp) return
    if (!this.isPromptMode && !this.spinner.isChatMode() && !this.spinner.isAlertMode()) {
      const cursor = this.getPhysicalCursorPosition()
      const showCursor = (this.ptyCursorHidden || this.scrollOffset > 0) ? '' : '\x1b[?25h'
      this.transport.write(`\x1b[${cursor.row};${cursor.col}H${showCursor}`)
    }
  }

  detach() {
    if (!this.isActive) return
    this.isActive = false
    this.clearSelection(false)
    this.clearOverlayBackgroundRepaintTimer()
    this.clearNativeScrollbackFlush()
    this.spinner.pause()
  }

  private getEffectiveChatDialogMode(): ChatDialogMode {
    return getChatDialogMode(loadConfig(this.configPath))
  }

  private getActiveReservedBarHeight(): number {
    if (this.isHiddenForApp) return 0
    return this.getEffectiveChatDialogMode() === 'push'
      ? this.spinner.getBarHeight()
      : this.spinner.getBaseBarHeight()
  }

  private handleOverlayHeightChange(newHeight: number, oldHeight: number) {
    if (!this.isActive || this.isHiddenForApp || this.viewportBounds) return
    if (this.getEffectiveChatDialogMode() !== 'push') return

    const totalRows = this.transport.rows
    const cols = this.transport.cols
    const targetRows = Math.max(1, totalRows - newHeight)
    if (this.terminal.cols !== cols || this.terminal.rows !== targetRows) {
      this.ptyProcess.resize(cols, targetRows)
      this.terminal.resize(cols, targetRows)
      this.lastScrollbackBaseY = this.terminal.buffer.active.baseY
      if (this.scrollOffset > this.terminal.buffer.active.baseY) {
        this.scrollOffset = this.terminal.buffer.active.baseY
      }
    }

    if (newHeight < oldHeight) {
      this.ptyOutputWhileOverlayOpen = true
      return
    }

    const rowOffset = this.getViewportRowOffset()
    const scrollSeq = this.statusBarPosition === 'top'
      ? `\x1b[${newHeight + 1};${totalRows}r`
      : `\x1b[1;${targetRows}r`
    const rendered = renderTerminalRows(
      this.terminal,
      1,
      this.terminal.rows,
      rowOffset,
      this.scrollOffset,
      this.getActiveSelectionRange(),
      this.getViewportColOffset(),
      this.viewportBounds?.cols
    )
    this.transport.write(`\x1b[?25l${scrollSeq}${rendered}`)
  }

  private getViewportRowOffset(): number {
    if (this.viewportBounds) return this.viewportBounds.rowOffset
    return (!this.isHiddenForApp && this.statusBarPosition === 'top') ? this.getActiveReservedBarHeight() : 0
  }

  private getViewportColOffset(): number {
    return this.viewportBounds ? this.viewportBounds.colOffset : 0
  }

  private getPhysicalCursorPosition(): { row: number, col: number } {
    const pos = getTerminalCursorPosition(this.terminal)
    return {
      row: pos.row + this.getViewportRowOffset(),
      col: pos.col + this.getViewportColOffset()
    }
  }

  attach(afterAttach?: () => void) {
    const totalRows = this.transport.rows
    const cols = this.viewportBounds?.cols ?? this.transport.cols
    const rows = this.viewportBounds?.rows ?? (this.isHiddenForApp ? totalRows : Math.max(1, totalRows - this.getActiveReservedBarHeight()))

    this.isActive = true
    this.hasUnreadActivity = false
    this.hasUnreadFailure = false
    this.lastTabStatusChangeOutput = ''
    this.topBarTransformer.clearPending()

    if (this.terminal.cols !== cols || this.terminal.rows !== rows) {
      this.ptyProcess.resize(cols, rows)
      this.terminal.resize(cols, rows)
      this.lastScrollbackBaseY = this.terminal.buffer.active.baseY
    }

    this.terminal.write('', () => {
      if (!this.isActive) return
      const rowOffset = this.getViewportRowOffset()
      const colOffset = this.getViewportColOffset()
      const rendered = renderTerminalRows(
        this.terminal,
        1,
        this.terminal.rows,
        rowOffset,
        this.scrollOffset,
        this.getActiveSelectionRange(),
        colOffset,
        this.viewportBounds?.cols
      )
      const cursor = this.getPhysicalCursorPosition()
      const pasteModeSeq = (this.isPromptMode || this.ptyBracketedPasteEnabled) ? '\x1b[?2004h' : '\x1b[?2004l'
      const mouseModeSeq = this.isManagedScrollActive()
        ? (this.isPtyMouseTrackingEnabled() ? OSC_22_RESET_CURSOR : MANAGED_MOUSE_ENABLE)
        : ''
      const resetScrollSeq = this.viewportBounds ? '' : '\x1b[r'

      if (this.transport.isTTY) {
        const prefix = this.isPaneFocused ? '' : '\x1b7'
        const suffix = this.isPaneFocused ? `\x1b[${cursor.row};${cursor.col}H` : '\x1b8'
        this.transport.write(`${prefix}\x1b[?25l${resetScrollSeq}${pasteModeSeq}${mouseModeSeq}${rendered}${suffix}`)
      }

      if (this.isHiddenForApp) {
        if (this.transport.isTTY && this.isPaneFocused) {
          this.transport.write('\x1b[?25h')
        }
        return
      }

      if (this.isPaneFocused) {
        this.spinner.resume()
        if (!this.isPromptMode && !this.spinner.isChatMode() && !this.spinner.isAlertMode()) {
          if (this.transport.isTTY) {
            const showCursor = (this.ptyCursorHidden || this.scrollOffset > 0) ? '' : '\x1b[?25h'
            this.transport.write(`\x1b[${cursor.row};${cursor.col}H${showCursor}`)
          }
        }
      } else {
        this.spinner.pause()
      }
      afterAttach?.()
    })
  }

  terminate() {
    this.flushHistory()
    this.cleanup()
    try {
      this.ptyProcess.kill()
    } catch {
      // ignore if PTY already exited
    }
    this.terminal.dispose()
  }

  private setupIpcServer() {
    this.socketPath = path.join(os.tmpdir(), `hal-shell-${this.sessionId}.sock`)
    if (this.persistentSessionId && existsSync(this.socketPath)) {
      // A restored session id may leave a stale socket behind if Hal was killed abruptly
      unlinkSync(this.socketPath)
    }

    const isValidIpcToken = (provided: unknown): boolean => {
      if (typeof provided !== 'string' || !provided) return false
      const expectedBuf = Buffer.from(this.ipcToken, 'utf8')
      const providedBuf = Buffer.from(provided, 'utf8')
      if (providedBuf.length !== expectedBuf.length) return false
      return crypto.timingSafeEqual(providedBuf, expectedBuf)
    }

    this.ipcServer = net.createServer((client) => {
      let buffer = ''
      client.on('data', (data) => {
        buffer += data.toString()
      })
      client.on('end', () => {
        if (!buffer) return
        try {
          const payload = JSON.parse(buffer)
          if (!payload || typeof payload !== 'object' || !isValidIpcToken(payload.token)) {
            return
          }
          if (payload.type === 'query' && typeof payload.query === 'string') {
            this.queryQueue.push(payload.query)
            this.processNextQuery()
          } else if (payload.type === 'command' && typeof payload.command === 'string') {
            const cmd = payload.command
            // eslint-disable-next-line no-control-regex
            if (!cmd.trim() || /[\x00-\x1f\x7f]/.test(cmd)) return
            if (this.securityConfig.enabled && !this.securityAgent.checkCommand(cmd).isSafe) return
            this.ptyProcess.write(cmd + '\r')
          } else if (payload.type === 'notify') {
            const message = typeof payload.message === 'string' ? payload.message : ''
            const validColors = new Set(['green', 'orange', 'yellow', 'red'])
            const color = validColors.has(payload.color) ? payload.color : undefined
            const ttlMs = typeof payload.ttlMs === 'number' && Number.isFinite(payload.ttlMs) && payload.ttlMs >= 0
              ? payload.ttlMs
              : undefined
            this.spinner.say(message, { color, ttlMs })
          }
        } catch {
          // Ignore malformed or unauthenticated IPC payloads
        }
      })
    })

    this.ipcServer.listen(this.socketPath, () => {
      if (this.socketPath && existsSync(this.socketPath)) {
        chmodSync(this.socketPath, 0o600)
      }
    })
  }

  private isChatShortcut(chunk: string): boolean {
    return (
      matchesShortcutInput(chunk, this.shortcutBindings) ||
      Boolean(this.shortcutSequence && chunk === this.shortcutSequence)
    )
  }

  async start() {
    await this.brain.init()

    cleanStaleSessions()
    this.scheduleUpdateCheck()
    this.scheduleCveCheck()
    this.scheduleSecurityWatch()
    this.checkSigningStatusOnStartup()

    this.mcpServer = await startHalMcpServer({
      id: this.sessionId,
      name: this.sessionId,
      pid: process.pid,
      token: this.sessionToken,
      startedAt: this.startedAt,
      getCwd: () => this.getShellCwd(),
      getStatus: () => this.getSessionStatus(),
      getIsFocused: () => this.isFocused,
      getActiveCommand: () => this.getActiveCommand(),
      getRecentOutput: () => this.getRecentOutput(),
      getLastFailedCommand: () => this.lastFailedCommand,
      getPendingFix: () => this.pendingFixCommand || undefined,
      getHistory: (limit: number) => this.getRecentHistory(limit),
      executeCommand: (command: string) => this.executeRemoteCommand(command)
    })

    registerSession({
      id: this.sessionId,
      name: this.sessionId,
      pid: process.pid,
      port: this.mcpServer.port,
      token: this.sessionToken,
      cwd: this.initialCwd,
      startedAt: this.startedAt
    })

    // Enable terminal focus reporting, reset Kitty keyboard protocol & modifyOtherKeys,
    // and wipe the screen so both the real and headless terminals start cleanly at (1, 1)
    if (this.transport.isTTY) {
      const startRow = 1 + this.getViewportRowOffset()
      if (!this.managed) {
        const managedInit = this.scrollMode === 'managed' ? `\x1b[?1049h${MANAGED_MOUSE_ENABLE}${OSC_22_TEXT_CURSOR}` : ''
        this.transport.write(`${managedInit}\x1b[?1004h\x1b[?2031h\x1b[=0u\x1b[<u\x1b[<2u\x1b[>4;0m\x1b[2J\x1b[${startRow};1H`)
      } else if (this.isActive) {
        this.transport.write(`\x1b[r\x1b[2J\x1b[${startRow};1H`)
      }
      if (this.isActive) {
        this.spinner.setupScrollRegion()
      }
    }

    let shortcutMsg = 'type "hal <query>"'
    if (this.rawShortcut && this.shortcutBindings.length > 0) {
      shortcutMsg = `press ${this.shortcutBindings.join(' / ')} or ` + shortcutMsg
    }
    const startupLine = `Starting Hal Shell [${this.sessionId}]... (${shortcutMsg.charAt(0).toUpperCase() + shortcutMsg.slice(1)} to ask AI)`
    if (this.restoredScreen) {
      await this.restoreScreen(startupLine)
      this.restoredScreen = ''
      this.persistSessionState(false)
    } else {
      this.persistSessionState(false)
      if (this.isActive) {
        if (this.transport.isTTY) {
          this.transport.write(`${chalk.green(startupLine)}\r\n`)
        } else {
          console.log(chalk.green(startupLine))
        }
      }
      await new Promise<void>((resolve) => {
        this.terminal.write(startupLine + '\r\n', resolve)
      })
    }
    this.spinner.idle()
    if (this.isActive && !isMockLLM()) {
      const missing = getMissingConfigOptions()
      if (missing.missingSections.length > 0 || missing.missingSubKeys.length > 0) {
        this.spinner.say("New config options available — run 'hal config sync'", { color: 'green', ttlMs: 10000 })
      }
    }

    // Pipe PTY output to stdout and headless terminal
    let debounceRefresh: NodeJS.Timeout | null = null
    let idleTimer: NodeJS.Timeout | null = null
    this.ptyProcess.onData((data) => {
      let processData = data
      const exitCodesToHandle: number[] = []
      let capturedShellCommand: string | undefined
      // eslint-disable-next-line no-control-regex
      const dsrMatches = data.match(/\x1b\[6n/g)
      if (dsrMatches) {
        this.pendingDsrCount += dsrMatches.length
        if (this.pendingRestoredCommand) {
          this.scheduleRestoredCommandFlush(isMockLLM() ? 50 : 200)
        }
      }

      // eslint-disable-next-line no-control-regex
      const osc133Matches = [...data.matchAll(/\x1b\]133;D(?:;(-?\d+))?(?:\x07|\x1b\\)/g)]
      const lastOsc133DIndex = osc133Matches.length > 0 ? (osc133Matches[osc133Matches.length - 1].index ?? -1) : -1
      // eslint-disable-next-line no-control-regex
      const osc133CMatches = [...data.matchAll(/\x1b\]133;C(?:;([^\x07\x1b]*))?(?:\x07|\x1b\\)/g)]
      const lastOsc133CIndex = osc133CMatches.length > 0 ? (osc133CMatches[osc133CMatches.length - 1].index ?? -1) : -1
      if (osc133Matches.length > 0) {
        for (const match of osc133Matches) {
          const codeStr = match[1]
          const code = codeStr !== undefined ? parseInt(codeStr, 10) : 0
          exitCodesToHandle.push(code)
        }
        // eslint-disable-next-line no-control-regex
        processData = processData.replace(/\x1b\]133;D(?:;(-?\d+))?(?:\x07|\x1b\\)/g, '')
      }
      if (osc133CMatches.length > 0) {
        const lastCmd = normalizeRunningCommand(osc133CMatches[osc133CMatches.length - 1][1])
        if (lastCmd && lastOsc133CIndex >= lastOsc133DIndex) {
          capturedShellCommand = lastCmd
        }
        // eslint-disable-next-line no-control-regex
        processData = processData.replace(/\x1b\]133;C(?:;[^\x07\x1b]*)?(?:\x07|\x1b\\)/g, '')
      }

      if (processData.includes('__hal_precmd') || processData.includes('__hal_preexec') || processData.includes('__hal_prompt_cmd') || processData.includes('add-zsh-hook')) {
        processData = processData
          .split(/[\r\n]+/)
          .filter(line => !line.includes('__hal_precmd') && !line.includes('__hal_preexec') && !line.includes('__hal_prompt_cmd') && !line.includes('add-zsh-hook'))
          .join('\r\n')
      }

      if (this.statusBarPosition === 'bottom' && !this.inAlternateScreen && !this.isHiddenForApp && this.spinner.getStatus() !== 'Working' && CLEAR_BELOW_REGEX.test(processData)) {
        processData = processData.replace(CLEAR_BELOW_REGEX, '')
      }

      if (processData) {
        const altEnterMatches = [...processData.matchAll(ALT_SCREEN_ENTER_REGEX)]
        const altExitMatches = [...processData.matchAll(ALT_SCREEN_EXIT_REGEX)]
        const lastAltEnter = altEnterMatches.length > 0 ? (altEnterMatches[altEnterMatches.length - 1].index ?? -1) : -1
        const lastAltExit = altExitMatches.length > 0 ? (altExitMatches[altExitMatches.length - 1].index ?? -1) : -1
        const enteringAltScreen = lastAltEnter > lastAltExit
        const exitingAltScreen = lastAltExit > lastAltEnter

        const syncBeginMatches = [...processData.matchAll(SYNC_OUTPUT_BEGIN_REGEX)]
        const syncEndMatches = [...processData.matchAll(SYNC_OUTPUT_END_REGEX)]
        const lastSyncBegin = syncBeginMatches.length > 0 ? (syncBeginMatches[syncBeginMatches.length - 1].index ?? -1) : -1
        const lastSyncEnd = syncEndMatches.length > 0 ? (syncEndMatches[syncEndMatches.length - 1].index ?? -1) : -1
        const syncOutputEnded = lastSyncEnd > -1 && lastSyncEnd >= lastSyncBegin
        if (lastSyncBegin > lastSyncEnd) {
          this.inSynchronizedUpdate = true
        } else if (lastSyncEnd > lastSyncBegin) {
          this.inSynchronizedUpdate = false
        }

        const cursorHideMatches = [...processData.matchAll(CURSOR_HIDE_REGEX)]
        const cursorShowMatches = [...processData.matchAll(CURSOR_SHOW_REGEX)]
        const lastCursorHide = cursorHideMatches.length > 0 ? (cursorHideMatches[cursorHideMatches.length - 1].index ?? -1) : -1
        const lastCursorShow = cursorShowMatches.length > 0 ? (cursorShowMatches[cursorShowMatches.length - 1].index ?? -1) : -1
        if (lastCursorHide > lastCursorShow) {
          this.ptyCursorHidden = true
        } else if (lastCursorShow > lastCursorHide) {
          this.ptyCursorHidden = false
        }

        const bpEnterIdx = processData.lastIndexOf('\x1b[?2004h')
        const bpExitIdx = processData.lastIndexOf('\x1b[?2004l')
        if (bpEnterIdx > bpExitIdx) {
          this.ptyBracketedPasteEnabled = true
        } else if (bpExitIdx > bpEnterIdx) {
          this.ptyBracketedPasteEnabled = false
        }

        const hadPtyMouse = this.isPtyMouseTrackingEnabled()
        const ptyDisabledMouse = this.updatePtyMouseModes(processData)
        const ptyEnabledMouse = !hadPtyMouse && this.isPtyMouseTrackingEnabled()

        if (enteringAltScreen) {
          this.inAlternateScreen = true
          this.clearSelection(false)
          if (this.scrollOffset > 0) {
            this.scrollOffset = 0
            this.spinner.setConsoleScrollIndicator(0, this.terminal.buffer.active.baseY, false)
          }
          if (this.spinner.getStatus() === 'Working') {
            this.spinner.idle(true)
            this.onStateChangeCallback?.()
          }
          this.cachedForegroundRunning = true
          this.cachedForegroundRunningAt = Date.now()
          this.refreshForegroundProgramAsync()
          if (!this.isHiddenForApp) {
            const fgApp = this.getForegroundProcessName()
            if (fgApp && matchesHiddenApp(fgApp, this.hiddenApps)) {
              this.hideForForegroundApp()
            }
          }
        } else if (exitingAltScreen) {
          this.inAlternateScreen = false
          if (this.scrollMode === 'managed') {
            this.pendingAltExitRepaint = true
          }
          this.refreshForegroundProgramAsync()
        }

        this.outputBuffer += processData
        if (this.outputBuffer.length > MAX_OUTPUT_BUFFER_CHARS) {
          this.outputBuffer = this.outputBuffer.slice(-MAX_OUTPUT_BUFFER_CHARS)
        }
        this.pendingTerminalWrites++
        try {
          this.terminal.write(processData, () => {
            this.pendingTerminalWrites = Math.max(0, this.pendingTerminalWrites - 1)
            if (this.pendingScrollbackLines.length > 0 && this.pendingTerminalWrites === 0 && !this.inSynchronizedUpdate) {
              this.scheduleNativeScrollbackFlush()
            }
            if (this.viewportBounds && this.pendingTerminalWrites === 0 && !this.inSynchronizedUpdate) {
              if (this.isActive && !this.isHiddenForApp && this.transport.isTTY && this.scrollOffset === 0) {
                this.repaintConsoleViewport()
              }
            }
            if (this.pendingAltExitRepaint && this.pendingTerminalWrites === 0 && !this.inSynchronizedUpdate) {
              this.pendingAltExitRepaint = false
              if (this.isActive && !this.isHiddenForApp && this.transport.isTTY) {
                this.repaintConsoleViewport()
                this.spinner.applyScrollRegion()
                this.spinner.refresh()
              }
            }
            if (this.pendingStatusBarRefresh && this.pendingTerminalWrites === 0 && !this.inSynchronizedUpdate) {
              const reapplyScrollRegion = this.pendingScrollRegionReapply
              this.pendingStatusBarRefresh = false
              this.pendingScrollRegionReapply = false
              if (this.isActive && !this.isHiddenForApp) {
                const isOverlayOpen = this.spinner.isChatMode() || this.spinner.isAlertMode() || this.spinner.isPrompting()
                if (!isOverlayOpen) {
                  if (reapplyScrollRegion && this.statusBarPosition === 'bottom') {
                    this.spinner.applyScrollRegion()
                  }
                  this.spinner.refresh()
                }
              }
            }
          })
        } catch {
          this.pendingTerminalWrites = Math.max(0, this.pendingTerminalWrites - 1)
        }

        if (this.isActive) {
          if (this.isHiddenForApp) {
            const { output, endedWithCR } = preserveBareLineFeeds(processData, this.lastStdoutEndedWithCR)
            this.lastStdoutEndedWithCR = endedWithCR
            this.transport.write(output)
          } else if (this.scrollOffset > 0) {
            if (this.isManagedScrollActive() && this.transport.isTTY) {
              if (ptyEnabledMouse) {
                this.transport.write(OSC_22_RESET_CURSOR)
              } else if (ptyDisabledMouse && !this.isPtyMouseTrackingEnabled()) {
                this.transport.write(MANAGED_MOUSE_ENABLE)
              }
            }
          } else {
            const isOverlayOpen = this.spinner.isChatMode() || this.spinner.isAlertMode() || this.spinner.isPrompting()
            if (isOverlayOpen) {
              if (enteringAltScreen || exitingAltScreen) {
                if (this.scrollMode !== 'managed') {
                  this.transport.write(enteringAltScreen ? '\x1b[?1049h' : '\x1b[?1049l')
                }
                this.spinner.applyScrollRegion()
                this.spinner.refresh()
              }
              if (this.isManagedScrollActive() && this.transport.isTTY) {
                if (ptyEnabledMouse) {
                  this.transport.write(OSC_22_RESET_CURSOR)
                } else if (ptyDisabledMouse && !this.isPtyMouseTrackingEnabled()) {
                  this.transport.write(MANAGED_MOUSE_ENABLE)
                }
              }
              this.ptyOutputWhileOverlayOpen = true
              this.scheduleOverlayBackgroundRepaint()
            } else if (this.viewportBounds) {
              // Split pane output is painted strictly within viewportBounds via terminal.write callback
              const mouseRestoreSeq = this.isManagedScrollActive()
                ? (ptyEnabledMouse
                  ? OSC_22_RESET_CURSOR
                  : (ptyDisabledMouse && !this.isPtyMouseTrackingEnabled() ? MANAGED_MOUSE_ENABLE : ''))
                : ''
              if (mouseRestoreSeq) {
                this.transport.write(mouseRestoreSeq)
              }
            } else {
              const transformed = this.statusBarPosition === 'top'
                ? this.topBarTransformer.transform(processData, this.transport.rows, this.getViewportRowOffset(), {
                  manageAltScreen: this.scrollMode === 'managed'
                })
                : (this.scrollMode === 'managed' ? stripAltScreenSequences(processData) : processData)
              const { output: stdoutData, endedWithCR } = preserveBareLineFeeds(transformed, this.lastStdoutEndedWithCR)
              this.lastStdoutEndedWithCR = endedWithCR
              const mouseRestoreSeq = this.isManagedScrollActive()
                ? (ptyEnabledMouse
                  ? OSC_22_RESET_CURSOR
                  : (ptyDisabledMouse && !this.isPtyMouseTrackingEnabled() ? MANAGED_MOUSE_ENABLE : ''))
                : ''
              if (stdoutData || mouseRestoreSeq) {
                this.transport.write(`${stdoutData}${mouseRestoreSeq}`)
              }
              if (
                enteringAltScreen ||
                exitingAltScreen ||
                SCROLL_REGION_RESET_REGEX.test(processData) ||
                SCROLL_REGION_RESET_REGEX.test(transformed)
              ) {
                this.pendingStatusBarRefresh = true
                if (this.statusBarPosition === 'bottom') {
                  this.pendingScrollRegionReapply = true
                }
              } else if (
                CLEAR_SCREEN_REGEX.test(processData) ||
                CLEAR_SCREEN_REGEX.test(transformed) ||
                (this.statusBarPosition === 'bottom' && (CLEAR_BELOW_REGEX.test(processData) || syncOutputEnded))
              ) {
                this.pendingStatusBarRefresh = true
              }
            }
          }
        } else if (!this.hasUnreadActivity && hasMeaningfulTabActivity(processData)) {
          this.hasUnreadActivity = true
          this.lastTabStatusChangeOutput = formatTabStatusChangeOutput(processData)
          this.onStateChangeCallback?.()
        }
      }

      for (const code of exitCodesToHandle) {
        this.handleExitCode(code)
      }
      if (capturedShellCommand) {
        this.handleShellCommandStart(capturedShellCommand)
      }

      if (!processData && exitCodesToHandle.length === 0) return

      if (this.statusBarPosition === 'bottom' && !debounceRefresh) {
        debounceRefresh = setTimeout(() => {
          debounceRefresh = null
          if (!this.isActive || this.isHiddenForApp || this.inSynchronizedUpdate) return
          this.terminal.write('', () => {
            if (!this.isActive || this.isHiddenForApp || this.inSynchronizedUpdate || this.pendingTerminalWrites > 0) return
            this.spinner.refresh()
          })
        }, 50)
      }

      if (idleTimer) clearTimeout(idleTimer)
      const isInteractiveFg = this.isCommandRunning() && isInlineInteractiveCommand(this.activeShellCommand || this.pendingInput)
      const idleDelayMs = isInteractiveFg
        ? (isMockLLM() ? 50 : this.idleTimeoutMs)
        : (process.platform === 'linux' || isMockLLM() ? 50 : this.idleTimeoutMs)
      idleTimer = setTimeout(() => {
        if (this.isHiddenForApp) {
          if (!isMockLLM() && !this.isCommandRunning() && !this.inAlternateScreen) {
            this.restoreFromHiddenApp()
          }
          return
        }
        if (!this.isProcessing && !this.waitingForCommandConfirm && !this.waitingForSecurityConfirm && !this.activeInteractionPrompt && !this.spinner.isShowingResponse() && !this.isPromptMode) {
          const canReturnInteractiveToWatching = this.spinner.getStatus() === 'Working' && isInlineInteractiveCommand(this.activeShellCommand || this.pendingInput)
          if (!this.pendingFixCommand && (!this.isCommandRunning() || canReturnInteractiveToWatching)) {
            if (this.isActive) {
              if (process.platform === 'darwin' && !isMockLLM()) {
                this.refreshCwdAsync()
                this.refreshForegroundProgramAsync()
                this.lastTabTitle = this.cachedForegroundProgram || this.cachedCwd
              } else {
                this.lastTabTitle = this.getForegroundProgram() || this.getShellCwd()
              }
              this.terminal.write('', () => {
                this.spinner.idle(true)
              })
            } else {
              if (this.spinner.getStatus() === 'Working') {
                this.spinner.idle(true)
                this.onStateChangeCallback?.()
              }
              this.syncTabTitle()
            }
          } else {
            this.syncTabTitle()
          }
        } else {
          this.syncTabTitle()
        }
      }, idleDelayMs)
    })

    this.ptyProcess.onExit(() => {
      if (this.isReloading) return
      this.flushHistory()
      // eslint-disable-next-line no-control-regex
      if (this.inputBuffer.replace(/[\x00-\x1F\x7F]/g, '').trim()) {
        this.pendingInput = this.inputBuffer
        this.pendingStartTime = this.commandStartTime
        this.flushHistory()
      }
      this.cleanup()
      this.terminal.dispose()
      if (this.managed) {
        this.onExitCallback?.(this)
      } else {
        setTimeout(() => process.exit(0), isMockLLM() ? 0 : 10)
      }
    })

    if (!this.managed) {
      // Setup input handling
      this.wasRaw = this.transport.isRaw
      this.transport.setRawMode(true)
      this.transport.resumeInput()

      this.unsubscribeData = this.transport.onData(async (chunk: string) => {
        await this.handleInput(chunk)
      })

      // Detect terminal light/dark theme from COLORFGBG and OSC 11 background color query
      const envTheme = detectThemeFromColorFgBg(process.env.COLORFGBG)
      if (envTheme) {
        this.spinner.setTheme(envTheme)
      }
      if (this.transport.isTTY && this.transport.isInputTTY) {
        this.transport.write(OSC_11_QUERY)
      }

      // Start routine background scheduler
      this.routineScheduler?.start()

      // Clean up terminal settings on process exit/signals
      process.on('exit', this.exitHandler)
      process.on('SIGINT', this.signalHandler)
      process.on('SIGTERM', this.signalHandler)
      process.on('SIGHUP', this.signalHandler)
      process.on('SIGQUIT', this.signalHandler)
    }

    if (this.pendingRestoredCommand) {
      this.scheduleRestoredCommandFlush(isMockLLM() ? 400 : 1500)
    }

    this.startCheckpointTimer()

    // Warm up the configured LLM (e.g. load Ollama model into memory) asynchronously in the background
    if (!isMockLLM()) {
      this.brain.init().catch(() => {})
    }
  }

  private setupZshIntegration(cleanEnv: Record<string, string>) {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'hal-zsh-'))
    const origZdotdir = process.env.ZDOTDIR || ''
    const userHome = process.env.HOME || os.homedir()
    const targetDir = origZdotdir || userHome
    const defaultHistfile = path.join(userHome, '.zsh_history')
    const histfile = process.env.HISTFILE || defaultHistfile
    const createRc = (name: string) => `if [ -f "${path.join(targetDir, name)}" ]; then\n  source "${path.join(targetDir, name)}"\nfi\n`
    const zshrcContent = [
      origZdotdir ? `export ZDOTDIR="${origZdotdir}"` : 'unset ZDOTDIR',
      `if [ -z "$HISTFILE" ] || [ "$HISTFILE" = "${path.join(tmpDir, '.zsh_history')}" ]; then`,
      `  export HISTFILE="${histfile}"`,
      'fi',
      createRc('.zshrc'),
      'autoload -Uz add-zsh-hook 2>/dev/null',
      '__hal_precmd() {',
      '  printf "\\033]133;D;%d\\007" "$?"',
      '}',
      '__hal_preexec() {',
      '  printf "\\033]133;C;%s\\007" "${1//$\'\\n\'/ }"',
      '}',
      'add-zsh-hook precmd __hal_precmd 2>/dev/null || precmd_functions+=(__hal_precmd)',
      'add-zsh-hook preexec __hal_preexec 2>/dev/null || preexec_functions+=(__hal_preexec)',
      'alias hal=\'noglob hal\'',
      buildShellVimWrappers(),
      'if [ -z "$HISTFILE" ]; then',
      `  export HISTFILE="${histfile}"`,
      'fi',
      `if [ ! -f "$HISTFILE" ] && [ -f "${path.join(userHome, '.bash_history')}" ]; then`,
      `  cp "${path.join(userHome, '.bash_history')}" "$HISTFILE" 2>/dev/null || true`,
      'fi',
      'if [ -z "$SAVEHIST" ] || [ "$SAVEHIST" -eq 0 ] 2>/dev/null; then',
      '  export SAVEHIST=10000',
      'fi',
      'if [ -z "$HISTSIZE" ] || [ "$HISTSIZE" -lt 1000 ] 2>/dev/null; then',
      '  export HISTSIZE=10000',
      'fi',
      'setopt APPEND_HISTORY 2>/dev/null',
      'setopt INC_APPEND_HISTORY 2>/dev/null',
      '[ -f "$HISTFILE" ] && fc -R "$HISTFILE" 2>/dev/null || true\n'
    ].join('\n')

    const zshenvContent = [
      'export skip_global_compinit=1',
      createRc('.zshenv')
    ].join('\n')

    this.zshIntegrationDir = tmpDir

    writeFileSync(path.join(tmpDir, '.zshenv'), zshenvContent)
    writeFileSync(path.join(tmpDir, '.zprofile'), createRc('.zprofile'))
    writeFileSync(path.join(tmpDir, '.zlogin'), createRc('.zlogin'))
    writeFileSync(path.join(tmpDir, '.zshrc'), zshrcContent)

    cleanEnv.ZDOTDIR = tmpDir
    cleanEnv.skip_global_compinit = '1'
    cleanEnv.HISTFILE = histfile
    cleanEnv.SAVEHIST = cleanEnv.SAVEHIST || '10000'
    cleanEnv.HISTSIZE = cleanEnv.HISTSIZE || '10000'
    if (origZdotdir) {
      cleanEnv.HAL_ORIGINAL_ZDOTDIR = origZdotdir
    }
  }

  private setupBashIntegration(cleanEnv: Record<string, string>, shellArgs: string[]) {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'hal-bash-'))
    const userHome = process.env.HOME || os.homedir()
    const userBashrc = path.join(userHome, '.bashrc')
    const rcPath = path.join(tmpDir, '.bashrc')
    const bashrcContent = [
      `if [ -f "${userBashrc}" ]; then`,
      `  source "${userBashrc}"`,
      'fi',
      '__hal_in_prompt=1',
      '__hal_prompt_cmd() {',
      '  local __hal_ec=$?',
      '  __hal_in_prompt=1',
      '  printf "\\033]133;D;%d\\007" "$__hal_ec"',
      '  history -a 2>/dev/null || true',
      '  return "$__hal_ec"',
      '}',
      '__hal_preexec_bash() {',
      '  if [ "$__hal_in_prompt" = "1" ]; then',
      '    case "$BASH_COMMAND" in',
      '      __hal_prompt_cmd*|__hal_preexec_bash*|history\\ -a*) return ;;',
      '    esac',
      '    __hal_in_prompt=0',
      '    printf "\\033]133;C;%s\\007" "${BASH_COMMAND//$\'\\n\'/ }"',
      '  fi',
      '}',
      'if [ -n "$PROMPT_COMMAND" ]; then',
      '  PROMPT_COMMAND="__hal_prompt_cmd; $PROMPT_COMMAND"',
      'else',
      '  PROMPT_COMMAND="__hal_prompt_cmd"',
      'fi',
      'trap \'__hal_preexec_bash\' DEBUG',
      buildShellVimWrappers(),
      ''
    ].join('\n')

    this.bashIntegrationDir = tmpDir
    writeFileSync(rcPath, bashrcContent)
    shellArgs.push('--rcfile', rcPath)

    if (!cleanEnv.HISTFILE) {
      cleanEnv.HISTFILE = path.join(userHome, '.bash_history')
    }
    if (!cleanEnv.HISTSIZE) {
      cleanEnv.HISTSIZE = '10000'
    }
    if (!cleanEnv.HISTFILESIZE) {
      cleanEnv.HISTFILESIZE = '20000'
    }
  }

  private handleExitCode(exitCode: number) {
    if (this.isHiddenForApp) {
      this.restoreFromHiddenApp()
    }
    this.cachedForegroundRunning = false
    this.cachedForegroundRunningAt = Date.now()
    this.cachedForegroundProgram = undefined
    this.cachedForegroundProgramAt = this.cachedForegroundRunningAt
    const hadActiveCommand = Boolean(this.activeShellCommand || this.agyConversationId || this.claudeSessionId)
    this.activeShellCommand = undefined
    this.agyConversationId = undefined
    this.agyPreLaunchIds = undefined
    this.claudeSessionId = undefined
    this.claudePreLaunchIds = undefined
    if (this.agyFollowUpTimer) {
      clearTimeout(this.agyFollowUpTimer)
      this.agyFollowUpTimer = null
    }
    if (this.claudeFollowUpTimer) {
      clearTimeout(this.claudeFollowUpTimer)
      this.claudeFollowUpTimer = null
    }
    clearStoredAgyConversationId(this.tabStateDir)
    clearStoredClaudeSessionId(this.tabStateDir)
    this.lastExitCode = exitCode
    if (this.pendingRestoredCommand) {
      this.scheduleRestoredCommandFlush(isMockLLM() ? 50 : 200)
    }
    if (hadActiveCommand) {
      this.notifySessionDirty(false)
    }
    const isFailure = exitCode !== 0 && exitCode !== 130 && exitCode !== 143
    if (!this.isActive) {
      this.hasUnreadFailure = isFailure
      if (isFailure) {
        this.lastTabStatusChangeOutput = formatTabStatusChangeOutput(this.outputBuffer)
      }
      this.onStateChangeCallback?.()
    }
    const input = stripAnsi(this.pendingInput).trim()

    if (!input) {
      if (exitCode === 0 || exitCode === 130 || exitCode === 143) {
        this.lastFailedCommand = null
        this.pendingFixCommand = ''
        if (!this.isProcessing && !this.waitingForCommandConfirm && !this.waitingForSecurityConfirm && !this.activeInteractionPrompt && !this.spinner.isShowingResponse() && !this.isPromptMode) {
          this.spinner.idle(true)
        }
      }
      return
    }

    if (input.startsWith('hal ') || input === 'hal') {
      if (!this.isProcessing && !this.waitingForCommandConfirm && !this.waitingForSecurityConfirm && !this.activeInteractionPrompt && !this.spinner.isShowingResponse() && !this.isPromptMode) {
        this.spinner.idle(true)
      }
      return
    }

    const output = stripAnsi(this.outputBuffer)
      .split(/[\r\n]/)
      .filter(line => line.replace(/[\s]+/g, '').trim() !== '')
      .join('\n')

    const commandInfo: LastCommandInfo = {
      command: input,
      output,
      exitCode,
      cwd: this.getShellCwd(),
      timestamp: new Date()
    }
    this.lastCommand = commandInfo
    this.syncTabTitle()
    if (!this.isActive) {
      this.onStateChangeCallback?.()
    }

    const durationMs = this.lastCommandStartMs > 0 ? Math.max(0, Date.now() - this.lastCommandStartMs) : 0
    this.lastCommandStartMs = 0

    if (!isMockLLM() && process.env.HAL_DISABLE_CVE_CHECK !== '1') {
      try {
        notifySessionCommandCompleted(commandInfo.cwd, input, exitCode)
      } catch {
        // Non-fatal trigger write failure
      }
    }

    // Ignore success (0) and user cancellation via Ctrl+C (130) or SIGTERM (143)
    if (exitCode !== 0 && exitCode !== 130 && exitCode !== 143) {
      this.consecutiveFailureCount++
      this.lastFailedCommand = commandInfo
      if (this.diagnosticsConfig.enabled) {
        if (this.diagnosticsConfig.autoDiagnose && !this.isProcessing) {
          this.spinner.start('Diagnosing failure', true)
          setTimeout(() => {
            this.diagnoseLastFailure(true)
          }, isMockLLM() ? 10 : 60)
        } else {
          this.spinner.error(`Failed (${exitCode})`)
        }
      } else {
        this.maybeEmitWatchCommentary(input, exitCode, durationMs)
      }
    } else {
      this.consecutiveFailureCount = 0
      this.lastFailedCommand = null
      this.pendingFixCommand = ''
      if (!this.isProcessing && !this.waitingForCommandConfirm && !this.waitingForSecurityConfirm && !this.activeInteractionPrompt && !this.spinner.isShowingResponse() && !this.isPromptMode) {
        this.spinner.idle(true)
        if (exitCode === 0) {
          this.maybeEmitWatchCommentary(input, exitCode, durationMs)
        }
      }
    }
  }

  private maybeEmitWatchCommentary(command: string, exitCode: number, durationMs: number): void {
    const now = Date.now()
    const personality = getPersonalityConfig(loadConfig())
    const cooldownMs = getCommentaryCooldownMs(personality.commentary)

    const repetitionEvent = this.repetitionDetector.record(command, exitCode, now)

    if (!this.isActive || this.isProcessing || this.waitingForCommandConfirm || this.waitingForSecurityConfirm || this.activeInteractionPrompt || this.spinner.isShowingResponse() || this.isPromptMode) {
      return
    }
    if (personality.commentary === 'off' || (this.lastCommentaryAtMs > 0 && now - this.lastCommentaryAtMs < cooldownMs)) {
      return
    }

    const event = repetitionEvent || classifyWatchEvent(command, exitCode, durationMs, this.consecutiveFailureCount)
    if (!event) {
      return
    }

    const fallbackQuip = generateWatchCommentary(event, personality)
    if (!fallbackQuip) {
      return
    }

    this.lastCommentaryAtMs = now
    const isRepetition = event.type === 'repeated_command' || event.type === 'repeated_workflow'
    const color = exitCode !== 0 ? 'orange' : (isRepetition ? 'yellow' : 'green')
    const ttlMs = isRepetition ? 11000 : 8000

    if (!isMockLLM() && this.brain?.llm) {
      void this.getScreenText({ maxLines: 20 })
        .then((snapshot) => snapshot.text || this.lastCommand?.output || '')
        .catch(() => this.lastCommand?.output || '')
        .then((consoleOutput) => {
          const { system, user } = buildContextualCommentaryMessages(event, personality, {
            seedQuip: fallbackQuip,
            consoleOutput
          })
          return this.brain!.llm.invoke([
            new SystemMessage(system),
            new HumanMessage(user)
          ])
        })
        .then((response) => {
          const text = typeof response === 'string'
            ? response
            : (typeof response?.content === 'string' ? response.content : '')
          const contextual = sanitizeCommentaryLine(text)
          if (!this.isActive || this.isProcessing || this.isPromptMode || this.spinner.isShowingResponse()) {
            return
          }
          this.spinner.say(contextual || fallbackQuip, { color, ttlMs })
        })
        .catch(() => {
          if (!this.isActive || this.isProcessing || this.isPromptMode || this.spinner.isShowingResponse()) {
            return
          }
          this.spinner.say(fallbackQuip, { color, ttlMs })
        })
      return
    }

    this.spinner.say(fallbackQuip, {
      color,
      ttlMs
    })
  }

  getLastFailedCommand(): LastCommandInfo | null {
    return this.lastFailedCommand
  }

  getLastCommand(): LastCommandInfo | null {
    return this.lastCommand
  }

  getPendingFixCommand(): string {
    return this.pendingFixCommand
  }

  getConversationLogger(): ConversationLogger {
    return this.conversationLogger
  }

  getScreenText(options?: ScreenReadOptions): Promise<ScreenSnapshot> {
    return readTerminalScreen(this.terminal, options)
  }

  private isFixAcceptShortcut(chunk: string): boolean {
    return chunk === '\n' ||
      chunk === '\x1b[13;5u' ||
      chunk === '\x1b[27;5;13~'
  }

  private isEscapeKey(chunk: string): boolean {
    return chunk === '\x1b' ||
      chunk === '\x1b\x1b' ||
      chunk === '\x1b[27u' ||
      chunk === '\x1b[27;1u' ||
      chunk === '\x1b[27;1;27~' ||
      chunk === '\x1b[27;27~'
  }

  private isDiagnosticsShortcut(chunk: string): boolean {
    if (!this.diagnosticsConfig.enabled) return false
    if (
      matchesShortcutInput(chunk, this.diagnosticsShortcutBindings) ||
      Boolean(this.diagnosticsShortcutSequence && chunk === this.diagnosticsShortcutSequence)
    ) {
      return true
    }
    if (this.diagnosticsRawShortcut && this.diagnosticsRawShortcut !== 'none') {
      if (this.diagnosticsRawShortcut === 'alt+?' && (chunk === '\x1b?' || chunk === '\x1bd')) {
        return true
      }
    }
    return false
  }

  async diagnoseLastFailure(ambient = false): Promise<void> {
    const target = this.lastFailedCommand || this.lastCommand
    if (!target) {
      if (!ambient) {
        this.transport.write(chalk.yellow('\n[hal] No recent command failure found to diagnose.\n'))
        this.ptyProcess.write('\r')
      }
      return
    }

    const currentDiagnosisId = ambient ? ++this.ambientDiagnosisId : 0
    const analysis = analyzeCommandFailure(target.command, target.output, target.exitCode)
    if (analysis.suggestedCommand) {
      if (ambient && currentDiagnosisId !== this.ambientDiagnosisId) {
        return
      }
      this.pendingFixCommand = analysis.suggestedCommand
      const label = analysis.suggestedLabel || analysis.suggestedCommand
      this.spinner.fix(`Fix: ${label} • Tab to autocomplete`)

      if (!ambient) {
        if (analysis.category === 'bad_execution') {
          this.transport.write(chalk.cyan(`\n[hal] Detected execution failure: ${chalk.bold(analysis.description)} (not a syntax error)\n`))
        } else {
          this.transport.write(chalk.cyan(`\n[hal] Detected misspelled command: ${chalk.bold(target.command)} -> ${chalk.bold(analysis.suggestedCommand)}\n`))
        }
        this.waitingForCommandConfirm = true
        this.spinner.waiting(`Execute: ${analysis.suggestedCommand}? (Y/n)`)
        this.transport.write(chalk.yellow(`Execute: ${analysis.suggestedCommand}? (Y/n) `))
      }
      return
    }

    this.flushHistory()
    if (ambient) {
      this.isDiagnosing = true
    } else {
      this.isProcessing = true
    }
    this.pendingResponse = ''
    this.pendingCommand = ''
    this.spinner.start('Diagnosing failure', true)

    const exitText = target.exitCode !== undefined ? ` (exit ${target.exitCode})` : ''
    if (!ambient) {
      const typeText = analysis.category === 'bad_execution'
        ? ` [bad execution: ${analysis.description}]`
        : (analysis.category === 'bad_command' ? ` [bad command: ${analysis.description}]` : '')
      this.transport.write(chalk.cyan(`\n[hal] Diagnosing failure for: ${chalk.bold(target.command)}${exitText}${typeText}...\n`))
    }

    try {
      const stream = this.brain.diagnose(target, analysis)

      for await (const response of stream) {
        if (ambient && currentDiagnosisId !== this.ambientDiagnosisId) {
          return
        }
        switch (response.type) {
          case 'content':
          case 'output':
            this.pendingResponse += response.value
            break
          case 'command':
            this.pendingCommand = response.value
            break
          case 'error':
            if (!ambient) {
              this.pendingResponse += chalk.red(response.value)
            }
            break
          case 'stats':
            if (process.env.DEBUG && !ambient) {
              const timeSec = (response.timeMs / 1000).toFixed(1)
              this.pendingResponse += chalk.gray(`\n\n[ hal spent ${response.tokensIn} tokens in, ${response.tokensOut} tokens out and took ${timeSec}s to respond ]`)
            }
            break
        }
      }

      if (ambient && currentDiagnosisId !== this.ambientDiagnosisId) {
        return
      }

      const cleanSolution = stripAnsi(this.pendingResponse)
        .replace(/```[\s\S]*?```/g, '')
        .split(/[\r\n]/)
        .map(l => l.trim())
        .filter(Boolean)[0] || ''

      if (this.pendingCommand) {
        const securityCheck = this.securityConfig.enabled ? this.securityAgent.checkCommand(this.pendingCommand) : { isSafe: true }
        const commandToRun = (securityCheck.normalizedCommand && securityCheck.normalizedCommand !== this.pendingCommand)
          ? securityCheck.normalizedCommand
          : this.pendingCommand

        this.pendingFixCommand = commandToRun
        const label = cleanSolution ? cleanSolution : commandToRun
        this.spinner.fix(`Fix: ${label} • Tab to autocomplete`)

        if (!ambient) {
          if (!securityCheck.isSafe) {
            const alert = this.securityAgent.formatAlert(this.pendingCommand, securityCheck)
            this.transport.write(alert + '\n')
          }
          this.waitingForCommandConfirm = true
          this.spinner.waiting(`Execute: ${commandToRun}? (Y/n)`)
          this.transport.write(chalk.yellow(`Execute: ${commandToRun}? (Y/n) `))
        }
      } else if (cleanSolution) {
        this.spinner.fix(`Fix: ${cleanSolution}`)
        if (!ambient) {
          this.transport.write(cleanSolution + '\n')
          this.ptyProcess.write('\r')
        }
      } else {
        this.spinner.error(`Failed (${target.exitCode ?? 1})`)
        if (!ambient) {
          this.ptyProcess.write('\r')
        }
      }
    } catch (err: unknown) {
      this.spinner.error(`Failed (${target.exitCode ?? 1})`)
      if (!ambient) {
        const msg = err instanceof Error ? err.message : String(err)
        this.transport.write(chalk.red(`\n[hal] Diagnosis error: ${msg}\n`))
        this.ptyProcess.write('\r')
      }
    } finally {
      if (ambient) {
        this.isDiagnosing = false
      } else {
        this.isProcessing = false
      }
      if (ambient && !this.pendingFixCommand && currentDiagnosisId === this.ambientDiagnosisId) {
        setTimeout(() => {
          if (!this.isCommandRunning() && !this.pendingFixCommand && currentDiagnosisId === this.ambientDiagnosisId) {
            this.spinner.idle(true)
          }
        }, isMockLLM() ? 50 : 3000)
      }
    }
  }


  private flushHistory() {
    // eslint-disable-next-line no-control-regex
    const inputCleaned = this.pendingInput.replace(/[\x00-\x1F\x7F]/g, '').trim()
    if (!inputCleaned) return

    const output = stripAnsi(this.outputBuffer)
      .split(/[\r\n]/)
      .filter(line => line.replace(/[\s]+/g, '').trim() !== '')
      .join('\n')

    const entry = {
      timestamp: this.pendingStartTime.toISOString(),
      input: inputCleaned,
      output,
    }

    this.history.logCommandHistory(entry)
    this.pendingInput = ''
  }

  async ask(promptText: string): Promise<string | null> {
    const inChatOverlay = this.spinner.isChatMode()
    if (inChatOverlay) {
      this.spinner.addChatResponse(promptText.trim())
    } else {
      this.spinner.waiting(promptText.trim())
      this.transport.write(promptText)
    }

    return new Promise<string | null>((resolve) => {
      this.interactionBuffer = ''
      this.activeInteractionPrompt = (answer) => {
        this.activeInteractionPrompt = null
        if (!inChatOverlay) {
          this.spinner.idle(true)
        }
        resolve(answer)
      }
    })
  }

  private handleRecipeComplete(result: RecipeRunResult): void {
    const message = formatRecipeCompletionMessage(result)
    const color = result.success ? 'green' : 'red'
    this.conversationLogger.logResponse(message)
    this.spinner.say(message, { color, ttlMs: 10000 })

    if (this.isHiddenForApp) {
      return
    }

    if (this.spinner.isChatMode()) {
      this.spinner.addChatResponse(message)
    } else if (this.spinner.getChatHistory().length > 0) {
      this.spinner.appendChatHistoryResponse(message)
    }
  }

  async askSecret(promptText: string): Promise<string | null> {
    this.secretPromptBuffer = ''
    this.secretPromptTitle = promptText.trim() || 'Enter Passphrase'
    this.spinner.renderCenteredPassphraseModal(this.secretPromptTitle, 0)

    return new Promise<string | null>((resolve) => {
      this.activeSecretPrompt = (answer) => {
        this.activeSecretPrompt = null
        this.secretPromptBuffer = ''
        this.spinner.clearCenteredPassphraseModal()
        this.repaintConsoleViewport()
        resolve(answer)
      }
    })
  }

  async confirm(promptText: string, defaultYes = true): Promise<boolean> {
    const hint = defaultYes ? '(Y/n)' : '(y/N)'
    const answer = await this.ask(`${promptText} ${hint} `)
    if (answer === null) return false
    const trimmed = answer.trim().toLowerCase()
    if (!trimmed) return defaultYes
    return trimmed === 'y' || trimmed === 'yes'
  }

  write(text: string): void {
    if (this.isActive) {
      this.transport.write(text)
    }
  }

  writeLine(text: string): void {
    if (this.isActive) {
      this.transport.write(text + '\n')
    }
  }

  startProgress(message?: string): void {
    this.spinner.start(message)
  }

  stopProgress(): void {
    this.spinner.stop()
  }

  async handleInput(rawChunk: string) {
    let chunk = rawChunk

    if (chunk.includes('\x1b[I') || chunk.includes('\x1b[O')) {
      const lastIn = chunk.lastIndexOf('\x1b[I')
      const lastOut = chunk.lastIndexOf('\x1b[O')
      if (lastIn > lastOut) {
        this.isFocused = true
        if (this.transport.isTTY && this.transport.isInputTTY) {
          this.transport.write(OSC_11_QUERY)
        }
      } else if (lastOut > lastIn) {
        this.isFocused = false
      }
      // eslint-disable-next-line no-control-regex
      chunk = chunk.replace(/\x1b\[[IO]/g, '')
      if (!chunk) {
        return
      }
    }

    if (chunk.includes('\x1b]11;') || chunk.includes('\x1b[?997;')) {
      const { theme, bgHex, cleaned } = parseOsc11Theme(chunk)
      if (theme) {
        this.terminal.write('', () => {
          this.spinner.setTheme(theme, bgHex)
        })
      }
      chunk = cleaned
      if (!chunk) {
        return
      }
    }

    // eslint-disable-next-line no-control-regex
    const cprMatches = chunk.match(/\x1b\[\d+;\d+R/g)
    if (cprMatches) {
      if (this.pendingRestoredCommand) {
        this.scheduleRestoredCommandFlush(isMockLLM() ? 50 : 200)
      }
      if (this.pendingDsrCount > 0) {
        this.pendingDsrCount = Math.max(0, this.pendingDsrCount - cprMatches.length)
      } else if (this.pendingRestoredCommand) {
        // eslint-disable-next-line no-control-regex
        chunk = chunk.replace(/\x1b\[\d+;\d+R/g, '')
        if (!chunk) {
          return
        }
      }
    }

    // Normalize Kitty keyboard protocol and xterm modifyOtherKeys sequences
    // so Esc, Ctrl+*, Alt+*, etc. are delivered as standard terminal sequences
    chunk = normalizeKeyboardSequence(chunk)
    if (!chunk) {
      return
    }

    this.lastKeypressTime = Date.now()

    if (this.isHiddenForApp) {
      this.ptyProcess.write(chunk)
      return
    }

    if (isCopyShortcut(chunk)) {
      if (this.spinner.hasOverlaySelection()) {
        const text = this.spinner.getOverlaySelectionText()
        if (text) {
          this.copyTextToClipboard(text)
        }
        this.spinner.clearOverlaySelection(true)
      } else {
        const range = this.getActiveSelectionRange()
        if (range) {
          const text = extractSelectionText(this.terminal, range)
          if (text) {
            this.copyTextToClipboard(text)
          }
          this.clearSelection(true)
        }
      }
      return
    }

    if (!this.inAlternateScreen && isEnhancedKeySequence(chunk)) {
      return
    }

    if (this.isManagedScrollActive() && !this.isPtyMouseTrackingEnabled() && chunk.includes('\x1b[<')) {
      const { events, remaining } = extractSgrMouseEvents(chunk)
      if (events.length > 0) {
        const totalRows = this.transport.rows
        const isOverlayOpen = this.spinner.isChatMode() || this.spinner.isAlertMode() || this.spinner.isPrompting() || this.spinner.isShowingResponse()
        const barHeight = this.spinner.getBarHeight()
        let needsRepaint = false
        for (const ev of events) {
          if (this.handleManagedMouseEvent(ev, isOverlayOpen, barHeight, totalRows)) {
            needsRepaint = true
          }
        }
        if (needsRepaint) {
          this.repaintConsoleViewport()
        }
        chunk = remaining
        if (!chunk) {
          return
        }
      }
    }

    if (this.getActiveSelectionRange()) {
      const isOverlayOpen = this.spinner.isChatMode() || this.spinner.isAlertMode() || this.spinner.isPrompting() || this.spinner.isShowingResponse()
      this.clearSelection(true)
      if (this.isEscapeKey(chunk) && !isOverlayOpen) {
        return
      }
    }

    if (
      this.isManagedScrollActive() &&
      !this.inAlternateScreen &&
      !this.isPromptMode &&
      !this.activeInteractionPrompt &&
      !this.waitingForCommandConfirm &&
      !this.waitingForSecurityConfirm
    ) {
      const pageStep = Math.max(1, this.terminal.rows - 2)
      if (chunk === '\x1b[5;2~') {
        this.scrollViewportBy(pageStep)
        return
      }
      if (chunk === '\x1b[6;2~') {
        this.scrollViewportBy(-pageStep)
        return
      }
      if (this.scrollOffset > 0) {
        if (chunk === '\x1b[1;2A') {
          this.scrollViewportBy(1)
          return
        }
        if (chunk === '\x1b[1;2B') {
          this.scrollViewportBy(-1)
          return
        }
        if (this.isEscapeKey(chunk) && !this.spinner.isShowingResponse() && !this.spinner.isChatMode() && !this.spinner.isAlertMode()) {
          this.resetScrollViewport()
          return
        }
        const isShortcut = this.isChatShortcut(chunk)
        if (!isShortcut) {
          this.resetScrollViewport()
        }
      }
    }

    if (this.infoPopupOpen) {
      if (this.isEscapeKey(chunk) || chunk === '\r' || chunk === '\n' || chunk === 'q' || chunk === '\u0003') {
        this.closeInfoPopup()
      }
      return
    }

    if (this.activeSecretPrompt) {
      if (chunk === '\r' || chunk === '\n') {
        const value = this.secretPromptBuffer
        const callback = this.activeSecretPrompt
        callback(value)
        return
      }
      if (chunk === '\u0003' || this.isEscapeKey(chunk)) {
        const callback = this.activeSecretPrompt
        callback(null)
        return
      }
      if (chunk === '\x7f' || chunk === '\b') {
        if (this.secretPromptBuffer.length > 0) {
          this.secretPromptBuffer = this.secretPromptBuffer.slice(0, -1)
          this.spinner.renderCenteredPassphraseModal(this.secretPromptTitle, this.secretPromptBuffer.length)
        }
        return
      }
      if (!chunk.startsWith('\x1b')) {
        // eslint-disable-next-line no-control-regex
        const printable = chunk.replace(/[\r\n\x00-\x1f\x7f]/g, '')
        if (printable) {
          this.secretPromptBuffer += printable
          this.spinner.renderCenteredPassphraseModal(this.secretPromptTitle, this.secretPromptBuffer.length)
        }
      }
      return
    }

    if (this.activeInteractionPrompt) {
      const inChatOverlay = this.spinner.isChatMode()
      if (chunk === '\r' || chunk === '\n') {
        const answer = this.interactionBuffer
        const callback = this.activeInteractionPrompt
        if (!inChatOverlay) {
          this.transport.write('\n')
        }
        this.interactionBuffer = ''
        this.activeInteractionPrompt = null
        callback(answer)
        return
      }
      if (chunk === '\u0003' || this.isEscapeKey(chunk)) { // Ctrl+C or Escape
        const callback = this.activeInteractionPrompt
        if (!inChatOverlay) {
          this.transport.write('^C\n')
        }
        this.interactionBuffer = ''
        this.activeInteractionPrompt = null
        callback(null)
        return
      }
      if (chunk === '\x7f' || chunk === '\b') {
        if (this.interactionBuffer.length > 0) {
          this.interactionBuffer = this.interactionBuffer.slice(0, -1)
          if (inChatOverlay) {
            this.spinner.prompt(this.interactionBuffer, this.interactionBuffer.length)
          } else {
            this.transport.write('\b \b')
          }
        }
        return
      }
      if (!chunk.startsWith('\x1b')) {
        this.interactionBuffer += chunk
        if (inChatOverlay) {
          this.spinner.prompt(this.interactionBuffer, this.interactionBuffer.length)
        } else {
          this.transport.write(chunk)
        }
      }
      return
    }

    if (this.isProcessing) {
      if ((this.isPromptMode || this.spinner.isChatMode()) && (this.isEscapeKey(chunk) || this.isChatShortcut(chunk))) {
        this.minimizeProcessingDialog()
        return
      }
      if (this.isBackgroundProcessing && this.isChatShortcut(chunk)) {
        this.reopenProcessingDialog()
        return
      }
    }

    if (this.isPromptMode) {
      await this.handlePromptInput(chunk)
      return
    }

    if (this.waitingForSecurityConfirm) {
      if (chunk === '\x1b[A' || chunk === '\x1bOA') {
        this.spinner.scrollUp()
        return
      }
      if (chunk === '\x1b[B' || chunk === '\x1bOB') {
        this.spinner.scrollDown()
        return
      }
      if (chunk === '\x1b[5~') {
        this.spinner.scrollUp(5)
        return
      }
      if (chunk === '\x1b[6~') {
        this.spinner.scrollDown(5)
        return
      }
      if (chunk.includes('\x1b[<64') || chunk.includes('\x1b[<65')) {
        if (chunk.includes('\x1b[<64')) {
          this.spinner.scrollUp(3)
        } else {
          this.spinner.scrollDown(3)
        }
        return
      }

      const key = chunk.toLowerCase()
      this.clearOverlayBackgroundRepaintTimer()
      this.spinner.collapseAlert()

      if (key === 'y') {
        const cmd = this.pendingSecurityCommand
        const continuation = this.pendingSecurityContinuation
        const result = this.pendingSecurityResult
        this.waitingForSecurityConfirm = false
        this.pendingSecurityCommand = ''
        this.pendingSecurityResult = null
        this.pendingSecurityContinuation = undefined

        if (continuation) {
          await continuation()
        } else {
          const commandToRun = (result?.normalizedCommand && result.normalizedCommand !== cmd)
            ? result.normalizedCommand
            : cmd
          this.flushHistory()
          this.pendingInput = commandToRun
          this.pendingStartTime = this.commandStartTime
          if (commandToRun) {
            this.spinner.running(commandToRun, true)
          }
          this.inputBuffer = ''
          this.inputBufferDirty = false
          this.promptStartRow = null
          this.promptStartCol = null
          this.outputBuffer = ''
          this.commandStartTime = new Date()
          if (commandToRun !== cmd) {
            this.ptyProcess.write(`\x15${commandToRun}\r`)
          } else {
            this.ptyProcess.write('\r')
          }
        }
      } else {
        this.waitingForSecurityConfirm = false
        this.pendingSecurityCommand = ''
        this.pendingSecurityResult = null
        this.pendingSecurityContinuation = undefined
        this.inputBuffer = ''
        this.inputBufferDirty = false
        this.promptStartRow = null
        this.promptStartCol = null
        this.outputBuffer = ''
        this.ptyProcess.write('\x15\x03')
        this.spinner.error('Command execution aborted by user.')
      }
      return
    }

    if (
      !this.waitingForCommandConfirm &&
      !this.waitingForSecurityConfirm &&
      !this.activeInteractionPrompt &&
      !this.isPromptMode &&
      !this.isPersistentPromptMode &&
      !this.spinner.isShowingResponse() &&
      !this.isChatShortcut(chunk)
    ) {
      const isPasswordPrompt = this.isPasswordPromptActive()
      if (isPasswordPrompt || this.isForegroundProcessRunning()) {
        this.inputBuffer = ''
        this.inputBufferDirty = false
        this.promptStartRow = null
        this.promptStartCol = null
        if (isPasswordPrompt && (chunk.includes('\r') || chunk.includes('\n'))) {
          this.outputBuffer = ''
        }
        this.writeInputToPty(chunk)
        return
      }
    }

    if (!this.waitingForCommandConfirm && !this.waitingForSecurityConfirm && chunk.length > 1 && (chunk.includes('\r') || chunk.includes('\n')) && !chunk.startsWith('\x1b')) {
      if (this.securityConfig.enabled) {
        const pasteCheck = this.securityAgent.checkPaste(chunk)
        if (!pasteCheck.isSafe) {
          const alert = this.securityAgent.formatDialogAlert(chunk.trim(), pasteCheck)
          const isCorrected = Boolean(pasteCheck.normalizedCommand && pasteCheck.normalizedCommand !== chunk.trim())
          const promptText = isCorrected
            ? 'Do you want to proceed with executing the corrected pasted content? (y/N) '
            : 'Do you want to proceed with executing this pasted content? (y/N) '
          this.ptyOutputWhileOverlayOpen = false
          this.spinner.saveCursor()
          this.spinner.showAlert(alert, promptText, 'Warning', 'red')
          this.waitingForSecurityConfirm = true
          this.pendingSecurityCommand = chunk.trim()
          this.pendingSecurityResult = pasteCheck
          this.pendingSecurityContinuation = async () => {
            const textToProcess = (pasteCheck.normalizedCommand && pasteCheck.normalizedCommand !== chunk.trim())
              ? (chunk.endsWith('\r') || chunk.endsWith('\n') ? pasteCheck.normalizedCommand + (chunk.includes('\r') ? '\r' : '\n') : pasteCheck.normalizedCommand)
              : chunk
            await this.processPastedChunk(textToProcess)
          }
          return
        }
      }
      await this.processPastedChunk(chunk)
      return
    }

    if (this.responseReadyForDelivery && chunk !== '\n') {
      this.scheduleDelivery()
    }

    if (this.waitingForCommandConfirm) {
      const securityCheck = this.securityConfig.enabled ? this.securityAgent.checkCommand(this.pendingCommand) : { isSafe: true }
      const isHarmful = !securityCheck.isSafe
      const key = chunk.toLowerCase()
      if (key === 'a') {
        this.transport.write('always\n')
        addAllowedCommand(this.pendingCommand)
        this.transport.write(chalk.green(`Added "${this.pendingCommand}" to the allowed commands list.\n`))
        const commandToRun = (securityCheck.normalizedCommand && securityCheck.normalizedCommand !== this.pendingCommand)
          ? securityCheck.normalizedCommand
          : this.pendingCommand
        this.pendingInput = commandToRun
        this.pendingStartTime = new Date()
        this.outputBuffer = ''
        this.executeCommand(commandToRun)
      } else if (key === 'b') {
        this.transport.write('block\n')
        addBlockedCommand(this.pendingCommand)
        this.transport.write(chalk.red(`Added "${this.pendingCommand}" to the blocked commands list.\n`))
        this.ptyProcess.write('\r')
      } else {
        const confirmed = isHarmful ? (key === 'y') : (key === 'y' || key === '\r' || key === '\n')

        if (confirmed) {
          this.transport.write('y\n')
          const commandToRun = (securityCheck.normalizedCommand && securityCheck.normalizedCommand !== this.pendingCommand)
            ? securityCheck.normalizedCommand
            : this.pendingCommand
          this.pendingInput = commandToRun
          this.pendingStartTime = new Date()
          this.outputBuffer = ''
          this.executeCommand(commandToRun)
        } else {
          this.transport.write(key === '\x03' ? '^C\n' : 'n\n')
          this.ptyProcess.write('\r') // send Enter to get a new prompt
        }
      }
      this.waitingForCommandConfirm = false
      this.pendingCommand = ''
      this.spinner.idle(true)

      if (this.savedInput) {
        this.inputBuffer = this.savedInput
        this.ptyProcess.write(this.savedInput)
        this.savedInput = ''
      }
      setTimeout(() => this.processNextQuery(), 10)
      return
    }

    if (this.responseReadyForDelivery && chunk === '\n') {
      this.responseReadyForDelivery = false
      this.deliverResponse()
      return
    }

    if (this.spinner.isShowingResponse()) {
      if (this.pendingFixCommand && (chunk === '\t' || this.isFixAcceptShortcut(chunk))) {
        // Handled by fix shortcuts below
      } else if (this.isEscapeKey(chunk) || this.isChatShortcut(chunk)) {
        this.pendingFixCommand = ''
        this.cancelPromptMode()
        return
      } else if (chunk === '\x1b[A' || chunk === '\x1bOA') {
        this.spinner.scrollUp()
        return
      } else if (chunk === '\x1b[B' || chunk === '\x1bOB') {
        this.spinner.scrollDown()
        return
      } else if (chunk === '\x1b[5~') {
        this.spinner.scrollUp(5)
        return
      } else if (chunk === '\x1b[6~') {
        this.spinner.scrollDown(5)
        return
      } else if (chunk.includes('\x1b[<64') || chunk.includes('\x1b[<65')) {
        if (chunk.includes('\x1b[<64')) {
          this.spinner.scrollUp(3)
        } else {
          this.spinner.scrollDown(3)
        }
        return
      } else if (this.isPersistentPromptMode) {
        this.pendingFixCommand = ''
        this.spinner.collapseResponse()
        this.startPromptMode(true)
        if (chunk !== '\r' && chunk !== '\n') {
          await this.handlePromptInput(chunk)
        }
        return
      } else {
        this.pendingFixCommand = ''
        this.cancelPromptMode()
      }
    }

    // Tab accepts the fix and pushes it to the shell prompt so the user can inspect/edit or hit Enter
    if (this.pendingFixCommand && chunk === '\t' && !this.inputBuffer.trim()) {
      const commandToRun = this.pendingFixCommand
      this.pendingFixCommand = ''
      this.lastFailedCommand = null
      this.spinner.collapseResponse()
      this.inputBuffer = commandToRun
      this.ptyProcess.write(`\x15${commandToRun}`)
      return
    }

    if (this.isChatShortcut(chunk)) {
      this.startPromptMode(true)
      return
    }

    if (this.isPersistentPromptMode && !this.isPromptMode && !this.isProcessing && !this.waitingForCommandConfirm && !this.waitingForSecurityConfirm) {
      if (this.isEscapeKey(chunk)) {
        this.cancelPromptMode()
        return
      }
      this.startPromptMode(true)
      await this.handlePromptInput(chunk)
      return
    }

    if (this.inAlternateScreen) {
      this.writeInputToPty(chunk)
      return
    }

    if (this.isDiagnosticsShortcut(chunk)) {
      if (this.isProcessing) return
      if (this.inputBuffer.trim()) {
        // eslint-disable-next-line no-control-regex
        this.savedInput = this.inputBuffer.replace(/[\x00-\x1F\x7F]/g, '')
        this.ptyProcess.write('\x05\x15')
        this.inputBuffer = ''
      }
      await this.diagnoseLastFailure(false)
      return
    }

    if (chunk === '\r') {
      this.pendingFixCommand = ''
      this.ambientDiagnosisId++
      let input = stripAnsi(this.inputBuffer).trim()
      if ((this.inputBufferDirty || !input) && !this.isCommandRunning()) {
        const terminalLineCmd = await this.getCommandFromTerminalLine()
        if (terminalLineCmd) {
          input = terminalLineCmd
        }
      }

      if (this.securityConfig.enabled && input) {
        const securityCheck = this.securityAgent.checkCommand(input)
        if (!securityCheck.isSafe) {
          const alert = this.securityAgent.formatDialogAlert(input, securityCheck)
          const isCorrected = Boolean(securityCheck.normalizedCommand && securityCheck.normalizedCommand !== input)
          const promptText = isCorrected
            ? 'Do you want to proceed with executing the corrected command? (y/N) '
            : 'Do you want to proceed with executing this command? (y/N) '
          this.ptyOutputWhileOverlayOpen = false
          this.spinner.saveCursor()
          this.spinner.showAlert(alert, promptText, 'Warning', 'red')
          this.waitingForSecurityConfirm = true
          this.pendingSecurityCommand = input
          this.pendingSecurityResult = securityCheck
          return
        }
      }

      this.flushHistory()
      this.pendingInput = input || this.inputBuffer
      this.pendingStartTime = this.commandStartTime

      // Show the command running in the status bar, or hide Hal if it is a configured hidden app
      if (input && matchesHiddenApp(input, this.hiddenApps)) {
        this.hideForForegroundApp()
      } else if (input) {
        this.spinner.running(input, true)
      } else if (!this.isCommandRunning() && !this.isProcessing && !this.waitingForCommandConfirm && !this.waitingForSecurityConfirm && !this.activeInteractionPrompt) {
        this.spinner.idle(true)
      }

      this.inputBuffer = ''
      this.inputBufferDirty = false
      this.promptStartRow = null
      this.promptStartCol = null
      this.outputBuffer = ''
      this.commandStartTime = new Date()
      this.cachedForegroundRunningAt = 0
    } else {
      const commandRunning = this.isCommandRunning()
      if (!commandRunning && !this.isProcessing && !this.waitingForCommandConfirm && !this.waitingForSecurityConfirm && !this.activeInteractionPrompt) {
        if (this.pendingFixCommand) {
          this.pendingFixCommand = ''
        }
        if (!this.spinner.isIdleWatching()) {
          this.spinner.idle(true)
        }
      } else if (!this.isProcessing && !this.waitingForCommandConfirm && !this.waitingForSecurityConfirm && !this.activeInteractionPrompt) {
        if (!this.spinner.isIdleWatching()) {
          this.spinner.idle()
        }
      }
      if (this.promptStartCol === null && !this.inputBuffer && !commandRunning) {
        const buffer = this.terminal.buffer.active
        this.promptStartRow = buffer.baseY + buffer.cursorY
        this.promptStartCol = buffer.cursorX
      }
      if (chunk === '\x03' || chunk === '\x15') {
        this.inputBuffer = ''
        this.inputBufferDirty = false
        this.promptStartRow = null
        this.promptStartCol = null
      } else if (chunk === '\x7f' || chunk === '\b') {
        this.inputBuffer = this.inputBuffer.slice(0, -1)
      } else if (chunk === '\x1b[A' || chunk === '\x1b[B' || chunk === '\x1b[C' || chunk === '\x1b[D' || chunk === '\x1bOA' || chunk === '\x1bOB' || chunk === '\t' || chunk === '\x12') {
        this.inputBufferDirty = true
      } else if (!chunk.startsWith('\x1b')) {
        this.inputBuffer += chunk
      }
    }

    this.writeInputToPty(chunk)
    if (chunk === '\r') {
      if (this.tabTitleTimer) {
        clearTimeout(this.tabTitleTimer)
      }
      this.tabTitleTimer = setTimeout(() => {
        this.tabTitleTimer = null
        this.syncTabTitle()
      }, 60)
    }
  }

  private writeInputToPty(chunk: string) {
    const ptyChunk = (this.viewportBounds || (this.statusBarPosition === 'top' && !this.isHiddenForApp))
      ? shiftInputRowsForTopBar(
        chunk,
        this.transport.rows,
        this.getViewportRowOffset(),
        this.getViewportColOffset(),
        this.viewportBounds?.cols
      )
      : chunk
    this.ptyProcess.write(ptyChunk)
  }

  private async getCommandFromTerminalLine(): Promise<string> {
    await new Promise<void>((resolve) => {
      this.terminal.write('', resolve)
    })

    const buffer = this.terminal.buffer.active
    const cursorLineIdx = buffer.baseY + buffer.cursorY
    let startIdx = this.promptStartRow !== null && this.promptStartRow <= cursorLineIdx
      ? this.promptStartRow
      : cursorLineIdx

    while (startIdx > 0 && buffer.getLine(startIdx)?.isWrapped) {
      startIdx--
    }

    let fullLine = ''
    let endIdx = startIdx
    while (endIdx < buffer.length) {
      const line = buffer.getLine(endIdx)
      if (!line) break
      const nextLine = endIdx + 1 < buffer.length ? buffer.getLine(endIdx + 1) : undefined
      const continues = Boolean(nextLine && nextLine.isWrapped)
      fullLine += line.translateToString(!continues)
      if (!continues) break
      endIdx++
    }

    if (this.promptStartCol !== null && startIdx === this.promptStartRow) {
      return fullLine.slice(this.promptStartCol).trim()
    }

    const promptMatch = fullLine.match(/^[^$#%❯➜]*[$#%❯➜]\s+(.*)$/)
    return promptMatch ? promptMatch[1].trim() : fullLine.trim()
  }

  private async processPastedChunk(chunk: string) {
    const splitChar = chunk.includes('\r') ? '\r' : '\n'
    const crIndex = chunk.indexOf(splitChar)
    const before = chunk.slice(0, crIndex)
    const after = chunk.slice(crIndex + 1)

    if (before) {
      await this.handleInput(before)
    }

    await this.handleInput('\r')
    if (after) {
      await this.handleInput(after)
    }
  }

  private processNextQuery() {
    if (this.isProcessing || this.queryQueue.length === 0) return
    const query = this.queryQueue.shift()!
    if (this.handleSlashCommand(query)) {
      setTimeout(() => this.processNextQuery(), 10)
      return
    }
    this.isProcessing = true
    this.isBackgroundProcessing = false
    this.activeQuery = query
    this.pendingResponse = ''
    this.pendingCommand = ''
    if (this.spinner.isChatMode()) {
      this.spinner.addChatPrompt(query)
    } else {
      this.spinner.start(query, true)
    }
    this.conversationLogger.logPrompt(query)
    this.processQuery(query)
  }

  private startPromptMode(persistent = true) {
    if (this.isPromptMode || this.isProcessing) return
    this.prePromptStatusSnapshot = this.spinner.getStatusSnapshot()
    this.isPersistentPromptMode = persistent
    this.isPromptMode = true
    this.promptBuffer = ''
    this.promptCursor = 0
    this.promptHistoryIndex = -1
    this.promptSavedDraft = ''
    this.inBracketedPaste = false
    this.bracketedPasteBuffer = ''
    this.ptyOutputWhileOverlayOpen = false
    this.spinner.saveCursor()
    if (this.transport.isTTY) {
      this.transport.write('\x1b[?2004h')
    }
    if (this.spinner.getChatHistory().length === 0) {
      const entries = this.conversationLogger.getAllEntries(50)
      if (entries.length > 0) {
        this.spinner.loadChatHistory(entries)
      }
    }
    this.spinner.openChatView(this.promptBuffer, this.promptCursor)
  }

  private openPreviousChatHistory(): boolean {
    if (this.spinner.isChatMode()) return true
    if (this.spinner.getChatHistory().length === 0) {
      const entries = this.conversationLogger.getAllEntries(50)
      if (entries.length > 0) {
        this.spinner.loadChatHistory(entries)
      }
    }
    if (this.spinner.getChatHistory().length > 0) {
      this.spinner.openChatView(this.promptBuffer, this.promptCursor)
      return true
    }
    return false
  }

  private handleSlashCommand(query: string): boolean {
    const cmd = query.trim().toLowerCase()
    if (cmd === '/clear') {
      this.conversationLogger.rotate()
      this.spinner.clearChatHistory()
      return true
    }
    if (cmd === '/reload') {
      this.reloadSelf()
      return true
    }
    if (cmd === '/exit') {
      this.exitAll()
      return true
    }
    if (cmd === '/position' || cmd.startsWith('/position ')) {
      const arg = query.trim().slice('/position'.length).trim().toLowerCase()
      this.spinner.addChatPrompt(query.trim())
      if (!arg) {
        const next = this.changeStatusBarPosition()
        this.spinner.addChatResponse(`Moved status bar and tabs to ${next}.`)
        return true
      }
      if (arg === 'top' || arg === 'bottom') {
        this.changeStatusBarPosition(arg)
        this.spinner.addChatResponse(`Moved status bar and tabs to ${arg}.`)
        return true
      }
      this.spinner.addChatResponse('Usage: /position [top|bottom]')
      return true
    }
    if (cmd === '/tab' || cmd.startsWith('/tab ')) {
      const action = parseTabCommand(query)
      if (!action) {
        this.spinner.addChatPrompt(query.trim())
        this.spinner.addChatResponse('Usage: /tab <new|close|next|previous|1-9|move <1-9|left|right> [steps]|split [n1 n2]|vsplit [n1 n2]|split switch|unsplit>')
        return true
      }
      if (!this.onTabActionCallback) {
        this.spinner.addChatPrompt(query.trim())
        this.spinner.addChatResponse('Tab management is not enabled in this session.')
        return true
      }
      this.spinner.prompt(this.promptBuffer, this.promptCursor)
      void this.onTabActionCallback(action)
      return true
    }
    if (cmd === '/shortcuts') {
      this.spinner.addChatPrompt('/shortcuts')
      this.spinner.addChatResponse(formatShortcutsMenu({
        shortcut: this.rawShortcut,
        diagnosticsShortcut: this.diagnosticsRawShortcut,
        shortcutModifiers: this.shortcutModifiers,
        tabsConfig: this.tabsConfig,
        configPath: getConfigPath()
      }))
      return true
    }
    if (cmd === '/info' || cmd === '/version' || isBuildInfoQuery(query)) {
      this.showInfoPopup()
      return true
    }
    if (cmd === '/update') {
      void this.handleUpdateCommand()
      return true
    }
    if (isUpdateCheckQuery(query)) {
      void this.handleUpdateCommand({ checkOnly: true, promptLabel: query.trim() })
      return true
    }
    if (cmd.startsWith('/update ')) {
      const updateArg = query.trim().slice('/update'.length).trim()
      const versionMatch = updateArg.match(/^(?:--version\s+)?(\S+)$/)
      if (versionMatch) {
        void this.handleUpdateCommand({ version: versionMatch[1], promptLabel: query.trim() })
        return true
      }
    }
    if (cmd === '/personality' || cmd.startsWith('/personality ') || cmd === '/mood' || cmd.startsWith('/mood ')) {
      this.handlePersonalityCommand(query.trim())
      return true
    }
    if (cmd === '/config' || cmd.startsWith('/config ')) {
      this.handleConfigCommand(query.trim())
      return true
    }
    if (cmd === '/sign') {
      this.spinner.addChatPrompt('/sign')
      const cfg = loadConfig()
      const signingCfg = getSigningSecurityConfig(cfg)
      if (!signingCfg.enabled) {
        this.spinner.addChatResponse('Security signing is disabled. Run "hal security sign init" to enable it.')
        return true
      }
      const verification = verifySecurityState({ config: cfg })
      if (!verification.tampered) {
        this.spinner.addChatResponse(verification.summary)
        return true
      }
      void this.promptStartupResign(cfg)
      return true
    }
    if (cmd === '/help') {
      this.spinner.addChatPrompt('/help')
      this.spinner.addChatResponse(this.getHelpText())
      return true
    }
    if (handleExtendedSlashCommand(query, this.createSlashCommandContext())) {
      return true
    }
    return false
  }

  private createSlashCommandContext(): SlashCommandContext {
    return {
      configPath: this.configPath,
      sessionId: this.sessionId,
      getCwd: () => this.getShellCwd(),
      history: this.history,
      addChatPrompt: (prompt) => this.spinner.addChatPrompt(prompt),
      addChatResponse: (response) => this.spinner.addChatResponse(response),
      say: (message, opts) => this.spinner.say(message, opts),
      onRecipeComplete: (result) => this.handleRecipeComplete(result),
      onSignPrompt: () => this.promptStartupResign(loadConfig(this.configPath))
    }
  }

  private getHelpText(): string {
    return [
      'Slash commands:',
      '/clear - Clear the chat window',
      '/reload - Restart Hal in place, restoring this session',
      '/tab new|close|next|previous|1-9|move <1-9|left|right> - Manage session tabs',
      '/position [top|bottom] - Move status bar and tabs to top or bottom',
      '/shortcuts - Show configured keyboard shortcuts',
      '/config [show|sync|get <key>|set <key> <value>|unset <key>] - View, sync, or change configuration values',
      '/allow [command|list|remove <cmd>] - Manage auto-run allowed commands',
      '/block [command|list|remove <cmd>] - Manage blocked commands',
      '/history [clear [--all|--older-than <days>|--before <date>]] - View or clear command history',
      '/messages [-n <count>] [-k <kind>] [clear] - View or clear logged Hal status-bar messages',
      '/notify [-c <color>] [-d <sec>] <message> | clear - Display or clear a status-bar banner',
      '/remotes - List configured remote SSH host profiles',
      '/recipes [list|add|remove|auto-run|run|logs] - Manage and run saved command recipes',
      '/sessions [list|remote|info|push|pull|rename|delete|purge|store] - Manage local and remote sessions',
      '/security [status|sign|cve|watch] - Inspect security services, CVEs, watch events, and policy signing',
      '/sign - Verify security signatures and re-sign pending policy changes',
      '/personality [preset|trait <0-100>|commentary <off|subtle|active>|prompt <text>] - View or tune Hal\'s personality',
      '/info - Show Hal version and build details',
      '/update [check|<tag>] - Check for updates or install a Hal release',
      '/exit - Exit Hal and save this session for \'hal -r\'',
      '/help - Show available slash commands'
    ].join('\n')
  }

  private handleConfigCommand(rawCommand: string): void {
    this.spinner.addChatPrompt(rawCommand)
    const argsStr = rawCommand.replace(/^\/config\b/i, '').trim()
    if (!argsStr || argsStr.toLowerCase() === 'show') {
      const effective = getEffectiveConfig()
      this.spinner.addChatResponse(`${chalk.gray(`# Effective configuration (${getConfigPath()})`)}\n${YAML.stringify(effective).trimEnd()}`)
      return
    }
    if (argsStr.toLowerCase() === 'sync') {
      handleConfigSyncSlash(this.createSlashCommandContext())
      return
    }

    const parts = argsStr.split(/\s+/)
    const action = parts[0].toLowerCase()

    try {
      if (action === 'get' && parts.length >= 2) {
        const key = parts[1]
        const value = getConfigValue(key)
        this.spinner.addChatResponse(value === undefined ? `${key}: (unset)` : `${key} = ${JSON.stringify(value)}`)
        return
      }
      if (action === 'unset' && parts.length >= 2) {
        const result = setConfigValue(parts[1], null)
        this.spinner.addChatResponse(`${result.message}\nNote: Restart or /reload if changing startup-only settings.`)
        return
      }
      if (action === 'set' && parts.length >= 3) {
        const key = parts[1]
        const rawValue = argsStr.slice(argsStr.indexOf(key) + key.length).trim()
        const result = setConfigValue(key, rawValue)
        this.spinner.addChatResponse(`${result.message}\nNote: Restart or /reload if changing startup-only settings.`)
        return
      }
      if (parts.length >= 2 && action !== 'get' && action !== 'set' && action !== 'unset') {
        const key = parts[0]
        const rawValue = argsStr.slice(key.length).trim()
        const result = setConfigValue(key, rawValue)
        this.spinner.addChatResponse(`${result.message}\nNote: Restart or /reload if changing startup-only settings.`)
        return
      }
    } catch (err) {
      this.spinner.addChatResponse(err instanceof Error ? err.message : String(err))
      return
    }

    this.spinner.addChatResponse('Usage: /config [show | sync | get <key> | set <key> <value> | unset <key>]')
  }

  private handlePersonalityCommand(rawCommand: string): void {
    this.spinner.addChatPrompt(rawCommand)
    const argsStr = rawCommand.replace(/^\/(?:personality|mood)\b/i, '').trim()
    if (!argsStr) {
      const p = getPersonalityConfig(loadConfig())
      const lines = [
        `Personality: ${p.preset || 'default'}`,
        `Commentary:  ${p.commentary}`,
        `Traits:      humor ${p.humor}%, sarcasm ${p.sarcasm}%, honesty ${p.honesty}%, verbosity ${p.verbosity}%, warmth ${p.warmth}%`
      ]
      if (p.customPrompt) {
        lines.push(`Custom:      ${p.customPrompt}`)
      }
      lines.push('Usage: /personality <preset> | <trait> <0-100> | commentary <off|subtle|active> | prompt <text|clear>')
      this.spinner.addChatResponse(lines.join('\n'))
      return
    }

    const parts = argsStr.split(/\s+/)
    const first = parts[0].toLowerCase()
    const updates: Partial<PersonalityConfig> = {}

    if (isPersonalityPreset(first) && parts.length === 1) {
      updates.preset = first
    } else if (first === 'commentary' && parts[1] && isCommentaryLevel(parts[1].toLowerCase())) {
      updates.commentary = parts[1].toLowerCase() as PersonalityConfig['commentary']
    } else if (first === 'prompt') {
      const rest = argsStr.slice(parts[0].length).trim()
      updates.customPrompt = rest.toLowerCase() === 'clear' ? '' : rest
    } else if (['humor', 'sarcasm', 'honesty', 'verbosity', 'warmth'].includes(first) && parts[1] !== undefined) {
      const val = parseInt(parts[1], 10)
      if (Number.isNaN(val)) {
        this.spinner.addChatResponse(`Invalid number for ${first}: "${parts[1]}". Expected 0-100.`)
        return
      }
      updates[first as 'humor' | 'sarcasm' | 'honesty' | 'verbosity' | 'warmth'] = val
    } else {
      this.spinner.addChatResponse(
        'Usage: /personality <default|tars|hal9000|unix_purist|mentor|noir|coach> | <humor|sarcasm|honesty|verbosity|warmth> <0-100> | commentary <off|subtle|active> | prompt <text|clear>'
      )
      return
    }

    const result = updatePersonalityConfig(updates)
    this.spinner.addChatResponse(result.message)
  }

  private async handleUpdateCommand(options?: { checkOnly?: boolean, version?: string, promptLabel?: string }): Promise<void> {
    const checkOnly = options?.checkOnly === true
    this.spinner.addChatPrompt(options?.promptLabel || (checkOnly ? '/update check' : '/update'))
    try {
      if (options?.version) {
        const tag = options.version.startsWith('v') ? options.version : `v${options.version}`
        this.spinner.addChatResponse(`Updating Hal to ${tag}...`)
        const exitCode = runHalUpdate({ version: tag })
        if (exitCode !== 0) {
          this.spinner.addChatResponse(`Update failed (exit code ${exitCode}). Try running 'hal update --version ${tag}' from your shell.`)
          return
        }
        this.spinner.addChatResponse(`Updated to Hal ${tag}. Reloading...`)
        this.reloadSelf()
        return
      }
      const result = await checkForHalUpdate({ force: true })
      if (!result) {
        this.spinner.addChatResponse('Could not check GitHub releases for updates.')
        return
      }
      this.availableUpdate = result
      if (!result.updateAvailable) {
        if (isDevVersion(result.currentVersion)) {
          this.spinner.addChatResponse(
            `Running dev build (v${result.currentVersion}); latest GitHub release is v${result.latestVersion}.`
          )
        } else {
          this.spinner.addChatResponse(`Hal v${result.currentVersion} is already up to date.`)
        }
        return
      }
      if (checkOnly) {
        this.spinner.addChatResponse(
          `Update available: Hal v${result.latestVersion} (current: v${result.currentVersion}).\nRelease: ${result.releaseUrl}\nRun /update to install.`
        )
        return
      }
      this.spinner.addChatResponse(`Updating Hal from v${result.currentVersion} to v${result.latestVersion}...`)
      const exitCode = runHalUpdate({ version: `v${result.latestVersion}` })
      if (exitCode !== 0) {
        this.spinner.addChatResponse(`Update failed (exit code ${exitCode}). Try running 'hal update' from your shell.`)
        return
      }
      this.spinner.addChatResponse(`Updated to Hal v${result.latestVersion}. Reloading...`)
      this.reloadSelf()
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.spinner.addChatResponse(`Update check failed: ${message}`)
    }
  }

  private checkSigningStatusOnStartup(): void {
    const cfg = loadConfig()
    const signingCfg = getSigningSecurityConfig(cfg)
    if (!signingCfg.enabled) {
      if (!isMockLLM()) {
        this.spinner.say('Tip: Run "hal security sign init" to enable passphrase-protected policy signing.', {
          color: 'yellow',
          ttlMs: 8000
        })
      }
      return
    }
    const verification = verifySecurityState({ config: cfg })
    if (verification.tampered) {
      appendHalMessage({
        kind: 'alert',
        status: 'Security Tamper',
        color: 'red',
        message: verification.summary
      })
      if (verification.mode === 'enforce') {
        this.permissions = { auto_run: [], autoRun: [] }
        this.securityConfig = { ...this.securityConfig, enabled: true }
      }
      if (!isMockLLM() && this.transport.isTTY) {
        void this.promptStartupResign(cfg)
      } else {
        this.spinner.say(verification.summary, { color: 'red', ttlMs: 12000 })
      }
    }
  }

  private async promptStartupResign(cfg: ReturnType<typeof loadConfig>): Promise<void> {
    const changes = describeSecurityPolicyChanges({ config: cfg })
    const preview = changes.slice(0, 8).map(c => `  • ${c}`).join('\n')
    const more = changes.length > 8 ? `\n  ... (+${changes.length - 8} more)` : ''
    const promptMsg = `Security signature mismatch detected:\n${preview}${more}\nDo you want to re-sign these changes now?`
    const confirmed = await this.confirm(promptMsg, false)
    if (!confirmed) {
      this.spinner.say('Security policy remains unverified (fail-closed). Run "hal security sign" to re-sign.', {
        color: 'red',
        ttlMs: 12000
      })
      return
    }
    try {
      const res = await promptAndSignSecurityState(this)
      if (res.signed) {
        const refreshed = loadConfig()
        this.permissions = refreshed.permissions
        this.securityConfig = getSecurityConfig(refreshed)
        this.spinner.say('Security policy re-signed and verified.', { color: 'green', ttlMs: 5000 })
      } else {
        this.spinner.say(res.reason || 'Re-signing cancelled.', { color: 'red', ttlMs: 8000 })
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      this.spinner.say(`Re-signing failed: ${msg}`, { color: 'red', ttlMs: 10000 })
    }
  }

  private scheduleUpdateCheck(): void {
    if (isMockLLM() || process.env.HAL_DISABLE_UPDATE_CHECK === '1') return
    void checkForHalUpdate().then((result) => {
      if (result?.updateAvailable) {
        this.availableUpdate = result
      }
    }).catch(() => {})
  }

  private formatMissingToolNotice(rawNotice: string | null): string | null {
    if (!rawNotice) return null
    const trimmed = rawNotice.trim()
    if (!trimmed) return null
    if (/osv-scanner not found/i.test(trimmed)) {
      return 'Missing osv-scanner (brew install osv-scanner)'
    }
    return trimmed
  }

  private scheduleCveCheck(): void {
    if (isMockLLM() || process.env.HAL_DISABLE_CVE_CHECK === '1') return
    try {
      const initNotice = initializeSessionCveMonitoring({
        workspacePath: this.getShellCwd()
      })
      this.cveStartupNotice = this.formatMissingToolNotice(initNotice)
      this.cveNotice = initNotice ?? this.cveStartupNotice
      this.refreshCveStatusBar()
      if (!this.cveStatusActive && this.cveStartupNotice) {
        this.spinner.say(this.cveStartupNotice, { color: 'orange', ttlMs: 15000 })
      }
      this.cveStateWatcher = watchCveStateChanges(() => this.refreshCveStatusBar())
    } catch {
      // Non-fatal background check on startup
    }
  }

  private scheduleSecurityWatch(): void {
    if (isMockLLM() || process.env.HAL_DISABLE_SECURITY_WATCH === '1') return
    try {
      const res = ensureWatchServiceRunning({
        config: this.config,
        configPath: this.configPath,
        socketPath: this.socketPath || undefined
      })
      if (!res.started && !res.alreadyRunning && res.message && !res.message.includes('disabled')) {
        this.spinner.say(res.message, { color: 'orange', ttlMs: 10000 })
      }
    } catch {
      // Non-fatal background security watch startup
    }
  }

  private refreshCveStatusBar(): void {
    try {
      const barSummary = getWorkspaceCveStatusBarSummary({ workspacePath: this.getShellCwd() })
      this.cveNotice = barSummary ?? this.cveStartupNotice
      this.cveStatusActive = Boolean(barSummary)
      this.spinner.setCveAlert(barSummary)
    } catch {
      // Non-fatal status bar refresh failure
    }
  }

  private exitAll() {
    if (this.managed && this.onQuitCallback) {
      this.onQuitCallback()
      return
    }
    this.terminate()
    if (this.persistentSessionId) {
      console.log(chalk.green(formatSessionRestoreHint(this.persistentSessionId)))
    }
    setTimeout(() => process.exit(0), isMockLLM() ? 0 : 10)
  }

  private reloadSelf() {
    const cwd = this.getShellCwd()
    if (this.managed && this.onReloadCallback) {
      this.onReloadCallback(cwd)
      return
    }
    const stripEnvKeys = new Set([
      'HAL_SHELL',
      'HAL_SHELL_SOCKET',
      'HAL_SHELL_TOKEN',
      'HAL_SESSION_ID',
      'HAL_TAB_STATE_DIR',
      'HAL_VIM_HELPER',
      'HAL_VIM_SESSION_INTERVAL',
      'HAL_VIM_RESTORE_SWAP',
      'HAL_VIM_RESTORING'
    ])
    const reloadEnv: Record<string, string> = {}
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && !stripEnvKeys.has(key)) {
        reloadEnv[key] = value
      }
    }

    const signaledVim = this.signalForegroundVimSave()
    const finishReload = () => {
      this.isReloading = true
      this.flushHistory()
      if (!isMockLLM()) {
        stopSecurityServicesForReload()
      }
      this.cleanup()
      this.terminal.dispose()
      try {
        this.ptyProcess.kill()
      } catch {
        // ignore if PTY already exited
      }

      if (this.transport.isTTY) {
        this.transport.write('\x1b[2J\x1b[H')
      }

      process.on('SIGINT', () => {})
      const reloadArgs = this.persistentSessionId
        ? buildReloadArgs(process.argv.slice(1), this.persistentSessionId)
        : process.argv.slice(1)
      const child = spawn(process.execPath, reloadArgs, {
        cwd,
        env: reloadEnv,
        stdio: 'inherit'
      })
      child.on('exit', (code, signal) => {
        if (signal) {
          process.exit(1)
        }
        process.exit(code ?? 0)
      })
    }

    if (signaledVim) {
      setTimeout(finishReload, 100)
      return
    }
    finishReload()
  }

  private scheduleOverlayBackgroundRepaint() {
    if (!this.isActive || this.overlayBackgroundRepaintTimer) return
    const delayMs = isMockLLM() ? 10 : 30
    this.overlayBackgroundRepaintTimer = setTimeout(() => {
      this.overlayBackgroundRepaintTimer = null
      if (!this.isActive) return
      if (!this.spinner.isChatMode() && !this.spinner.isAlertMode() && !this.spinner.isPrompting()) return
      const totalRows = this.transport.rows
      const barHeight = this.spinner.getBarHeight()
      const rowOffset = this.getViewportRowOffset()
      const startRow = this.statusBarPosition === 'top' ? Math.max(1, barHeight + 1 - rowOffset) : 1
      const endRow = this.statusBarPosition === 'top' ? this.terminal.rows : Math.max(0, totalRows - barHeight - rowOffset)
      if (endRow < startRow) return
      const rendered = renderTerminalRows(
        this.terminal,
        startRow,
        endRow,
        rowOffset,
        this.scrollOffset,
        this.getActiveSelectionRange(),
        this.getViewportColOffset(),
        this.viewportBounds?.cols
      )
      const cursorShow = (this.isProcessing || !this.isPaneFocused) ? '' : '\x1b[?25h'
      this.transport.write(`\x1b7\x1b[?25l${rendered}\x1b8${cursorShow}`)
      if (!this.isPaneFocused) {
        this.onUnfocusedRepaintCallback?.()
      }
    }, delayMs)
  }

  private clearOverlayBackgroundRepaintTimer() {
    if (this.overlayBackgroundRepaintTimer) {
      clearTimeout(this.overlayBackgroundRepaintTimer)
      this.overlayBackgroundRepaintTimer = null
    }
  }

  isManagedScrollActive(): boolean {
    return this.scrollMode === 'managed' && !this.isHiddenForApp
  }

  isPtyMouseTrackingEnabled(): boolean {
    return this.ptyMouseModes.size > 0
  }

  getScrollOffset(): number {
    return this.scrollOffset
  }

  private updatePtyMouseModes(data: string): boolean {
    if (!data.includes('\x1b[?')) {
      return false
    }
    let disabledHalMouse = false
    // eslint-disable-next-line no-control-regex
    const matches = data.matchAll(/\x1b\[\?([\d;]+)([hl])/g)
    for (const match of matches) {
      const modes = match[1].split(';').map(part => parseInt(part, 10))
      const enabling = match[2] === 'h'
      for (const mode of modes) {
        if (mode === 9 || mode === 1000 || mode === 1002 || mode === 1003) {
          if (enabling) {
            this.ptyMouseModes.add(mode)
          } else {
            this.ptyMouseModes.delete(mode)
            if (mode === 1000) {
              disabledHalMouse = true
            }
          }
        } else if (mode === 1006 && !enabling) {
          disabledHalMouse = true
        }
      }
    }
    return disabledHalMouse
  }

  private getActiveSelectionRange(): TerminalSelectionRange | null {
    if (!this.selectionDragged || !this.selectionAnchor || !this.selectionEnd) {
      return null
    }
    return {
      start: this.selectionAnchor,
      end: this.selectionEnd
    }
  }

  private clearSelection(repaint = true): void {
    const hadVisible = Boolean(this.getActiveSelectionRange())
    this.selectionAnchor = null
    this.selectionEnd = null
    this.isSelecting = false
    this.selectionDragged = false
    if (repaint && hadVisible) {
      this.repaintConsoleViewport()
    }
  }

  private writeToExternalClipboard(
    text: string,
    candidates: Array<{ cmd: string, args: string[] }>
  ): void {
    const tryNext = (index: number) => {
      if (index >= candidates.length) return
      const { cmd, args } = candidates[index]
      const child = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'ignore'] })
      let failed = false
      child.on('error', () => {
        if (!failed) {
          failed = true
          tryNext(index + 1)
        }
      })
      child.stdin?.on('error', () => {})
      child.stdin?.end(text)
    }

    tryNext(0)
  }

  private copyTextToClipboard(text: string): void {
    if (!text) return
    sharedPrimarySelection = text
    if (this.transport.isTTY) {
      this.transport.write(`${buildOsc52CopySequence(text, 'c')}${buildOsc52CopySequence(text, 'p')}`)
    }
    if (isMockLLM()) return

    if (process.platform === 'darwin') {
      this.writeToExternalClipboard(text, [{ cmd: 'pbcopy', args: [] }])
    } else if (process.platform === 'linux') {
      const clipboardTargets = process.env.WAYLAND_DISPLAY
        ? [
          { cmd: 'wl-copy', args: [] },
          { cmd: 'xclip', args: ['-selection', 'clipboard'] },
          { cmd: 'xsel', args: ['--clipboard', '--input'] }
        ]
        : [
          { cmd: 'xclip', args: ['-selection', 'clipboard'] },
          { cmd: 'xsel', args: ['--clipboard', '--input'] }
        ]
      const primaryTargets = process.env.WAYLAND_DISPLAY
        ? [
          { cmd: 'wl-copy', args: ['--primary'] },
          { cmd: 'xclip', args: ['-selection', 'primary'] },
          { cmd: 'xsel', args: ['--primary', '--input'] }
        ]
        : [
          { cmd: 'xclip', args: ['-selection', 'primary'] },
          { cmd: 'xsel', args: ['--primary', '--input'] }
        ]
      this.writeToExternalClipboard(text, clipboardTargets)
      this.writeToExternalClipboard(text, primaryTargets)
    }
  }

  private readExternalPrimarySelection(): Promise<string> {
    if (isMockLLM()) {
      return Promise.resolve('')
    }

    const candidates: Array<{ cmd: string, args: string[] }> = process.platform === 'darwin'
      ? [{ cmd: 'pbpaste', args: [] }]
      : (process.platform === 'linux'
        ? (process.env.WAYLAND_DISPLAY
          ? [
            { cmd: 'wl-paste', args: ['--primary', '--no-newline'] },
            { cmd: 'xclip', args: ['-o', '-selection', 'primary'] },
            { cmd: 'xsel', args: ['-o', '-p'] }
          ]
          : [
            { cmd: 'xclip', args: ['-o', '-selection', 'primary'] },
            { cmd: 'xsel', args: ['-o', '-p'] }
          ])
        : [])

    return new Promise((resolve) => {
      const tryNext = (index: number) => {
        if (index >= candidates.length) {
          resolve('')
          return
        }
        const { cmd, args } = candidates[index]
        execFile(cmd, args, { encoding: 'utf-8', timeout: 250 }, (err, stdout) => {
          if (!err && stdout) {
            resolve(stdout)
            return
          }
          tryNext(index + 1)
        })
      }
      tryNext(0)
    })
  }

  private pasteTextToActiveTarget(text: string): void {
    if (!text || this.isCleanedUp) return
    this.clearSelection(true)
    if (this.scrollOffset > 0) {
      this.resetScrollViewport()
    }
    if (this.isPromptMode) {
      this.insertPastedText(text)
      return
    }
    if (this.infoPopupOpen) {
      if (this.isEscapeKey(chunk) || chunk === '\r' || chunk === '\n' || chunk === 'q' || chunk === '\u0003') {
        this.closeInfoPopup()
      }
      return
    }

    if (this.activeSecretPrompt) {
      if (chunk === '\r' || chunk === '\n') {
        const value = this.secretPromptBuffer
        const callback = this.activeSecretPrompt
        callback(value)
        return
      }
      if (chunk === '\u0003' || this.isEscapeKey(chunk)) {
        const callback = this.activeSecretPrompt
        callback(null)
        return
      }
      if (chunk === '\x7f' || chunk === '\b') {
        if (this.secretPromptBuffer.length > 0) {
          this.secretPromptBuffer = this.secretPromptBuffer.slice(0, -1)
          this.spinner.renderCenteredPassphraseModal(this.secretPromptTitle, this.secretPromptBuffer.length)
        }
        return
      }
      if (!chunk.startsWith('\x1b')) {
        // eslint-disable-next-line no-control-regex
        const printable = chunk.replace(/[\r\n\x00-\x1f\x7f]/g, '')
        if (printable) {
          this.secretPromptBuffer += printable
          this.spinner.renderCenteredPassphraseModal(this.secretPromptTitle, this.secretPromptBuffer.length)
        }
      }
      return
    }

    if (this.activeInteractionPrompt) {
      const sanitized = text.replace(/[\r\n]+/g, ' ')
      this.interactionBuffer += sanitized
      if (!this.spinner.isChatMode()) {
        this.transport.write(sanitized)
      }
      return
    }
    if (this.ptyBracketedPasteEnabled) {
      this.ptyProcess.write(`\x1b[200~${text}\x1b[201~`)
    } else {
      this.ptyProcess.write(text)
    }
  }

  private pastePrimarySelection(): void {
    if (isMockLLM()) {
      if (sharedPrimarySelection) {
        this.pasteTextToActiveTarget(sharedPrimarySelection)
      }
      return
    }
    this.readExternalPrimarySelection().then((externalText) => {
      const text = externalText || sharedPrimarySelection
      if (text) {
        this.pasteTextToActiveTarget(text)
      }
    }).catch(() => {
      if (sharedPrimarySelection) {
        this.pasteTextToActiveTarget(sharedPrimarySelection)
      }
    })
  }

  private mapMouseToBufferPoint(row: number, col: number): { point: TerminalSelectionPoint, logicalRow: number } {
    const rowOffset = this.getViewportRowOffset()
    const colOffset = this.getViewportColOffset()
    const logicalRow = row - rowOffset
    const clampedRow = Math.max(1, Math.min(this.terminal.rows, logicalRow))
    const buffer = this.terminal.buffer.active
    const clampedScroll = Math.max(0, Math.min(buffer.baseY, Math.floor(this.scrollOffset)))
    const bufferLine = Math.max(0, Math.min(buffer.length - 1, (buffer.baseY - clampedScroll) + (clampedRow - 1)))
    const bufferCol = Math.max(0, Math.min(this.terminal.cols - 1, (col - colOffset) - 1))
    return {
      point: { line: bufferLine, col: bufferCol },
      logicalRow
    }
  }

  private handleManagedMouseEvent(
    ev: SgrMouseEvent,
    isOverlayOpen: boolean,
    barHeight: number,
    totalRows: number
  ): boolean {
    const isWheel = (ev.button & 64) !== 0
    const isMotion = (ev.button & 32) !== 0
    const baseButton = ev.button & 3
    const insideOverlay = isOverlayOpen && (
      this.statusBarPosition === 'top'
        ? ev.row <= barHeight
        : ev.row > totalRows - barHeight
    )

    if (isWheel) {
      if (ev.isRelease) return false
      const isWheelUp = (ev.button & 67) === 64
      const isWheelDown = (ev.button & 67) === 65
      if (!isWheelUp && !isWheelDown) return false
      if (insideOverlay) {
        this.spinner.clearOverlaySelection(false)
        if (isWheelUp) this.spinner.scrollUp(3)
        else this.spinner.scrollDown(3)
      } else if (!this.inAlternateScreen) {
        this.scrollViewportBy(isWheelUp ? 3 : -3)
      }
      return false
    }

    // Middle button press: paste primary selection
    if (baseButton === 1) {
      if (!ev.isRelease && !isMotion) {
        this.pastePrimarySelection()
      }
      return false
    }

    // Right button press: copy & clear active selection if one is highlighted,
    // otherwise show a hint for opening the terminal's native context menu.
    if (baseButton === 2) {
      if (!ev.isRelease && !isMotion) {
        if (this.spinner.hasOverlaySelection()) {
          const text = this.spinner.getOverlaySelectionText()
          if (text) {
            this.copyTextToClipboard(text)
          }
          this.spinner.clearOverlaySelection(true)
          return false
        }
        const range = this.getActiveSelectionRange()
        if (range) {
          const text = extractSelectionText(this.terminal, range)
          if (text) {
            this.copyTextToClipboard(text)
          }
          this.clearSelection(false)
          return true
        }
        this.spinner.say('hint: shift + right click for terminal alt menu', { color: 'green', ttlMs: 5000 })
      }
      return false
    }

    if (baseButton !== 0) return false

    // Left button press
    if (!ev.isRelease && !isMotion) {
      if (insideOverlay) {
        const hadVisible = Boolean(this.getActiveSelectionRange())
        this.clearSelection(false)
        const now = Date.now()
        const samePoint = Boolean(
          this.overlayLastClickPoint &&
          this.overlayLastClickPoint.row === ev.row &&
          this.overlayLastClickPoint.col === ev.col &&
          (now - this.overlayLastClickAt) <= 400
        )
        this.overlayClickStreak = samePoint ? ((this.overlayClickStreak % 3) + 1) : 1
        this.overlayLastClickAt = now
        this.overlayLastClickPoint = { row: ev.row, col: ev.col }

        if (this.overlayClickStreak === 2) {
          const wordRange = this.spinner.getOverlayWordRangeAt(ev.row, ev.col)
          if (wordRange) {
            this.spinner.setOverlaySelection(wordRange)
            this.overlaySelectionAnchor = { row: wordRange.startRow, col: wordRange.startCol }
            this.isSelectingOverlay = true
            this.overlaySelectionDragged = true
            this.overlayMultiClick = true
            return hadVisible
          }
        }
        if (this.overlayClickStreak === 3) {
          const lineRange = this.spinner.getOverlayLineRangeAt(ev.row)
          if (lineRange) {
            this.spinner.setOverlaySelection(lineRange)
            this.overlaySelectionAnchor = { row: lineRange.startRow, col: lineRange.startCol }
            this.isSelectingOverlay = true
            this.overlaySelectionDragged = true
            this.overlayMultiClick = true
            return hadVisible
          }
        }

        this.spinner.clearOverlaySelection(true)
        this.overlaySelectionAnchor = { row: ev.row, col: ev.col }
        this.isSelectingOverlay = true
        this.overlaySelectionDragged = false
        this.overlayMultiClick = false
        return hadVisible
      }
      this.spinner.clearOverlaySelection(true)
      const { point, logicalRow } = this.mapMouseToBufferPoint(ev.row, ev.col)
      if (logicalRow < 1 || logicalRow > this.terminal.rows) {
        const hadVisible = Boolean(this.getActiveSelectionRange())
        this.clearSelection(false)
        return hadVisible
      }

      const now = Date.now()
      const samePoint = Boolean(
        this.lastClickPoint &&
        this.lastClickPoint.line === point.line &&
        this.lastClickPoint.col === point.col &&
        (now - this.lastClickAt) <= 400
      )
      this.clickStreak = samePoint ? ((this.clickStreak % 3) + 1) : 1
      this.lastClickAt = now
      this.lastClickPoint = point

      if (this.clickStreak === 2) {
        const bounds = getWordBoundsAt(this.terminal, point)
        this.selectionAnchor = bounds.start
        this.selectionEnd = bounds.end
        this.isSelecting = true
        this.selectionDragged = true
        this.pendingLinkUrl = null
        return true
      }
      if (this.clickStreak === 3) {
        const bounds = getLineBoundsAt(this.terminal, point.line)
        this.selectionAnchor = bounds.start
        this.selectionEnd = bounds.end
        this.isSelecting = true
        this.selectionDragged = true
        this.pendingLinkUrl = null
        return true
      }

      const hadVisible = Boolean(this.getActiveSelectionRange())
      const hasLinkModifier = (ev.button & 24) !== 0
      this.selectionAnchor = point
      this.selectionEnd = point
      this.isSelecting = true
      this.selectionDragged = false
      this.pendingLinkUrl = (!this.inAlternateScreen && hasLinkModifier)
        ? findLinkTargetAtBufferPoint(this.terminal, point.line, point.col, this.cachedCwd)
        : null
      return hadVisible
    }

    // Left button drag
    if (!ev.isRelease && isMotion && this.isSelectingOverlay && this.overlaySelectionAnchor) {
      this.overlaySelectionDragged = true
      this.overlayMultiClick = false
      this.spinner.setOverlaySelection({
        startRow: this.overlaySelectionAnchor.row,
        startCol: this.overlaySelectionAnchor.col,
        endRow: ev.row,
        endCol: ev.col
      })
      return false
    }

    if (!ev.isRelease && isMotion && this.isSelecting) {
      this.pendingLinkUrl = null
      const initial = this.mapMouseToBufferPoint(ev.row, ev.col)
      if (!this.inAlternateScreen) {
        if (initial.logicalRow < 1) {
          this.scrollViewportBy(1)
        } else if (initial.logicalRow > this.terminal.rows) {
          this.scrollViewportBy(-1)
        }
      }
      const { point } = this.mapMouseToBufferPoint(ev.row, ev.col)
      this.selectionEnd = point
      this.selectionDragged = true
      return true
    }

    // Left button release
    if (ev.isRelease && this.isSelectingOverlay) {
      this.isSelectingOverlay = false
      const anchor = this.overlaySelectionAnchor
      const wasMultiClick = this.overlayMultiClick
      this.overlaySelectionAnchor = null
      this.overlayMultiClick = false
      if (wasMultiClick && this.spinner.hasOverlaySelection()) {
        const text = this.spinner.getOverlaySelectionText()
        if (text) {
          this.copyTextToClipboard(text)
        }
      } else if (anchor && (this.overlaySelectionDragged || ev.row !== anchor.row || ev.col !== anchor.col)) {
        this.spinner.setOverlaySelection({
          startRow: anchor.row,
          startCol: anchor.col,
          endRow: ev.row,
          endCol: ev.col
        })
        const text = this.spinner.getOverlaySelectionText()
        if (text) {
          this.copyTextToClipboard(text)
        }
      } else {
        this.spinner.clearOverlaySelection(true)
      }
      return false
    }

    if (ev.isRelease && this.isSelecting) {
      this.isSelecting = false
      let needsRepaint = false
      if (!this.selectionDragged && this.selectionAnchor) {
        const { point } = this.mapMouseToBufferPoint(ev.row, ev.col)
        if (point.line !== this.selectionAnchor.line || point.col !== this.selectionAnchor.col) {
          this.selectionEnd = point
          this.selectionDragged = true
          needsRepaint = true
        }
      }
      const range = this.getActiveSelectionRange()
      const clickedLink = this.pendingLinkUrl
      this.pendingLinkUrl = null
      if (range) {
        const text = extractSelectionText(this.terminal, range)
        if (text) {
          this.copyTextToClipboard(text)
        }
      } else {
        this.selectionAnchor = null
        this.selectionEnd = null
        if (!this.selectionDragged && clickedLink) {
          openExternalTarget(clickedLink)
        }
      }
      return needsRepaint
    }

    return false
  }

  private repaintConsoleViewport() {
    if (!this.isActive || this.isHiddenForApp || !this.transport.isTTY) return
    const totalRows = this.transport.rows
    const rowOffset = this.getViewportRowOffset()
    const colOffset = this.getViewportColOffset()
    const isOverlayOpen = this.spinner.isChatMode() || this.spinner.isAlertMode() || this.spinner.isPrompting() || this.spinner.isShowingResponse()
    const barHeight = this.spinner.getBarHeight()
    const startRow = isOverlayOpen
      ? (this.statusBarPosition === 'top' ? Math.max(1, barHeight + 1 - rowOffset) : 1)
      : 1
    const endRow = isOverlayOpen
      ? (this.statusBarPosition === 'top' ? this.terminal.rows : Math.max(0, totalRows - barHeight - rowOffset))
      : this.terminal.rows
    if (endRow < startRow) return
    const rendered = renderTerminalRows(
      this.terminal,
      startRow,
      endRow,
      rowOffset,
      this.scrollOffset,
      this.getActiveSelectionRange(),
      colOffset,
      this.viewportBounds?.cols
    )
    if (isOverlayOpen || !this.isPaneFocused) {
      const cursorShow = (this.isPaneFocused && this.isProcessing) || (!this.isPaneFocused) ? '' : '\x1b[?25h'
      this.transport.write(`\x1b7\x1b[?25l${rendered}\x1b8${cursorShow}`)
      if (!this.isPaneFocused) {
        this.onUnfocusedRepaintCallback?.()
      }
    } else if (this.scrollOffset > 0) {
      this.transport.write(`\x1b[?25l${rendered}`)
    } else {
      const cursor = this.getPhysicalCursorPosition()
      const showCursor = this.ptyCursorHidden ? '' : '\x1b[?25h'
      this.transport.write(`\x1b[?25l${rendered}\x1b[${cursor.row};${cursor.col}H${showCursor}`)
    }
  }

  scrollViewportBy(deltaLines: number): boolean {
    if (!this.isManagedScrollActive() || this.inAlternateScreen) {
      return false
    }
    const maxScroll = this.terminal.buffer.active.baseY
    const nextOffset = Math.max(0, Math.min(maxScroll, this.scrollOffset + deltaLines))
    if (nextOffset === this.scrollOffset) {
      return false
    }
    this.scrollOffset = nextOffset
    this.spinner.setConsoleScrollIndicator(this.scrollOffset, maxScroll)
    this.repaintConsoleViewport()
    return true
  }

  resetScrollViewport(repaint = true): boolean {
    if (this.scrollOffset === 0) {
      return false
    }
    this.scrollOffset = 0
    this.spinner.setConsoleScrollIndicator(0, this.terminal.buffer.active.baseY)
    if (repaint) {
      this.repaintConsoleViewport()
    }
    return true
  }

  private captureScrolledLines() {
    const buffer = this.terminal.buffer.active

    if (buffer.type !== 'normal') return

    if (this.scrollMode === 'managed') {
      if (buffer.baseY > this.lastScrollbackBaseY) {
        const delta = buffer.baseY - this.lastScrollbackBaseY
        this.lastScrollbackBaseY = buffer.baseY
        if (this.scrollOffset > 0) {
          this.scrollOffset = Math.min(buffer.baseY, this.scrollOffset + delta)
          this.spinner.setConsoleScrollIndicator(this.scrollOffset, buffer.baseY)
        }
      } else if (buffer.baseY < this.lastScrollbackBaseY) {
        this.lastScrollbackBaseY = buffer.baseY
        if (this.scrollOffset > buffer.baseY) {
          this.scrollOffset = buffer.baseY
          this.spinner.setConsoleScrollIndicator(this.scrollOffset, buffer.baseY)
        }
      }
      return
    }

    const canForward = this.isActive &&
      !this.isHiddenForApp &&
      this.statusBarPosition === 'top' &&
      Boolean(this.transport.isTTY)

    if (buffer.baseY > this.lastScrollbackBaseY) {
      if (canForward) {
        for (let y = this.lastScrollbackBaseY; y < buffer.baseY; y++) {
          this.pendingScrollbackLines.push(renderTerminalBufferLine(this.terminal, y))
        }
      }
      this.lastScrollbackBaseY = buffer.baseY
    } else if (buffer.baseY < this.lastScrollbackBaseY) {
      this.lastScrollbackBaseY = buffer.baseY
    } else if (buffer.baseY >= HEADLESS_SCROLLBACK_LIMIT && canForward && !this.inAlternateScreen) {
      this.pendingScrollbackLines.push(renderTerminalBufferLine(this.terminal, buffer.baseY - 1))
    }

    if (this.pendingScrollbackLines.length > HEADLESS_SCROLLBACK_LIMIT) {
      this.pendingScrollbackLines.splice(0, this.pendingScrollbackLines.length - HEADLESS_SCROLLBACK_LIMIT)
    }
  }

  private scheduleNativeScrollbackFlush() {
    if (this.scrollMode === 'managed' || !this.isActive || this.isHiddenForApp || this.statusBarPosition !== 'top' || !this.transport.isTTY) {
      this.pendingScrollbackLines = []
      return
    }
    if (this.nativeScrollbackFlushTimer) return
    const delayMs = isMockLLM() ? 0 : 16
    this.nativeScrollbackFlushTimer = setTimeout(() => {
      this.nativeScrollbackFlushTimer = null
      this.flushNativeScrollback()
    }, delayMs)
  }

  private flushNativeScrollback() {
    if (this.scrollMode === 'managed' || !this.isActive || this.isHiddenForApp || this.statusBarPosition !== 'top' || !this.transport.isTTY) {
      this.pendingScrollbackLines = []
      return
    }
    if (this.viewportBounds || this.inAlternateScreen || this.inSynchronizedUpdate || this.pendingTerminalWrites > 0) {
      return
    }
    if (this.spinner.isChatMode() || this.spinner.isAlertMode() || this.spinner.isPrompting()) {
      return
    }
    if (this.pendingScrollbackLines.length === 0) return

    const lines = this.pendingScrollbackLines
    const totalRows = this.transport.rows
    const rowOffset = this.getViewportRowOffset()
    const pushSeq = buildNativeScrollbackPushSequence(lines, totalRows)
    const viewportSeq = renderTerminalRows(this.terminal, 1, this.terminal.rows, rowOffset)
    const cursor = this.getPhysicalCursorPosition()
    const scrollRegionSeq = `\x1b[${rowOffset + 1};${totalRows}r`
    const showCursor = this.ptyCursorHidden ? '' : '\x1b[?25h'

    this.pendingScrollbackLines = []
    if (!pushSeq) return

    this.transport.write(
      `\x1b[?2026h\x1b[?25l${pushSeq}${viewportSeq}${scrollRegionSeq}\x1b[${cursor.row};${cursor.col}H`
    )
    this.spinner.refresh()
    this.transport.write(`\x1b[${cursor.row};${cursor.col}H${showCursor}\x1b[?2026l`)
  }

  private clearNativeScrollbackFlush() {
    if (this.nativeScrollbackFlushTimer) {
      clearTimeout(this.nativeScrollbackFlushTimer)
      this.nativeScrollbackFlushTimer = null
    }
    this.pendingScrollbackLines = []
  }

  private minimizeProcessingDialog() {
    this.clearOverlayBackgroundRepaintTimer()
    this.isPromptMode = false
    this.isPersistentPromptMode = false
    this.isBackgroundProcessing = true
    this.inBracketedPaste = false
    this.bracketedPasteBuffer = ''
    if (this.transport.isTTY && !this.ptyBracketedPasteEnabled) {
      this.transport.write('\x1b[?2004l')
    }
    this.spinner.minimizeChat(this.activeQuery || 'Thinking')
    const cursor = this.getPhysicalCursorPosition()
    this.transport.write(`\x1b[${cursor.row};${cursor.col}H\x1b[?25h`)
    if (this.savedInput) {
      this.inputBuffer = this.savedInput
      this.ptyProcess.write(this.savedInput)
      this.savedInput = ''
    }
  }

  private reopenProcessingDialog() {
    this.isBackgroundProcessing = false
    this.isPromptMode = true
    this.isPersistentPromptMode = true
    this.ptyOutputWhileOverlayOpen = false
    this.spinner.saveCursor()
    if (this.transport.isTTY) {
      this.transport.write('\x1b[?2004h')
    }
    this.spinner.reopenChatThinking()
  }

  private cancelPromptMode() {
    this.clearOverlayBackgroundRepaintTimer()
    this.isPersistentPromptMode = false
    this.pendingFixCommand = ''
    this.queryQueue = []
    const wasOverlay = this.spinner.isChatMode() || this.spinner.isShowingResponse()
    const wasActive = this.isPromptMode || this.isProcessing || wasOverlay
    this.isPromptMode = false
    this.isProcessing = false
    this.isBackgroundProcessing = false
    this.activeQuery = ''
    this.pendingResponse = ''
    this.pendingCommand = ''
    this.promptBuffer = ''
    this.promptCursor = 0
    this.promptHistoryIndex = -1
    this.promptSavedDraft = ''
    this.inBracketedPaste = false
    this.bracketedPasteBuffer = ''
    if (this.transport.isTTY && !this.ptyBracketedPasteEnabled) {
      this.transport.write('\x1b[?2004l')
    }
    const snapshot = this.prePromptStatusSnapshot
    this.prePromptStatusSnapshot = null
    this.spinner.collapseResponse()
    this.spinner.endPrompt()
    if (wasActive) {
      const cursor = this.getPhysicalCursorPosition()
      this.transport.write(`\x1b[${cursor.row};${cursor.col}H\x1b[?25h`)
    }
    if (snapshot && snapshot.status !== 'Watching' && !(snapshot.status === 'Working' && (!this.isForegroundProcessRunning() || this.inAlternateScreen || this.isHiddenForApp))) {
      this.spinner.restoreStatusSnapshot(snapshot)
    } else if (this.isForegroundProcessRunning() && !this.inAlternateScreen && !this.isHiddenForApp) {
      const cmdLabel = this.cachedForegroundProgram || stripAnsi(this.pendingInput).trim() || 'command'
      this.spinner.running(cmdLabel, true)
    } else {
      this.spinner.idle(true)
    }
    if (this.savedInput) {
      this.inputBuffer = this.savedInput
      this.ptyProcess.write(this.savedInput)
      this.savedInput = ''
    }
  }

  private insertPastedText(pasted: string) {
    const sanitized = pasted
      .replace(/\r\n|\r|\n/g, ' ')
      .replace(/\t/g, ' ')
      // eslint-disable-next-line no-control-regex
      .replace(/[\x00-\x1f\x7f]/g, '')
    if (sanitized) {
      this.pendingFixCommand = ''
      this.promptBuffer = this.promptBuffer.slice(0, this.promptCursor) + sanitized + this.promptBuffer.slice(this.promptCursor)
      this.promptCursor += sanitized.length
      this.spinner.prompt(this.promptBuffer, this.promptCursor)
    }
  }

  private async handlePromptInput(chunk: string) {
    if (chunk === '\x03') {
      this.cancelPromptMode()
      return
    }

    if (this.inBracketedPaste) {
      const pasteEndIndex = chunk.indexOf('\x1b[201~')
      if (pasteEndIndex === -1) {
        this.bracketedPasteBuffer += chunk
        return
      }
      this.bracketedPasteBuffer += chunk.slice(0, pasteEndIndex)
      this.inBracketedPaste = false
      const pasted = this.bracketedPasteBuffer
      this.bracketedPasteBuffer = ''
      this.insertPastedText(pasted)
      const remainder = chunk.slice(pasteEndIndex + 6)
      if (remainder) {
        await this.handlePromptInput(remainder)
      }
      return
    }

    if (chunk.includes('\x1b[200~')) {
      const pasteStartIndex = chunk.indexOf('\x1b[200~')
      if (pasteStartIndex > 0) {
        const prefix = chunk.slice(0, pasteStartIndex)
        await this.handlePromptInput(prefix)
      }
      const afterStart = chunk.slice(pasteStartIndex + 6)
      const pasteEndIndex = afterStart.indexOf('\x1b[201~')
      if (pasteEndIndex !== -1) {
        const pasted = afterStart.slice(0, pasteEndIndex)
        this.insertPastedText(pasted)
        const remainder = afterStart.slice(pasteEndIndex + 6)
        if (remainder) {
          await this.handlePromptInput(remainder)
        }
      } else {
        this.inBracketedPaste = true
        this.bracketedPasteBuffer = afterStart
      }
      return
    }

    if (this.isEscapeKey(chunk)) {
      this.cancelPromptMode()
      return
    }

    if (chunk === '\x04' && !this.promptBuffer) {
      this.cancelPromptMode()
      return
    }

    if (this.pendingFixCommand && (chunk === '\t' || this.isFixAcceptShortcut(chunk))) {
      const commandToRun = this.pendingFixCommand
      this.pendingFixCommand = ''
      this.lastFailedCommand = null
      this.cancelPromptMode()
      if (chunk === '\t') {
        this.inputBuffer = commandToRun
        this.ptyProcess.write(`\x15${commandToRun}`)
      } else {
        this.spinner.running(commandToRun, true)
        this.inputBuffer = commandToRun
        this.outputBuffer = ''
        this.ptyProcess.write(`\x15${commandToRun}`)
        setTimeout(() => {
          this.ptyProcess.write('\r')
        }, isMockLLM() ? 5 : 30)
      }
      return
    }

    if (this.isChatShortcut(chunk)) {
      this.cancelPromptMode()
      return
    }

    if (chunk.includes('\r') || chunk.includes('\n')) {
      const newlineIdx = chunk.search(/[\r\n]/)
      // eslint-disable-next-line no-control-regex
      const beforeNewline = chunk.slice(0, newlineIdx).replace(/[\x00-\x1f\x7f]/g, '')
      if (beforeNewline) {
        this.promptBuffer = this.promptBuffer.slice(0, this.promptCursor) + beforeNewline + this.promptBuffer.slice(this.promptCursor)
      }
      const query = this.promptBuffer.trim()
      this.promptBuffer = ''
      this.promptCursor = 0
      this.promptHistoryIndex = -1
      this.promptSavedDraft = ''

      if (!query) {
        if (this.isPersistentPromptMode) {
          this.spinner.prompt(this.promptBuffer, this.promptCursor)
        } else {
          this.cancelPromptMode()
        }
        return
      }

      if (this.promptHistory[this.promptHistory.length - 1] !== query) {
        this.promptHistory.push(query)
      }
      this.notifySessionDirty(false)

      if (this.handleSlashCommand(query)) {
        return
      }

      if (this.isProcessing) {
        this.queryQueue.push(query)
      } else {
        this.flushHistory()
        this.pendingInput = `hal ${query}`
        this.pendingStartTime = new Date()

        this.prePromptStatusSnapshot = null
        this.isProcessing = true
        this.isBackgroundProcessing = false
        this.activeQuery = query
        this.pendingResponse = ''
        this.pendingCommand = ''
        this.spinner.addChatPrompt(query)
        this.conversationLogger.logPrompt(query)

        this.processQuery(query)
      }
      return
    }

    if (chunk === '\x7f' || chunk === '\b' || chunk === '\x08') {
      if (this.promptCursor > 0) {
        this.promptBuffer = this.promptBuffer.slice(0, this.promptCursor - 1) + this.promptBuffer.slice(this.promptCursor)
        this.promptCursor--
        this.spinner.prompt(this.promptBuffer, this.promptCursor)
      }
      return
    }

    if (chunk === '\x1b[3~') {
      if (this.promptCursor < this.promptBuffer.length) {
        this.promptBuffer = this.promptBuffer.slice(0, this.promptCursor) + this.promptBuffer.slice(this.promptCursor + 1)
        this.spinner.prompt(this.promptBuffer, this.promptCursor)
      }
      return
    }

    if (chunk === '\x1b[D') {
      if (this.promptCursor > 0) {
        this.promptCursor--
        this.spinner.prompt(this.promptBuffer, this.promptCursor)
      }
      return
    }

    if (chunk === '\x1b[C') {
      if (this.promptCursor < this.promptBuffer.length) {
        this.promptCursor++
        this.spinner.prompt(this.promptBuffer, this.promptCursor)
      }
      return
    }

    if (chunk === '\x1b[A' || chunk === '\x1bOA') {
      if (!this.spinner.isChatMode() && this.promptHistory.length === 0) {
        if (this.openPreviousChatHistory()) {
          return
        }
      }

      if (this.promptHistory.length > 0) {
        if (this.promptHistoryIndex === -1) {
          this.promptSavedDraft = this.promptBuffer
          this.promptHistoryIndex = this.promptHistory.length - 1
        } else if (this.promptHistoryIndex > 0) {
          this.promptHistoryIndex--
        }
        this.promptBuffer = this.promptHistory[this.promptHistoryIndex]
        this.promptCursor = this.promptBuffer.length
        this.spinner.prompt(this.promptBuffer, this.promptCursor)
      }
      return
    }

    if (chunk === '\x1b[B' || chunk === '\x1bOB') {
      if (this.promptHistoryIndex !== -1) {
        if (this.promptHistoryIndex < this.promptHistory.length - 1) {
          this.promptHistoryIndex++
          this.promptBuffer = this.promptHistory[this.promptHistoryIndex]
        } else {
          this.promptHistoryIndex = -1
          this.promptBuffer = this.promptSavedDraft
        }
        this.promptCursor = this.promptBuffer.length
        this.spinner.prompt(this.promptBuffer, this.promptCursor)
      }
      return
    }

    if (chunk === '\x1b[5~') {
      if (!this.spinner.isChatMode()) {
        this.openPreviousChatHistory()
      }
      this.spinner.scrollUp(5)
      return
    }

    if (chunk === '\x1b[6~') {
      this.spinner.scrollDown(5)
      return
    }

    if (chunk.includes('\x1b[<64') || chunk.includes('\x1b[<65')) {
      if (chunk.includes('\x1b[<64')) {
        if (!this.spinner.isChatMode()) {
          this.openPreviousChatHistory()
        }
        this.spinner.scrollUp(3)
      } else {
        this.spinner.scrollDown(3)
      }
      return
    }

    if (chunk === '\x1b[H' || chunk === '\x1b[1~' || chunk === '\x01') {
      this.promptCursor = 0
      this.spinner.prompt(this.promptBuffer, this.promptCursor)
      return
    }

    if (chunk === '\x1b[F' || chunk === '\x1b[4~' || chunk === '\x05') {
      this.promptCursor = this.promptBuffer.length
      this.spinner.prompt(this.promptBuffer, this.promptCursor)
      return
    }

    if (chunk === '\x15') {
      this.promptBuffer = this.promptBuffer.slice(this.promptCursor)
      this.promptCursor = 0
      this.spinner.prompt(this.promptBuffer, this.promptCursor)
      return
    }

    if (chunk === '\x0b') {
      this.promptBuffer = this.promptBuffer.slice(0, this.promptCursor)
      this.spinner.prompt(this.promptBuffer, this.promptCursor)
      return
    }

    if (chunk === '\x17') {
      const before = this.promptBuffer.slice(0, this.promptCursor)
      const after = this.promptBuffer.slice(this.promptCursor)
      const match = before.match(/^(.*?)(\s*\S+)\s*$/)
      if (match) {
        this.promptBuffer = match[1] + after
        this.promptCursor = match[1].length
      } else {
        this.promptBuffer = after
        this.promptCursor = 0
      }
      this.spinner.prompt(this.promptBuffer, this.promptCursor)
      return
    }

    if (chunk.startsWith('\x1b')) {
      return
    }

    // eslint-disable-next-line no-control-regex
    const clean = chunk.replace(/[\x00-\x1f\x7f]/g, '')
    if (clean) {
      this.pendingFixCommand = ''
      this.promptBuffer = this.promptBuffer.slice(0, this.promptCursor) + clean + this.promptBuffer.slice(this.promptCursor)
      this.promptCursor += clean.length
      this.spinner.prompt(this.promptBuffer, this.promptCursor)
    }
  }

  private getForegroundProcessName(): string | undefined {
    if (isMockLLM() || !this.ptyProcess || !this.ptyProcess.pid) return undefined
    if (process.platform === 'linux') {
      try {
        const statStr = readFileSync(`/proc/${this.ptyProcess.pid}/stat`, 'utf8')
        const closeParen = statStr.lastIndexOf(')')
        const rest = statStr.slice(closeParen + 2).split(' ')
        const pgrp = rest[2]
        const tpgid = rest[5]
        if (!tpgid || pgrp === tpgid) return undefined
        return readFileSync(`/proc/${tpgid}/comm`, 'utf8').trim()
      } catch {
        return undefined
      }
    }
    if (process.platform === 'darwin') {
      try {
        const childPids = execSync(`pgrep -P ${this.ptyProcess.pid}`, { stdio: ['pipe', 'pipe', 'ignore'] })
          .toString()
          .trim()
          .split(/\s+/)
          .filter(Boolean)
        if (childPids.length === 0) return undefined
        return execSync(`ps -o comm= -p ${childPids[childPids.length - 1]}`, { stdio: ['pipe', 'pipe', 'ignore'] })
          .toString()
          .trim()
      } catch {
        return undefined
      }
    }
    return undefined
  }

  private hideForForegroundApp() {
    if (this.isHiddenForApp || this.viewportBounds) return
    this.isHiddenForApp = true
    this.clearSelection(false)
    this.scrollOffset = 0
    this.spinner.setConsoleScrollIndicator(0, 0, false)
    if (this.scrollMode === 'managed' && this.isActive && this.transport.isTTY) {
      this.transport.write(MANAGED_MOUSE_DISABLE)
    }
    this.topBarTransformer.reset()
    this.clearOverlayBackgroundRepaintTimer()
    this.clearNativeScrollbackFlush()
    if (this.spinner.getStatus() === 'Working') {
      this.spinner.idle(true)
      this.onStateChangeCallback?.()
    }
    this.spinner.hide()
    this.spinner.pause()
    const cols = this.transport.cols
    const totalRows = this.transport.rows
    this.ptyProcess.resize(cols, totalRows)
    this.terminal.resize(cols, totalRows)
    this.lastScrollbackBaseY = this.terminal.buffer.active.baseY
  }

  private restoreFromHiddenApp() {
    if (!this.isHiddenForApp) return
    this.isHiddenForApp = false
    this.topBarTransformer.reset()
    const cols = this.transport.cols
    const totalRows = this.transport.rows
    const rows = Math.max(1, totalRows - this.getActiveReservedBarHeight())
    this.ptyProcess.resize(cols, rows)
    this.terminal.resize(cols, rows)
    this.lastScrollbackBaseY = this.terminal.buffer.active.baseY
    if (this.isActive) {
      if (this.scrollMode === 'managed' && !this.isPtyMouseTrackingEnabled() && this.transport.isTTY) {
        this.transport.write(MANAGED_MOUSE_ENABLE)
      }
      this.spinner.resume()
    }
    if (!this.isProcessing && !this.waitingForCommandConfirm && !this.waitingForSecurityConfirm && !this.activeInteractionPrompt && !this.spinner.isShowingResponse() && !this.isPromptMode) {
      this.spinner.idle(true)
    }
  }

  private isPasswordPromptActive(): boolean {
    if (!this.outputBuffer) return false
    return isPasswordPromptText(this.outputBuffer.slice(-512))
  }

  private isForegroundProcessRunning(): boolean {
    if (isMockLLM()) return false

    if (process.platform === 'darwin') {
      const now = Date.now()
      if (this.cachedForegroundRunningAt > 0) {
        if (now - this.cachedForegroundRunningAt > PROCESS_CACHE_TTL_MS) {
          this.refreshForegroundRunningAsync()
        }
        return this.cachedForegroundRunning
      }
      try {
        const childPids = execSync(`pgrep -P ${this.ptyProcess.pid}`, { stdio: ['pipe', 'pipe', 'ignore'] }).toString().trim()
        this.cachedForegroundRunning = childPids.length > 0
        this.cachedForegroundRunningAt = now
        return this.cachedForegroundRunning
      } catch {
        this.cachedForegroundRunning = false
        this.cachedForegroundRunningAt = now
        return false
      }
    }

    if (process.platform !== 'linux') return false
    try {
      const statStr = readFileSync(`/proc/${this.ptyProcess.pid}/stat`, 'utf8')
      const closeParen = statStr.lastIndexOf(')')
      const rest = statStr.slice(closeParen + 2).split(' ')
      const pgrp = rest[2]
      const tpgid = rest[5]
      return pgrp !== tpgid
    } catch {
      return false
    }
  }

  private isCommandRunning(): boolean {
    if (this.isPromptMode) return false
    if (this.waitingForCommandConfirm) return false
    if (this.waitingForSecurityConfirm) return false
    if (this.activeInteractionPrompt) return false
    if (this.isProcessing) return true
    return this.isForegroundProcessRunning()
  }

  private getSessionStatus(): SessionState {
    if (this.isProcessing) return 'thinking'
    if (this.waitingForCommandConfirm || this.waitingForSecurityConfirm || this.activeInteractionPrompt) return 'waiting_input'
    if (this.isCommandRunning()) return 'running_command'
    return 'idle'
  }

  getIsFocused(): boolean {
    return this.isFocused
  }

  private getShellCwd(): string {
    let currentCwd = this.initialCwd

    if (this.ptyProcess && this.ptyProcess.pid) {
      if (process.platform === 'linux') {
        try {
          currentCwd = readlinkSync(`/proc/${this.ptyProcess.pid}/cwd`)
        } catch {
          // fallback to initialCwd
        }
      } else if (!isMockLLM() && process.platform === 'darwin') {
        try {
          const output = execSync(`lsof -a -p ${this.ptyProcess.pid} -d cwd -Fn`, {
            stdio: ['pipe', 'pipe', 'ignore'],
            encoding: 'utf8'
          })
          const line = output.split('\n').find(l => l.startsWith('n/'))
          if (line) {
            currentCwd = line.slice(1).trim()
          }
        } catch {
          // fallback to initialCwd
        }
      }
    }

    this.cachedCwd = currentCwd
    this.cachedCwdAt = Date.now()

    try {
      updateSessionCwd(this.sessionId, currentCwd)
    } catch {
      // ignore
    }

    return currentCwd
  }

  private getActiveCommand(): string | undefined {
    if (this.isProcessing) {
      return 'hal (processing query)'
    }
    if (this.waitingForCommandConfirm) {
      return this.pendingCommand ? `confirm execution: ${this.pendingCommand}` : undefined
    }
    if (this.waitingForSecurityConfirm) {
      return this.pendingSecurityCommand ? `security alert confirm: ${this.pendingSecurityCommand}` : undefined
    }
    if (isMockLLM()) {
      return undefined
    }

    if (process.platform === 'darwin' || process.platform === 'linux') {
      try {
        const childPids = execSync(`pgrep -P ${this.ptyProcess.pid}`, { stdio: ['pipe', 'pipe', 'ignore'] }).toString().trim().split('\n')
        const lastPid = childPids[childPids.length - 1]?.trim()
        if (lastPid) {
          const cmd = execSync(`ps -o command= -p ${lastPid}`, { stdio: ['pipe', 'pipe', 'ignore'] }).toString().trim()
          if (cmd) return cmd
        }
      } catch {
        // Fallback below
      }
    }

    if (this.isCommandRunning() && this.pendingInput) {
      return stripAnsi(this.pendingInput).trim()
    }
    return undefined
  }

  private getRecentOutput(): string | undefined {
    if (!this.outputBuffer) return undefined
    return stripAnsi(this.outputBuffer)
      .split(/[\r\n]/)
      .filter(line => line.trim() !== '')
      .slice(-30)
      .join('\n')
  }

  private getRecentHistory(limit: number) {
    const entries = this.history.searchHistory('', limit)
    return entries.map(e => ({
      timestamp: typeof e.timestamp === 'number' ? new Date(e.timestamp).toISOString() : String(e.timestamp),
      input: e.input,
      output: e.output
    }))
  }

  private executeRemoteCommand(command: string) {
    // eslint-disable-next-line no-control-regex
    if (typeof command !== 'string' || !command.trim() || /[\x00-\x1f\x7f]/.test(command)) {
      return {
        success: false,
        message: 'Command was rejected by Hal security policy: control characters or newlines are not allowed in remote commands.'
      }
    }
    if (this.securityConfig.enabled) {
      const securityCheck = this.securityAgent.checkCommand(command)
      if (!securityCheck.isSafe) {
        return {
          success: false,
          message: `Command "${command}" was rejected by Hal security policy: ${securityCheck.warningSummary}`
        }
      }
    }
    this.ptyProcess.write(command + '\r')
    return {
      success: true,
      message: `Command "${command}" sent to session ${this.sessionId}`
    }
  }

  private isCommandAutoAllowed(command: string): boolean {
    return isCommandAllowed(command, this.permissions ?? loadConfig().permissions)
  }

  private async processQuery(query: string) {
    if (!query) {
      this.isProcessing = false
      this.spinner.idle(true)
      this.processNextQuery()
      return
    }

    if (query === '?' || query === 'wtf' || query === 'diagnose') {
      await this.diagnoseLastFailure(false)
      this.isProcessing = false
      this.processNextQuery()
      return
    }

    if (!this.pendingInput.trim().startsWith('hal ')) {
      this.flushHistory()
      this.pendingInput = `hal ${query}`
      this.pendingStartTime = new Date()
      this.outputBuffer = ''
    }

    try {
      if (!this.spinner.isChatMode()) {
        this.spinner.start(query, true)
      }
      const stream = this.brain.think(query)

      let hasError = false
      let responseStats: { tokensIn: number; tokensOut: number; timeMs: number; ttftMs?: number; evalDurationMs?: number } | null = null
      for await (const response of stream) {
        switch (response.type) {
          case 'content':
          case 'output':
            this.pendingResponse += response.value
            break
          case 'command':
            this.pendingCommand = response.value
            break
          case 'error':
            this.pendingResponse += chalk.red(response.value)
            hasError = true
            break
          case 'stats': {
            responseStats = response
            break
          }
        }
      }

      if (hasError) {
        this.spinner.stop('⦿', 'red', 'Failed')
      }

      let willAutoExecute = false
      if (this.pendingCommand) {
        const securityCheck = this.securityConfig.enabled ? this.securityAgent.checkCommand(this.pendingCommand) : { isSafe: true, riskLevel: 'none' as const, issues: [], warningSummary: '' }
        const isHarmful = !securityCheck.isSafe

        if (isHarmful) {
          this.pendingResponse += '\n' + this.securityAgent.formatAlert(this.pendingCommand, securityCheck) + '\n'
        } else if (this.isCommandAutoAllowed(this.pendingCommand)) {
          willAutoExecute = true
          this.pendingResponse += chalk.yellow(`> Auto-executing: ${this.pendingCommand}\n`)
        }
      }
      if (responseStats && !willAutoExecute) {
        const statsLine = chalk.gray(formatResponseStats(responseStats))
        this.pendingResponse += this.pendingResponse.trimEnd() ? `\n${statsLine}` : statsLine
      }
      this.responseReadyForDelivery = true
      this.scheduleDelivery()
    } catch (err) {
      this.spinner.stop('⦿', 'red', 'Failed')
      this.pendingResponse = chalk.red(`Error: ${err instanceof Error ? (process.env.DEBUG && err.stack ? err.stack : err.message) : String(err)}`)
      this.responseReadyForDelivery = true
      this.scheduleDelivery()
    }
  }

  private scheduleDelivery() {
    if (this.deliveryTimeout) {
      clearTimeout(this.deliveryTimeout)
      this.deliveryTimeout = null
    }

    if (!this.responseReadyForDelivery) return

    const requiredIdleMs = isMockLLM() ? 0 : 500
    const idleTime = Date.now() - this.lastKeypressTime
    if (idleTime >= requiredIdleMs) {
      this.responseReadyForDelivery = false
      this.deliverResponse()
    } else {
      this.deliveryTimeout = setTimeout(() => this.scheduleDelivery(), requiredIdleMs - idleTime)
    }
  }

  private deliverResponse() {
    if (this.deliveryTimeout) {
      clearTimeout(this.deliveryTimeout)
      this.deliveryTimeout = null
    }

    if (!this.isProcessing && !this.isPromptMode && !this.spinner.isChatMode() && !this.spinner.isShowingResponse()) {
      this.pendingFixCommand = ''
      this.pendingCommand = ''
      this.pendingResponse = ''
      return
    }

    const responseText = this.pendingResponse
    const wasBackgroundProcessing = this.isBackgroundProcessing
    this.flushHistory()
    this.outputBuffer = ''
    this.pendingResponse = ''
    this.isProcessing = false
    this.isBackgroundProcessing = false
    this.activeQuery = ''

    if (this.pendingCommand) {
      const securityCheck = this.securityConfig.enabled ? this.securityAgent.checkCommand(this.pendingCommand) : { isSafe: true, riskLevel: 'none' as const, issues: [], warningSummary: '' }
      const isHarmful = !securityCheck.isSafe

      if (!isHarmful && this.isCommandAutoAllowed(this.pendingCommand)) {
        const cmd = this.pendingCommand
        const savedInput = this.savedInput
        const remainingQueries = [...this.queryQueue]
        this.savedInput = ''
        this.conversationLogger.logResponse(responseText || `Auto-executing: ${cmd}`)
        this.cancelPromptMode()
        this.queryQueue = remainingQueries
        this.pendingInput = cmd
        this.pendingStartTime = new Date()
        this.outputBuffer = ''
        this.spinner.running(cmd, true)
        this.ptyProcess.write(`${cmd}\r`)
        if (savedInput) {
          this.inputBuffer = savedInput
          this.ptyProcess.write(savedInput)
        }
        setTimeout(() => this.processNextQuery(), 10)
      } else {
        const commandToRun = (securityCheck.normalizedCommand && securityCheck.normalizedCommand !== this.pendingCommand)
          ? securityCheck.normalizedCommand
          : this.pendingCommand
        this.pendingFixCommand = commandToRun
        this.pendingCommand = ''
        const label = commandToRun.length > 25 ? `${commandToRun.slice(0, 22)}...` : commandToRun
        const actionMsg = `Run: ${label} • Tab to accept • Ctrl+Enter to run`
        this.conversationLogger.logResponse(responseText || '', actionMsg)
        if (this.spinner.isChatMode()) {
          this.spinner.addChatResponse(responseText || '', actionMsg)
          this.isPromptMode = true
          this.isPersistentPromptMode = true
        } else if (wasBackgroundProcessing) {
          const statusMsg = responseText?.trim() ? `${responseText.trim()} (${actionMsg})` : actionMsg
          this.spinner.appendChatHistoryResponse(responseText || '', actionMsg)
          this.spinner.stop(undefined, 'green', '', 'Watching')
          this.spinner.say(statusMsg, { color: 'green', ttlMs: 10000 })
        } else {
          this.spinner.showResponse(responseText || '', actionMsg)
        }
        if (this.savedInput) {
          this.inputBuffer = this.savedInput
          this.ptyProcess.write(this.savedInput)
          this.savedInput = ''
        }
        setTimeout(() => this.processNextQuery(), 10)
      }
    } else {
      this.conversationLogger.logResponse(responseText || 'Done')
      if (this.spinner.isChatMode() || this.isPersistentPromptMode) {
        this.spinner.addChatResponse(responseText || 'Done')
        this.isPromptMode = true
        this.isPersistentPromptMode = true
      } else if (wasBackgroundProcessing) {
        const displayText = responseText?.trim() || 'Done'
        this.spinner.appendChatHistoryResponse(responseText || 'Done')
        this.spinner.stop(undefined, 'green', '', 'Watching')
        this.spinner.say(displayText, { color: 'green', ttlMs: 10000 })
      } else if (responseText && responseText.trim()) {
        this.spinner.showResponse(responseText)
      } else {
        this.spinner.idle(true)
      }
      if (this.savedInput) {
        this.inputBuffer = this.savedInput
        this.ptyProcess.write(this.savedInput)
        this.savedInput = ''
      }
      setTimeout(() => this.processNextQuery(), 10)
    }
  }

  private executeCommand(command: string) {
    const socketPath = this.socketPath
    if (socketPath) {
      const client = net.createConnection(socketPath, () => {
        client.write(JSON.stringify({
          type: 'command',
          command,
          token: this.ipcToken
        }))
        client.end()
      })
      client.on('error', () => {
        spawnSync(command, { shell: true, stdio: 'inherit' })
      })
    } else {
      spawnSync(command, { shell: true, stdio: 'inherit' })
    }
  }

  private cleanup() {
    if (this.isCleanedUp) return
    this.isCleanedUp = true

    if (this.cveStateWatcher) {
      this.cveStateWatcher.close()
      this.cveStateWatcher = null
    }

    if (this.unsubscribeResize) {
      this.unsubscribeResize()
      this.unsubscribeResize = undefined
    }

    if (this.unsubscribeData) {
      this.unsubscribeData()
      this.unsubscribeData = undefined
    }

    if (!this.managed) {
      try {
        if (this.transport.isTTY) {
          const managedCleanup = this.scrollMode === 'managed' ? `${MANAGED_MOUSE_DISABLE}\x1b[?1049l` : ''
          this.transport.write(`\x1b[?2004l\x1b[?1004l\x1b[?2031l\x1b[=0u\x1b[<u\x1b[<2u\x1b[>4;0m${managedCleanup}`)
        }
        if (this.transport.isInputTTY) {
          this.transport.setRawMode(this.wasRaw)
          this.transport.pauseInput()
        }
      } catch {
        // ignore
      }

      process.off('exit', this.exitHandler)
      process.off('SIGINT', this.signalHandler)
      process.off('SIGTERM', this.signalHandler)
      process.off('SIGHUP', this.signalHandler)
      process.off('SIGQUIT', this.signalHandler)
    }

    this.lastSerializedScreen = serializeTerminalBuffer(this.terminal)
    this.persistSessionState(true)

    if (this.isPromptMode) {
      this.cancelPromptMode()
    }
    if (this.isActive) {
      this.spinner.hide()
    } else {
      this.spinner.pause()
    }

    this.clearOverlayBackgroundRepaintTimer()
    this.clearNativeScrollbackFlush()
    if (this.restoredCommandTimer) {
      clearTimeout(this.restoredCommandTimer)
      this.restoredCommandTimer = null
    }
    if (this.checkpointTimer) {
      clearInterval(this.checkpointTimer)
      this.checkpointTimer = null
    }
    if (this.dirtyPersistTimer) {
      clearTimeout(this.dirtyPersistTimer)
      this.dirtyPersistTimer = null
    }
    if (this.agyFollowUpTimer) {
      clearTimeout(this.agyFollowUpTimer)
      this.agyFollowUpTimer = null
    }
    if (this.responseDeliveryTimer) {
      clearTimeout(this.responseDeliveryTimer)
      this.responseDeliveryTimer = null
    }
    if (this.ipcServer) {
      this.ipcServer.close()
    }
    if (this.socketPath && existsSync(this.socketPath)) {
      unlinkSync(this.socketPath)
    }
    if (this.zshIntegrationDir && existsSync(this.zshIntegrationDir)) {
      rmSync(this.zshIntegrationDir, { recursive: true, force: true })
    }
    if (this.bashIntegrationDir && existsSync(this.bashIntegrationDir)) {
      rmSync(this.bashIntegrationDir, { recursive: true, force: true })
    }
    if (this.commandPollTimer) {
      clearInterval(this.commandPollTimer)
    }
    if (this.tabTitleTimer) {
      clearTimeout(this.tabTitleTimer)
      this.tabTitleTimer = null
    }
    if (this.routineScheduler) {
      this.routineScheduler.stop()
    }
    if (this.mcpServer) {
      this.mcpServer.close().catch(() => {})
      this.mcpServer = null
    }
    unregisterSession(this.sessionId)
  }
}
