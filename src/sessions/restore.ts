import { execFile } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

import { getHalDir } from '../config'

const SAFE_ARG_REGEX = /^[a-zA-Z0-9_./:@%+=,-]+$/
const UUID_REGEX = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
const AGY_LIST_LINE_REGEX = /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\s+\S+(?:\s+\S+)?\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s+(\S+)/

const NON_INTERACTIVE_CLI_FLAGS = new Set([
  '-h',
  '--help',
  '-v',
  '-V',
  '--version'
])

const NON_INTERACTIVE_PROMPT_FLAGS = new Set([
  '-p',
  '--print',
  '--prompt',
  '--list-sessions'
])

const VIM_NON_INTERACTIVE_FLAGS = new Set([
  '-h',
  '--help',
  '--version',
  '-e',
  '-E',
  '-s',
  '-es',
  '-Es',
  '-'
])

const VIM_SESSION_FILENAME = 'vim.session'
const AGY_CONVERSATION_FILENAME = 'agy.conversation'
const CLAUDE_SESSION_FILENAME = 'claude.session'

export interface SavedTabAppState {
  vimSessionFile?: string
  agyConversationId?: string
  claudeSessionId?: string
}

export interface AppRestoreContext {
  program: string
  args: string
  rawCommand: string
  tabStateDir?: string
  appState?: SavedTabAppState
  vimRestoreSwap?: boolean
}

export interface AgyConversationEntry {
  id: string
  status: string
}

export interface AgyConversationSelectionOptions {
  claimedIds: Set<string>
  previousIds?: Set<string>
  currentId?: string
}

export interface ClaudeSessionEntry {
  id: string
  mtimeMs: number
}

export interface ClaudeSessionSelectionOptions {
  claimedIds: Set<string>
  previousIds?: Set<string>
  currentId?: string
}

export type AgyListRunner = () => Promise<AgyConversationEntry[]>

export function quoteShellArg(arg: string): string {
  if (!arg) return '\'\''
  return SAFE_ARG_REGEX.test(arg) ? arg : `'${arg.replace(/'/g, '\'\\\'\'')}'`
}

export function splitCommandArgs(args: string): string[] {
  const tokens: string[] = []
  let i = 0
  let current = ''
  let quote: '\'' | '"' | null = null
  let hasToken = false

  while (i < args.length) {
    const ch = args[i]
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < args.length) {
        current += args[i + 1]
        i += 2
        continue
      }
      if (ch === quote) {
        quote = null
        i++
        continue
      }
      current += ch
      i++
      continue
    }

    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current)
        current = ''
        hasToken = false
      }
      i++
      continue
    }

    hasToken = true
    if (ch === '\'' || ch === '"') {
      quote = ch
      i++
    } else if (ch === '\\' && i + 1 < args.length) {
      current += args[i + 1]
      i += 2
    } else {
      current += ch
      i++
    }
  }

  if (hasToken) {
    tokens.push(current)
  }

  return tokens
}

export function isValidConversationId(id: unknown): id is string {
  return typeof id === 'string' && UUID_REGEX.test(id.trim())
}

export function normalizeAppState(raw: unknown): SavedTabAppState | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined
  }
  const obj = raw as Record<string, unknown>
  const vimSessionFile = typeof obj.vimSessionFile === 'string' && obj.vimSessionFile.trim()
    ? obj.vimSessionFile.trim()
    : undefined
  const agyConversationId = isValidConversationId(obj.agyConversationId)
    ? obj.agyConversationId.trim()
    : undefined
  const claudeSessionId = isValidConversationId(obj.claudeSessionId)
    ? obj.claudeSessionId.trim()
    : undefined

  if (!vimSessionFile && !agyConversationId && !claudeSessionId) {
    return undefined
  }

  return {
    ...(vimSessionFile ? { vimSessionFile } : {}),
    ...(agyConversationId ? { agyConversationId } : {}),
    ...(claudeSessionId ? { claudeSessionId } : {})
  }
}

function isInteractiveCliInvocation(
  tokens: string[],
  extraNonInteractiveFlags?: Set<string>
): boolean {
  let canBeFlagValue = false

  for (const tok of tokens) {
    if (tok === '--') break
    const eqIndex = tok.indexOf('=')
    const flagName = eqIndex > 0 ? tok.slice(0, eqIndex) : tok
    if (NON_INTERACTIVE_CLI_FLAGS.has(flagName) || extraNonInteractiveFlags?.has(flagName)) {
      return false
    }
    if (tok.startsWith('-')) {
      canBeFlagValue = eqIndex === -1
      continue
    }
    if (!canBeFlagValue) {
      return false
    }
    canBeFlagValue = false
  }

  return true
}

function stripFlagsFromTokens(
  tokens: string[],
  booleanFlags: Set<string>,
  valueFlags: Set<string>
): string[] {
  const kept: string[] = []
  let i = 0

  while (i < tokens.length) {
    const tok = tokens[i]
    if (tok === '--') {
      kept.push(...tokens.slice(i))
      break
    }
    if (booleanFlags.has(tok)) {
      i++
      continue
    }
    if (valueFlags.has(tok)) {
      i += 2
      continue
    }
    const eqIndex = tok.indexOf('=')
    if (eqIndex > 0 && valueFlags.has(tok.slice(0, eqIndex))) {
      i++
      continue
    }
    kept.push(tok)
    i++
  }

  return kept
}

function appendFlagBeforeDoubleDash(rawCommand: string, flagTokens: string[]): string {
  const formattedFlags = flagTokens.map(quoteShellArg).join(' ')
  const dashIndex = rawCommand.indexOf(' -- ')

  if (dashIndex !== -1) {
    return `${rawCommand.slice(0, dashIndex)} ${formattedFlags}${rawCommand.slice(dashIndex)}`
  }
  return `${rawCommand} ${formattedFlags}`
}

export function extractAgyConversationIdFromArgs(tokens: string[]): string | undefined {
  let i = 0

  while (i < tokens.length) {
    const tok = tokens[i]
    if (tok === '--') break
    if ((tok === '--conversation' || tok === '--resume' || tok === '-r') && i + 1 < tokens.length) {
      const candidate = tokens[i + 1].trim()
      if (isValidConversationId(candidate)) {
        return candidate
      }
      i += 2
      continue
    }
    if (tok.startsWith('--conversation=')) {
      const candidate = tok.slice('--conversation='.length).trim()
      if (isValidConversationId(candidate)) {
        return candidate
      }
    }
    if (tok.startsWith('--resume=')) {
      const candidate = tok.slice('--resume='.length).trim()
      if (isValidConversationId(candidate)) {
        return candidate
      }
    }
    i++
  }

  return undefined
}

function hasAnyFlag(tokens: string[], flags: Set<string>, prefixFlags: string[] = []): boolean {
  for (const tok of tokens) {
    if (tok === '--') break
    if (flags.has(tok)) return true
    if (prefixFlags.some(prefix => tok.startsWith(prefix))) return true
  }
  return false
}

export function readStoredAgyConversationId(tabStateDir?: string): string | undefined {
  if (!tabStateDir) return undefined
  const filePath = path.join(tabStateDir, AGY_CONVERSATION_FILENAME)
  if (!fs.existsSync(filePath)) return undefined
  const content = fs.readFileSync(filePath, 'utf-8').trim()
  return isValidConversationId(content) ? content : undefined
}

export function writeStoredAgyConversationId(tabStateDir: string, conversationId: string): void {
  const filePath = path.join(tabStateDir, AGY_CONVERSATION_FILENAME)
  const tmpPath = `${filePath}.tmp.${process.pid}`

  if (!isValidConversationId(conversationId)) return
  fs.mkdirSync(tabStateDir, { recursive: true, mode: 0o700 })
  fs.writeFileSync(tmpPath, conversationId.trim(), { encoding: 'utf-8', mode: 0o600 })
  fs.renameSync(tmpPath, filePath)
}

export function clearStoredAgyConversationId(tabStateDir?: string): void {
  if (!tabStateDir) return
  const filePath = path.join(tabStateDir, AGY_CONVERSATION_FILENAME)
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath)
  }
}

export function parseAgyConversationsOutput(output: string): AgyConversationEntry[] {
  const entries: AgyConversationEntry[] = []
  const lines = output.split(/\r?\n/)

  for (const line of lines) {
    const trimmed = line.trim()
    const match = trimmed.match(AGY_LIST_LINE_REGEX)
    if (match) {
      entries.push({
        id: match[1],
        status: match[2].toLowerCase()
      })
    }
  }

  return entries
}

export function selectAgyConversationForTab(
  entries: AgyConversationEntry[],
  options: AgyConversationSelectionOptions
): string | undefined {
  const { claimedIds, previousIds, currentId } = options
  const unclaimedActive = entries.filter(
    entry => (entry.status === 'active' || entry.status === 'running') && !claimedIds.has(entry.id)
  )
  let newlyActive: AgyConversationEntry[] = []
  let newlyCreated: AgyConversationEntry[] = []

  if (currentId && unclaimedActive.some(entry => entry.id === currentId)) {
    return currentId
  }

  if (previousIds) {
    newlyActive = unclaimedActive.filter(entry => !previousIds.has(entry.id))
    if (newlyActive.length > 0) {
      return newlyActive[newlyActive.length - 1].id
    }
  }

  if (unclaimedActive.length > 0) {
    return unclaimedActive[unclaimedActive.length - 1].id
  }

  if (previousIds) {
    newlyCreated = entries.filter(entry => !previousIds.has(entry.id) && !claimedIds.has(entry.id))
    if (newlyCreated.length > 0) {
      return newlyCreated[newlyCreated.length - 1].id
    }
  }

  if (currentId && !claimedIds.has(currentId)) {
    return currentId
  }

  return undefined
}

export function listAgyConversationsAsync(timeoutMs = 2000): Promise<AgyConversationEntry[]> {
  return new Promise((resolve) => {
    execFile(
      'agy',
      ['conversations', 'list', '--limit', '0', '--sort', 'age'],
      { encoding: 'utf-8', timeout: timeoutMs },
      (err, stdout) => {
        if (err || !stdout) {
          resolve([])
          return
        }
        resolve(parseAgyConversationsOutput(stdout))
      }
    )
  })
}

function resolveAgyRestoreCommand(ctx: AppRestoreContext): string {
  const tokens = splitCommandArgs(ctx.args)
  const storedId = ctx.appState?.agyConversationId ?? readStoredAgyConversationId(ctx.tabStateDir)
  const explicitId = extractAgyConversationIdFromArgs(tokens)
  const targetId = storedId ?? explicitId
  let cleanedTokens: string[] = []

  if (!isInteractiveCliInvocation(tokens, NON_INTERACTIVE_PROMPT_FLAGS)) {
    return ctx.rawCommand
  }

  if (targetId) {
    cleanedTokens = stripFlagsFromTokens(
      tokens,
      new Set(['-c', '--continue']),
      new Set(['-r', '--resume', '--conversation'])
    )
    const rebuiltArgs = [...cleanedTokens, '--conversation', targetId].map(quoteShellArg).join(' ')
    return `agy ${rebuiltArgs}`
  }

  if (hasAnyFlag(tokens, new Set(['-c', '--continue', '-r', '--resume', '--conversation']), ['--conversation=', '--resume='])) {
    return ctx.rawCommand
  }

  return appendFlagBeforeDoubleDash(ctx.rawCommand, ['--continue'])
}

export function encodeClaudeProjectDir(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9-]/g, '-')
}

export function extractClaudeSessionIdFromArgs(tokens: string[]): string | undefined {
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    if (tok === '--') break
    if ((tok === '-r' || tok === '--resume' || tok === '--session-id') && i + 1 < tokens.length) {
      const candidate = tokens[i + 1]
      if (isValidConversationId(candidate)) {
        return candidate.trim()
      }
      i++
      continue
    }
    if (tok.startsWith('--resume=')) {
      const candidate = tok.slice('--resume='.length)
      if (isValidConversationId(candidate)) {
        return candidate.trim()
      }
    }
    if (tok.startsWith('--session-id=')) {
      const candidate = tok.slice('--session-id='.length)
      if (isValidConversationId(candidate)) {
        return candidate.trim()
      }
    }
  }
  return undefined
}

export function readStoredClaudeSessionId(tabStateDir?: string): string | undefined {
  if (!tabStateDir) return undefined
  const filePath = path.join(tabStateDir, CLAUDE_SESSION_FILENAME)
  if (!fs.existsSync(filePath)) return undefined
  const content = fs.readFileSync(filePath, 'utf-8').trim()
  return isValidConversationId(content) ? content : undefined
}

export function writeStoredClaudeSessionId(tabStateDir: string, sessionId: string): void {
  const filePath = path.join(tabStateDir, CLAUDE_SESSION_FILENAME)
  const tmpPath = `${filePath}.tmp.${process.pid}`

  if (!isValidConversationId(sessionId)) return
  fs.mkdirSync(tabStateDir, { recursive: true, mode: 0o700 })
  fs.writeFileSync(tmpPath, sessionId.trim(), { encoding: 'utf-8', mode: 0o600 })
  fs.renameSync(tmpPath, filePath)
}

export function clearStoredClaudeSessionId(tabStateDir?: string): void {
  if (!tabStateDir) return
  const filePath = path.join(tabStateDir, CLAUDE_SESSION_FILENAME)
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath)
  }
}

export function listClaudeSessionsForCwd(
  cwd: string,
  claudeDir = path.join(os.homedir(), '.claude')
): ClaudeSessionEntry[] {
  const projectDir = path.join(claudeDir, 'projects', encodeClaudeProjectDir(cwd))
  if (!fs.existsSync(projectDir)) return []

  const entries: ClaudeSessionEntry[] = []
  for (const name of fs.readdirSync(projectDir)) {
    if (!name.endsWith('.jsonl')) continue
    const id = name.slice(0, -'.jsonl'.length)
    if (!isValidConversationId(id)) continue
    const stat = fs.statSync(path.join(projectDir, name))
    entries.push({ id, mtimeMs: stat.mtimeMs })
  }

  return entries.sort((a, b) => a.mtimeMs - b.mtimeMs)
}

export function selectClaudeSessionForTab(
  entries: ClaudeSessionEntry[],
  options: ClaudeSessionSelectionOptions
): string | undefined {
  const { claimedIds, previousIds, currentId } = options
  const unclaimed = entries.filter(entry => !claimedIds.has(entry.id))

  if (previousIds) {
    const newlyCreated = unclaimed.filter(entry => !previousIds.has(entry.id))
    if (newlyCreated.length > 0) {
      return newlyCreated[newlyCreated.length - 1].id
    }
  }

  if (currentId && !claimedIds.has(currentId)) {
    return currentId
  }

  if (unclaimed.length > 0) {
    return unclaimed[unclaimed.length - 1].id
  }

  return undefined
}

function resolveClaudeRestoreCommand(ctx: AppRestoreContext): string {
  const tokens = splitCommandArgs(ctx.args)
  const storedId = ctx.appState?.claudeSessionId ?? readStoredClaudeSessionId(ctx.tabStateDir)
  const explicitId = extractClaudeSessionIdFromArgs(tokens)
  const targetId = storedId ?? explicitId

  if (!isInteractiveCliInvocation(tokens, NON_INTERACTIVE_PROMPT_FLAGS)) {
    return ctx.rawCommand
  }

  if (targetId) {
    const cleanedTokens = stripFlagsFromTokens(
      tokens,
      new Set(['-c', '--continue']),
      new Set(['-r', '--resume', '--session-id'])
    )
    const rebuiltArgs = [...cleanedTokens, '--resume', targetId].map(quoteShellArg).join(' ')
    return `claude ${rebuiltArgs}`
  }

  if (hasAnyFlag(tokens, new Set(['-c', '--continue', '-r', '--resume']), ['--resume='])) {
    return ctx.rawCommand
  }

  return appendFlagBeforeDoubleDash(ctx.rawCommand, ['--continue'])
}

function resolveCodexRestoreCommand(ctx: AppRestoreContext): string {
  const tokens = splitCommandArgs(ctx.args)

  if (!isInteractiveCliInvocation(tokens)) {
    return ctx.rawCommand
  }

  if (tokens.length === 0) {
    return 'codex resume --last'
  }
  return `codex resume --last ${tokens.map(quoteShellArg).join(' ')}`
}

function resolveGeminiRestoreCommand(ctx: AppRestoreContext): string {
  const tokens = splitCommandArgs(ctx.args)

  if (!isInteractiveCliInvocation(tokens, NON_INTERACTIVE_PROMPT_FLAGS)) {
    return ctx.rawCommand
  }

  if (hasAnyFlag(tokens, new Set(['-r', '--resume']), ['--resume='])) {
    return ctx.rawCommand
  }

  return appendFlagBeforeDoubleDash(ctx.rawCommand, ['--resume'])
}

export function getTabVimSessionPath(tabStateDir?: string): string | undefined {
  if (!tabStateDir) return undefined
  return path.join(tabStateDir, VIM_SESSION_FILENAME)
}

export function findExistingVimSessionFile(tabStateDir?: string, appState?: SavedTabAppState): string | undefined {
  const candidates = [
    appState?.vimSessionFile,
    getTabVimSessionPath(tabStateDir)
  ].filter((candidate): candidate is string => Boolean(candidate))

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      const stat = fs.statSync(candidate)
      if (stat.isFile() && stat.size > 0) {
        return candidate
      }
    }
  }

  return undefined
}

function formatVimSourceCommand(sessionFile: string): string {
  if (/[\s\\#%']/.test(sessionFile)) {
    const escaped = sessionFile.replace(/'/g, '\'\'')
    return `silent! execute 'source ' . fnameescape('${escaped}')`
  }
  return `silent! source ${sessionFile}`
}

function resolveVimRestoreCommand(ctx: AppRestoreContext): string {
  const tokens = splitCommandArgs(ctx.args)
  const sessionFile = findExistingVimSessionFile(ctx.tabStateDir, ctx.appState)
  const restoreSwapFlag = ctx.vimRestoreSwap === false ? '0' : '1'

  if (hasAnyFlag(tokens, VIM_NON_INTERACTIVE_FLAGS)) {
    return ctx.rawCommand
  }

  if (!sessionFile) {
    return ctx.rawCommand
  }

  return `HAL_VIM_RESTORING=1 HAL_VIM_RESTORE_SWAP=${restoreSwapFlag} ${ctx.program} -c ${quoteShellArg(formatVimSourceCommand(sessionFile))}`
}

export function resolveBuiltInAppRestoreCommand(ctx: AppRestoreContext): string | null {
  switch (ctx.program) {
    case 'agy':
      return resolveAgyRestoreCommand(ctx)
    case 'claude':
      return resolveClaudeRestoreCommand(ctx)
    case 'codex':
      return resolveCodexRestoreCommand(ctx)
    case 'gemini':
      return resolveGeminiRestoreCommand(ctx)
    case 'vim':
    case 'nvim':
      return resolveVimRestoreCommand(ctx)
    default:
      return null
  }
}

export function getVimHelperScriptContent(): string {
  return [
    '" Hal managed Vim/Neovim session & swap autosave helper',
    'if empty($HAL_TAB_STATE_DIR) || !exists(\':mksession\')',
    '  finish',
    'endif',
    '',
    'let s:hal_state_dir = $HAL_TAB_STATE_DIR',
    'let s:hal_session_file = s:hal_state_dir . \'/vim.session\'',
    'let s:hal_swap_dir = s:hal_state_dir . \'/vim-swap\'',
    'let s:hal_recovered_swaps = []',
    'let s:hal_cleanup_scheduled = 0',
    'let s:hal_save_timer = -1',
    'let s:hal_ready = 0',
    '',
    'if !isdirectory(s:hal_swap_dir)',
    '  silent! call mkdir(s:hal_swap_dir, \'p\', 0700)',
    'endif',
    '',
    'function! s:HalEnsureSwapDir() abort',
    '  let l:entry = s:hal_swap_dir . \'//\'',
    '  if stridx(&directory, l:entry) != 0',
    '    let &directory = l:entry . \',\' . &directory',
    '  endif',
    'endfunction',
    '',
    'call s:HalEnsureSwapDir()',
    '',
    'function! s:HalSaveSession(...) abort',
    '  if !s:hal_ready || exists(\'g:SessionLoad\') || empty(s:hal_state_dir) || !exists(\':mksession\')',
    '    return',
    '  endif',
    '  silent! call mkdir(s:hal_state_dir, \'p\', 0700)',
    '  silent! preserve',
    '  let l:tmp = s:hal_session_file . \'.tmp.\' . getpid()',
    '  let l:saved_ssop = &sessionoptions',
    '  try',
    '    set sessionoptions-=options',
    '    set sessionoptions+=blank,buffers,curdir,folds,help,tabpages,winsize',
    '    silent! execute \'mksession! \' . fnameescape(l:tmp)',
    '    if filereadable(l:tmp)',
    '      silent! call rename(l:tmp, s:hal_session_file)',
    '    endif',
    '  finally',
    '    let &sessionoptions = l:saved_ssop',
    '  endtry',
    'endfunction',
    '',
    'function! s:HalCleanupRecoveredSwaps(...) abort',
    '  let s:hal_cleanup_scheduled = 0',
    '  augroup HalSessionSwapRestore',
    '    autocmd!',
    '  augroup END',
    '  let $HAL_VIM_RESTORING = \'\'',
    '  for l:swp in s:hal_recovered_swaps',
    '    if !empty(l:swp) && filereadable(l:swp)',
    '      silent! call delete(l:swp)',
    '    endif',
    '  endfor',
    '  let s:hal_recovered_swaps = []',
    '  silent! preserve',
    '  call s:HalSaveSession()',
    'endfunction',
    '',
    'function! s:HalOnSwapExists() abort',
    '  if exists(\'v:swapname\') && stridx(v:swapname, s:hal_swap_dir) == 0',
    '    call add(s:hal_recovered_swaps, v:swapname)',
    '    let v:swapchoice = \'r\'',
    '    if has(\'timers\') && !s:hal_cleanup_scheduled',
    '      let s:hal_cleanup_scheduled = 1',
    '      call timer_start(150, function(\'s:HalCleanupRecoveredSwaps\'))',
    '    endif',
    '  endif',
    'endfunction',
    '',
    'function! s:HalStartTimer() abort',
    '  let l:interval_sec = str2nr(empty($HAL_VIM_SESSION_INTERVAL) ? \'15\' : $HAL_VIM_SESSION_INTERVAL)',
    '  if has(\'timers\') && l:interval_sec > 0 && s:hal_save_timer == -1',
    '    let s:hal_save_timer = timer_start(l:interval_sec * 1000, function(\'s:HalSaveSession\'), {\'repeat\': -1})',
    '  endif',
    'endfunction',
    '',
    'function! s:HalOnVimEnter() abort',
    '  let s:hal_ready = 1',
    '  if !s:hal_cleanup_scheduled',
    '    augroup HalSessionSwapRestore',
    '      autocmd!',
    '    augroup END',
    '    let $HAL_VIM_RESTORING = \'\'',
    '  endif',
    '  call s:HalEnsureSwapDir()',
    '  call s:HalStartTimer()',
    '  call s:HalSaveSession()',
    'endfunction',
    '',
    'function! s:HalOnVimLeave() abort',
    '  if has(\'timers\') && s:hal_save_timer != -1',
    '    silent! call timer_stop(s:hal_save_timer)',
    '    let s:hal_save_timer = -1',
    '  endif',
    '  if v:dying > 0',
    '    call s:HalSaveSession()',
    '    return',
    '  endif',
    '  if filereadable(s:hal_session_file)',
    '    silent! call delete(s:hal_session_file)',
    '  endif',
    'endfunction',
    '',
    'augroup HalSessionSwapRestore',
    '  autocmd!',
    '  if $HAL_VIM_RESTORING ==# \'1\' && $HAL_VIM_RESTORE_SWAP !=# \'0\'',
    '    autocmd SwapExists * call s:HalOnSwapExists()',
    '  endif',
    'augroup END',
    '',
    'augroup HalSessionRestore',
    '  autocmd!',
    '  autocmd VimEnter * call s:HalOnVimEnter()',
    '  autocmd BufWritePost,BufEnter,WinEnter,TabEnter,VimResized,FocusLost,CursorHold,CursorHoldI * call s:HalSaveSession()',
    '  if exists(\'##TabClosed\')',
    '    autocmd TabClosed * call s:HalSaveSession()',
    '  endif',
    '  if exists(\'##SigUSR1\')',
    '    autocmd SigUSR1 * call s:HalSaveSession()',
    '  endif',
    '  autocmd VimLeavePre * call s:HalOnVimLeave()',
    'augroup END',
    ''
  ].join('\n')
}

export function ensureVimHelperScript(halDir: string = getHalDir()): string {
  const runtimeDir = path.join(halDir, 'runtime')
  const helperPath = path.join(runtimeDir, 'hal_session.vim')
  const desiredContent = getVimHelperScriptContent()

  fs.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 })
  if (fs.existsSync(helperPath)) {
    const existing = fs.readFileSync(helperPath, 'utf-8')
    if (existing === desiredContent) {
      return helperPath
    }
  }
  const tmpPath = `${helperPath}.tmp.${process.pid}`
  fs.writeFileSync(tmpPath, desiredContent, { encoding: 'utf-8', mode: 0o600 })
  fs.renameSync(tmpPath, helperPath)
  return helperPath
}

export function buildShellVimWrappers(): string {
  return [
    '__hal_wrap_vim() {',
    '  local __hal_bin="$1"',
    '  shift',
    '  if [ -n "$HAL_TAB_STATE_DIR" ] && [ -n "$HAL_VIM_HELPER" ] && [ -f "$HAL_VIM_HELPER" ] && [ -t 0 ] && [ -t 1 ]; then',
    '    local __hal_skip=0',
    '    local __hal_arg',
    '    for __hal_arg in "$@"; do',
    '      case "$__hal_arg" in',
    '        -h|--help|--version|--clean|-u|-e|-E|-s|-es|-Es|-) __hal_skip=1; break ;;',
    '      esac',
    '    done',
    '    if [ "$__hal_skip" -eq 0 ]; then',
    '      command "$__hal_bin" --cmd \'execute "source " . fnameescape($HAL_VIM_HELPER)\' "$@"',
    '      return $?',
    '    fi',
    '  fi',
    '  command "$__hal_bin" "$@"',
    '}',
    'vim() { __hal_wrap_vim vim "$@"; }',
    'nvim() { __hal_wrap_vim nvim "$@"; }'
  ].join('\n')
}
