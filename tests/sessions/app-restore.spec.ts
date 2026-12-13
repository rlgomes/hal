import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach
} from 'vitest'
import { execFileSync } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import * as pty from 'node-pty'

import {
  buildShellVimWrappers,
  clearStoredAgyConversationId,
  ensureVimHelperScript,
  extractAgyConversationIdFromArgs,
  findExistingVimSessionFile,
  getTabVimSessionPath,
  getVimHelperScriptContent,
  isValidConversationId,
  listAgyConversationsAsync,
  normalizeAppState,
  parseAgyConversationsOutput,
  quoteShellArg,
  readStoredAgyConversationId,
  resolveBuiltInAppRestoreCommand,
  selectAgyConversationForTab,
  splitCommandArgs,
  writeStoredAgyConversationId
} from '../../src/sessions/restore'

const CONV_A = '11111111-2222-3333-4444-555555555555'
const CONV_B = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
const CONV_C = '99999999-8888-7777-6666-555555555555'

describe('app restore adapters and helpers', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-app-restore-'))
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('quotes and splits shell arguments safely', () => {
    expect(quoteShellArg('')).toBe('\'\'')
    expect(quoteShellArg('--continue')).toBe('--continue')
    expect(quoteShellArg('my file.ts')).toBe('\'my file.ts\'')
    expect(quoteShellArg('it\'s.txt')).toBe('\'it\'\\\'\'s.txt\'')

    expect(splitCommandArgs('')).toEqual([])
    expect(splitCommandArgs('  --model   pro "hello world" \'single quoted\' escaped\\ arg ')).toEqual([
      '--model',
      'pro',
      'hello world',
      'single quoted',
      'escaped arg'
    ])
    expect(splitCommandArgs('"escaped \\"quote\\""')).toEqual(['escaped "quote"'])
  })

  it('validates conversation IDs and normalizes appState', () => {
    expect(isValidConversationId(CONV_A)).toBe(true)
    expect(isValidConversationId('not-a-uuid')).toBe(false)
    expect(isValidConversationId(123)).toBe(false)

    expect(normalizeAppState(null)).toBeUndefined()
    expect(normalizeAppState([])).toBeUndefined()
    expect(normalizeAppState({ vimSessionFile: '   ', agyConversationId: 'bad' })).toBeUndefined()
    expect(normalizeAppState({ vimSessionFile: ' /tmp/vim.session ', agyConversationId: ` ${CONV_A} ` })).toEqual({
      vimSessionFile: '/tmp/vim.session',
      agyConversationId: CONV_A
    })
  })

  it('extracts agy conversation IDs from CLI args and manages stored conversation files', () => {
    expect(extractAgyConversationIdFromArgs(['--conversation', CONV_A])).toBe(CONV_A)
    expect(extractAgyConversationIdFromArgs([`--conversation=${CONV_A}`])).toBe(CONV_A)
    expect(extractAgyConversationIdFromArgs(['-r', CONV_B])).toBe(CONV_B)
    expect(extractAgyConversationIdFromArgs(['--resume', CONV_B])).toBe(CONV_B)
    expect(extractAgyConversationIdFromArgs([`--resume=${CONV_B}`])).toBe(CONV_B)
    expect(extractAgyConversationIdFromArgs(['-r', 'invalid', '--conversation', CONV_A])).toBe(CONV_A)
    expect(extractAgyConversationIdFromArgs(['--', '--conversation', CONV_A])).toBeUndefined()
    expect(extractAgyConversationIdFromArgs(['--model', 'pro'])).toBeUndefined()

    const stateDir = path.join(tmpDir, 'apps')
    expect(readStoredAgyConversationId(undefined)).toBeUndefined()
    expect(readStoredAgyConversationId(stateDir)).toBeUndefined()

    writeStoredAgyConversationId(stateDir, 'invalid-id')
    expect(readStoredAgyConversationId(stateDir)).toBeUndefined()

    writeStoredAgyConversationId(stateDir, CONV_A)
    expect(readStoredAgyConversationId(stateDir)).toBe(CONV_A)

    clearStoredAgyConversationId(undefined)
    clearStoredAgyConversationId(stateDir)
    expect(readStoredAgyConversationId(stateDir)).toBeUndefined()
  })

  it('parses agy conversations list output and selects unclaimed per-tab conversations', () => {
    const sampleOutput = [
      'Saved conversations: 3 (total 10.0 MB)',
      '',
      'ID                                    SIZE      MODIFIED          STATUS  TITLE',
      `${CONV_A}  1.2 MB    2026-12-12 09:02  idle    Old Chat`,
      `${CONV_B}  2.5 MB    2026-12-12 16:10  active  First Tab Chat`,
      `${CONV_C}  3.1 MB    2026-12-12 17:07  active  Second Tab Chat`,
      '',
      'Showing 3 of 3 conversations.'
    ].join('\n')

    const entries = parseAgyConversationsOutput(sampleOutput)
    expect(entries).toEqual([
      { id: CONV_A, status: 'idle' },
      { id: CONV_B, status: 'active' },
      { id: CONV_C, status: 'active' }
    ])

    // Keeps currentId when still active and unclaimed
    expect(selectAgyConversationForTab(entries, {
      claimedIds: new Set(),
      currentId: CONV_B
    })).toBe(CONV_B)

    // Prefers newly active conversation after pre-launch snapshot
    expect(selectAgyConversationForTab(entries, {
      claimedIds: new Set(),
      previousIds: new Set([CONV_A, CONV_B])
    })).toBe(CONV_C)

    // Respects claimedIds from sibling tabs
    expect(selectAgyConversationForTab(entries, {
      claimedIds: new Set([CONV_C])
    })).toBe(CONV_B)

    // Falls back to newly created idle conversation when no active match exists
    const idleEntries = [
      { id: CONV_A, status: 'idle' },
      { id: CONV_B, status: 'idle' }
    ]
    expect(selectAgyConversationForTab(idleEntries, {
      claimedIds: new Set(),
      previousIds: new Set([CONV_A])
    })).toBe(CONV_B)

    // Preserves currentId if unclaimed and no active entries exist
    expect(selectAgyConversationForTab(idleEntries, {
      claimedIds: new Set(),
      currentId: CONV_A
    })).toBe(CONV_A)

    // Returns undefined when everything is claimed
    expect(selectAgyConversationForTab(idleEntries, {
      claimedIds: new Set([CONV_A, CONV_B])
    })).toBeUndefined()
  })

  it('resolves stateful restore commands for agy, claude, codex, and gemini idempotently', () => {
    // agy
    expect(resolveBuiltInAppRestoreCommand({ program: 'agy', args: '', rawCommand: 'agy' })).toBe('agy --continue')
    expect(resolveBuiltInAppRestoreCommand({ program: 'agy', args: '--model pro', rawCommand: 'agy --model pro' })).toBe('agy --model pro --continue')
    expect(resolveBuiltInAppRestoreCommand({ program: 'agy', args: '--continue', rawCommand: 'agy --continue' })).toBe('agy --continue')
    expect(resolveBuiltInAppRestoreCommand({ program: 'agy', args: `-r ${CONV_A}`, rawCommand: `agy -r ${CONV_A}` })).toBe(`agy --conversation ${CONV_A}`)
    expect(resolveBuiltInAppRestoreCommand({
      program: 'agy',
      args: '--continue --model pro',
      rawCommand: 'agy --continue --model pro',
      appState: { agyConversationId: CONV_B }
    })).toBe(`agy --model pro --conversation ${CONV_B}`)
    expect(resolveBuiltInAppRestoreCommand({
      program: 'agy',
      args: `--conversation=${CONV_A} -- --extra`,
      rawCommand: `agy --conversation=${CONV_A} -- --extra`,
      appState: { agyConversationId: CONV_B }
    })).toBe(`agy -- --extra --conversation ${CONV_B}`)
    expect(resolveBuiltInAppRestoreCommand({ program: 'agy', args: 'conversations list', rawCommand: 'agy conversations list' })).toBe('agy conversations list')
    expect(resolveBuiltInAppRestoreCommand({ program: 'agy', args: '--model pro conversations list', rawCommand: 'agy --model pro conversations list' })).toBe('agy --model pro conversations list')
    expect(resolveBuiltInAppRestoreCommand({ program: 'agy', args: '--model=pro unknown-subcmd', rawCommand: 'agy --model=pro unknown-subcmd' })).toBe('agy --model=pro unknown-subcmd')
    expect(resolveBuiltInAppRestoreCommand({ program: 'agy', args: '-p "hello"', rawCommand: 'agy -p "hello"' })).toBe('agy -p "hello"')
    expect(resolveBuiltInAppRestoreCommand({ program: 'agy', args: '--resume', rawCommand: 'agy --resume' })).toBe('agy --resume')

    // Stored agy conversation file in tabStateDir
    const agyStateDir = path.join(tmpDir, 'agy-state')
    writeStoredAgyConversationId(agyStateDir, CONV_C)
    expect(resolveBuiltInAppRestoreCommand({
      program: 'agy',
      args: '',
      rawCommand: 'agy',
      tabStateDir: agyStateDir
    })).toBe(`agy --conversation ${CONV_C}`)

    // claude
    expect(resolveBuiltInAppRestoreCommand({ program: 'claude', args: '', rawCommand: 'claude' })).toBe('claude --continue')
    expect(resolveBuiltInAppRestoreCommand({ program: 'claude', args: '--model sonnet', rawCommand: 'claude --model sonnet' })).toBe('claude --model sonnet --continue')
    expect(resolveBuiltInAppRestoreCommand({ program: 'claude', args: '--continue', rawCommand: 'claude --continue' })).toBe('claude --continue')
    expect(resolveBuiltInAppRestoreCommand({ program: 'claude', args: '--resume abc', rawCommand: 'claude --resume abc' })).toBe('claude --resume abc')
    expect(resolveBuiltInAppRestoreCommand({ program: 'claude', args: '-p "hi"', rawCommand: 'claude -p "hi"' })).toBe('claude -p "hi"')
    expect(resolveBuiltInAppRestoreCommand({ program: 'claude', args: '--print="hi"', rawCommand: 'claude --print="hi"' })).toBe('claude --print="hi"')
    expect(resolveBuiltInAppRestoreCommand({ program: 'claude', args: 'mcp list', rawCommand: 'claude mcp list' })).toBe('claude mcp list')
    expect(resolveBuiltInAppRestoreCommand({ program: 'claude', args: '-- --flag', rawCommand: 'claude -- --flag' })).toBe('claude --continue -- --flag')

    // codex
    expect(resolveBuiltInAppRestoreCommand({ program: 'codex', args: '', rawCommand: 'codex' })).toBe('codex resume --last')
    expect(resolveBuiltInAppRestoreCommand({ program: 'codex', args: '--model o3', rawCommand: 'codex --model o3' })).toBe('codex resume --last --model o3')
    expect(resolveBuiltInAppRestoreCommand({ program: 'codex', args: '-p work', rawCommand: 'codex -p work' })).toBe('codex resume --last -p work')
    expect(resolveBuiltInAppRestoreCommand({ program: 'codex', args: 'resume --last', rawCommand: 'codex resume --last' })).toBe('codex resume --last')
    expect(resolveBuiltInAppRestoreCommand({ program: 'codex', args: 'exec "test"', rawCommand: 'codex exec "test"' })).toBe('codex exec "test"')
    expect(resolveBuiltInAppRestoreCommand({ program: 'codex', args: '--help', rawCommand: 'codex --help' })).toBe('codex --help')

    // gemini
    expect(resolveBuiltInAppRestoreCommand({ program: 'gemini', args: '', rawCommand: 'gemini' })).toBe('gemini --resume')
    expect(resolveBuiltInAppRestoreCommand({ program: 'gemini', args: '-m pro', rawCommand: 'gemini -m pro' })).toBe('gemini -m pro --resume')
    expect(resolveBuiltInAppRestoreCommand({ program: 'gemini', args: '-r', rawCommand: 'gemini -r' })).toBe('gemini -r')
    expect(resolveBuiltInAppRestoreCommand({ program: 'gemini', args: '-p "hi"', rawCommand: 'gemini -p "hi"' })).toBe('gemini -p "hi"')
    expect(resolveBuiltInAppRestoreCommand({ program: 'gemini', args: 'mcp list', rawCommand: 'gemini mcp list' })).toBe('gemini mcp list')

    // unknown program returns null
    expect(resolveBuiltInAppRestoreCommand({ program: 'ssh', args: 'prod', rawCommand: 'ssh prod' })).toBeNull()
  })

  it('resolves vim/nvim restore commands with session files and swap flags', () => {
    const stateDir = path.join(tmpDir, 'vim-state')
    fs.mkdirSync(stateDir, { recursive: true })
    const sessionPath = getTabVimSessionPath(stateDir)!

    expect(getTabVimSessionPath(undefined)).toBeUndefined()
    expect(findExistingVimSessionFile(stateDir)).toBeUndefined()

    // Falls back to raw command when no session file exists
    expect(resolveBuiltInAppRestoreCommand({
      program: 'vim',
      args: 'notes.md',
      rawCommand: 'vim notes.md',
      tabStateDir: stateDir
    })).toBe('vim notes.md')

    // Empty session file is ignored
    fs.writeFileSync(sessionPath, '')
    expect(findExistingVimSessionFile(stateDir)).toBeUndefined()

    // Populated session file triggers stateful restore with swap recovery enabled by default
    fs.writeFileSync(sessionPath, 'edit notes.md\n')
    expect(findExistingVimSessionFile(stateDir)).toBe(sessionPath)
    expect(resolveBuiltInAppRestoreCommand({
      program: 'vim',
      args: 'notes.md',
      rawCommand: 'vim notes.md',
      tabStateDir: stateDir
    })).toBe(`HAL_VIM_RESTORING=1 HAL_VIM_RESTORE_SWAP=1 vim -c 'silent! source ${sessionPath}'`)

    // Respects vimRestoreSwap: false and nvim
    expect(resolveBuiltInAppRestoreCommand({
      program: 'nvim',
      args: 'app.ts',
      rawCommand: 'nvim app.ts',
      tabStateDir: stateDir,
      vimRestoreSwap: false
    })).toBe(`HAL_VIM_RESTORING=1 HAL_VIM_RESTORE_SWAP=0 nvim -c 'silent! source ${sessionPath}'`)

    // Escapes paths with spaces safely using fnameescape
    const spacedDir = path.join(tmpDir, 'dir with spaces')
    fs.mkdirSync(spacedDir, { recursive: true })
    const spacedSession = path.join(spacedDir, 'vim.session')
    fs.writeFileSync(spacedSession, 'edit notes.md\n')
    expect(resolveBuiltInAppRestoreCommand({
      program: 'vim',
      args: 'notes.md',
      rawCommand: 'vim notes.md',
      appState: { vimSessionFile: spacedSession }
    })).toContain('fnameescape(')

    // Leaves non-interactive vim invocations untouched
    expect(resolveBuiltInAppRestoreCommand({
      program: 'vim',
      args: '--version',
      rawCommand: 'vim --version',
      tabStateDir: stateDir
    })).toBe('vim --version')
  })

  it('writes idempotent vim helper script and builds shell wrappers', () => {
    const helperPath = ensureVimHelperScript(tmpDir)
    const content = getVimHelperScriptContent()
    const wrappers = buildShellVimWrappers()

    expect(fs.existsSync(helperPath)).toBe(true)
    expect(fs.readFileSync(helperPath, 'utf-8')).toBe(content)
    expect(content).toContain('let s:hal_ready = 0')
    expect(content).toContain('!s:hal_ready || exists(\'g:SessionLoad\')')
    expect(content).toContain('set sessionoptions+=blank,buffers,curdir,folds,help,tabpages,winsize')
    expect(content).toContain('if v:dying > 0')
    // Second call is idempotent
    expect(ensureVimHelperScript(tmpDir)).toBe(helperPath)
    // Rewrites if content drifted
    fs.writeFileSync(helperPath, 'stale')
    expect(ensureVimHelperScript(tmpDir)).toBe(helperPath)
    expect(fs.readFileSync(helperPath, 'utf-8')).toBe(content)

    expect(wrappers).toContain('vim() { __hal_wrap_vim vim "$@"; }')
    expect(wrappers).toContain('nvim() { __hal_wrap_vim nvim "$@"; }')
    expect(wrappers).toContain('HAL_VIM_HELPER')
  })

  it('preserves and restores vim splits and tabs across SIGHUP without startup clobbering', async () => {
    const stateDir = path.join(tmpDir, 'vim-e2e-state')
    const helperPath = ensureVimHelperScript(tmpDir)
    const sessionPath = getTabVimSessionPath(stateDir)!
    const fileA = path.join(tmpDir, 'alpha.txt')
    const fileB = path.join(tmpDir, 'beta.txt')
    const fileC = path.join(tmpDir, 'gamma.txt')
    const reportPath = path.join(tmpDir, 'restore-report.txt')
    let vimAvailable = true
    let reportLines: string[] = []
    let vimPty: pty.IPty

    try {
      execFileSync('vim', ['--version'], { stdio: 'ignore' })
    } catch {
      vimAvailable = false
    }
    if (!vimAvailable) {
      return
    }

    fs.mkdirSync(stateDir, { recursive: true })
    fs.writeFileSync(fileA, 'alpha line 1\nalpha line 2\n')
    fs.writeFileSync(fileB, 'beta line 1\nbeta line 2\n')
    fs.writeFileSync(fileC, 'gamma line 1\ngamma line 2\n')

    // Launch Vim in a real PTY with 2 splits in tab 1 and a 2nd tab, then terminate with SIGHUP
    vimPty = pty.spawn('vim', [
      '-Nu', 'NONE',
      '--cmd', 'execute "source " . fnameescape($HAL_VIM_HELPER)',
      '-c', `edit ${fileA}`,
      '-c', `vsplit ${fileB}`,
      '-c', `tabnew ${fileC}`,
      '-c', 'tabfirst'
    ], {
      name: 'xterm-256color',
      cols: 100,
      rows: 30,
      cwd: tmpDir,
      env: {
        ...process.env,
        HAL_TAB_STATE_DIR: stateDir,
        HAL_VIM_HELPER: helperPath,
        HAL_VIM_SESSION_INTERVAL: '15'
      }
    })

    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 5000
      const poll = setInterval(() => {
        if (fs.existsSync(sessionPath) && fs.statSync(sessionPath).size > 0) {
          clearInterval(poll)
          resolve()
        } else if (Date.now() > deadline) {
          clearInterval(poll)
          reject(new Error('Timed out waiting for vim.session to be created'))
        }
      }, 50)
    })

    await new Promise<void>((resolve) => {
      vimPty.onExit(() => resolve())
      vimPty.kill('SIGHUP')
    })

    // SIGHUP (v:dying > 0) must keep vim.session intact rather than deleting it
    expect(fs.existsSync(sessionPath)).toBe(true)
    expect(fs.statSync(sessionPath).size).toBeGreaterThan(0)

    // Restore Vim via the same --cmd helper + -c silent! source flow Hal uses
    execFileSync('vim', [
      '-Nu', 'NONE',
      '--not-a-term',
      '--cmd', 'execute "source " . fnameescape($HAL_VIM_HELPER)',
      '-c', `silent! source ${sessionPath}`,
      '-c', `call writefile([string(tabpagenr('$')), string(winnr('$')), join(map(range(1, winnr('$')), 'fnamemodify(bufname(winbufnr(v:val)), ":t")'), ','), fnamemodify(bufname(tabpagebuflist(2)[0]), ':t')], '${reportPath}')`,
      '-c', 'qa!'
    ], {
      cwd: tmpDir,
      stdio: 'ignore',
      env: {
        ...process.env,
        HAL_TAB_STATE_DIR: stateDir,
        HAL_VIM_HELPER: helperPath,
        HAL_VIM_RESTORING: '1',
        HAL_VIM_RESTORE_SWAP: '1'
      }
    })

    reportLines = fs.readFileSync(reportPath, 'utf-8').trim().split(/\r?\n/)
    expect(reportLines[0]).toBe('2')
    expect(reportLines[1]).toBe('2')
    expect(reportLines[2].split(',').sort()).toEqual(['alpha.txt', 'beta.txt'])
    expect(reportLines[3]).toBe('gamma.txt')

    // Clean user quit (:qa!, v:dying == 0) deletes vim.session
    expect(fs.existsSync(sessionPath)).toBe(false)
  })

  it('handles listAgyConversationsAsync gracefully even if agy fails', async () => {
    const origPath = process.env.PATH
    process.env.PATH = tmpDir
    try {
      const result = await listAgyConversationsAsync(500)
      expect(result).toEqual([])
    } finally {
      process.env.PATH = origPath
    }
  })
})
