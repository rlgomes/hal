import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach
} from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {
  handleConfigSyncSlash,
  handleExtendedSlashCommand,
  SlashCommandContext,
  tokenizeSlashArgs
} from '../../src/shell/slash'
import { ShellHistory } from '../../src/shell/history'
import { appendHalMessage } from '../../src/shell/messages'
import { saveSession } from '../../src/sessions'
import * as sessionStoreModule from '../../src/sessions/store'
import * as cveModule from '../../src/cve'
import * as cveServiceModule from '../../src/cve/service'
import * as watchModule from '../../src/watch'
import * as watchServiceModule from '../../src/watch/service'
import * as remoteModule from '../../src/shell/remote'

describe('extended slash commands', () => {
  let tmpDir: string
  let configPath: string
  let prevHalConfig: string | undefined
  let prevMessagesLogPath: string | undefined
  let prompts: string[]
  let responses: string[]
  let sayCalls: Array<{ message: string; options?: unknown }>
  let ctx: SlashCommandContext

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-slash-spec-'))
    configPath = path.join(tmpDir, 'config.yaml')
    fs.writeFileSync(
      configPath,
      'shortcut: ctrl+space\nremotes:\n  prod:\n    host: user@prod.example.com\n    port: 2222\n',
      'utf-8'
    )
    prevHalConfig = process.env.HAL_CONFIG
    prevMessagesLogPath = process.env.HAL_MESSAGES_LOG_PATH
    process.env.HAL_CONFIG = tmpDir
    process.env.HAL_MESSAGES_LOG_PATH = path.join(tmpDir, 'messages.log')

    prompts = []
    responses = []
    sayCalls = []

    const history = new ShellHistory()
    ctx = {
      configPath,
      sessionId: 'test-session',
      getCwd: () => tmpDir,
      history,
      addChatPrompt: (p) => prompts.push(p),
      addChatResponse: (r) => responses.push(r),
      say: (message, options) => sayCalls.push({ message, options })
    }
  })

  afterEach(() => {
    if (prevHalConfig === undefined) {
      delete process.env.HAL_CONFIG
    } else {
      process.env.HAL_CONFIG = prevHalConfig
    }
    if (prevMessagesLogPath === undefined) {
      delete process.env.HAL_MESSAGES_LOG_PATH
    } else {
      process.env.HAL_MESSAGES_LOG_PATH = prevMessagesLogPath
    }
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('tokenizes slash command arguments with quotes and escapes', () => {
    expect(tokenizeSlashArgs('/recipes add greet "echo \\"hi\\"" -d \'Say hi\''))
      .toEqual(['/recipes', 'add', 'greet', 'echo "hi"', '-d', 'Say hi'])
  })

  it('ignores non-slash or unknown slash commands', () => {
    expect(handleExtendedSlashCommand('hello world', ctx)).toBe(false)
    expect(handleExtendedSlashCommand('/unknowncmd', ctx)).toBe(false)
    expect(prompts).toEqual([])
  })

  it('handles /history view, older-than, and clear', () => {
    ctx.history.logCommandHistory({
      timestamp: new Date().toISOString(),
      input: 'ls -la',
      output: 'file1',
      exitCode: 0,
      cwd: tmpDir
    })
    expect(handleExtendedSlashCommand('/history 5', ctx)).toBe(true)
    expect(responses[0]).toContain('ls -la')

    expect(handleExtendedSlashCommand('/history clear --older-than 365', ctx)).toBe(true)
    expect(responses[1]).toContain('No command history files found')

    expect(handleExtendedSlashCommand('/history clear --all', ctx)).toBe(true)
    expect(responses[2]).toContain('Cleared command history')

    expect(handleExtendedSlashCommand('/history', ctx)).toBe(true)
    expect(responses[3]).toContain('No command history recorded for today.')
  })

  it('handles /messages view, older-than, and clear', () => {
    expect(handleExtendedSlashCommand('/messages', ctx)).toBe(true)
    expect(responses[0]).toContain('No Hal messages recorded')

    appendHalMessage({
      timestamp: new Date().toISOString(),
      kind: 'state',
      status: 'ready',
      message: 'Watch alert',
      source: 'watch'
    })
    expect(handleExtendedSlashCommand('/messages -n 5 -k state', ctx)).toBe(true)
    expect(responses[1]).toContain('[ready] Watch alert (watch)')

    expect(handleExtendedSlashCommand('/messages clear --older-than 24', ctx)).toBe(true)
    expect(responses[2]).toContain('Cleared 0 message(s)')

    expect(handleExtendedSlashCommand('/messages clear', ctx)).toBe(true)
    expect(responses[3]).toContain('Cleared 1 message(s)')
  })

  it('handles /allow and /block commands', () => {
    expect(handleExtendedSlashCommand('/allow list', ctx)).toBe(true)
    expect(responses[0]).toContain('No custom auto-run commands')

    expect(handleExtendedSlashCommand('/allow git status', ctx)).toBe(true)
    expect(handleExtendedSlashCommand('/allow list', ctx)).toBe(true)
    expect(responses[2]).toContain('git status')
    expect(handleExtendedSlashCommand('/allow remove git status', ctx)).toBe(true)
    expect(handleExtendedSlashCommand('/allow -r "git status"', ctx)).toBe(true)

    expect(handleExtendedSlashCommand('/block --list', ctx)).toBe(true)
    expect(responses[5]).toContain('No blocked commands configured')

    expect(handleExtendedSlashCommand('/block rm -rf /', ctx)).toBe(true)
    expect(responses[6]).toContain('Added')
    expect(handleExtendedSlashCommand('/block --list', ctx)).toBe(true)
    expect(responses[7]).toContain('rm -rf /')
    expect(handleExtendedSlashCommand('/block remove rm -rf /', ctx)).toBe(true)
    expect(handleExtendedSlashCommand('/block -r "rm -rf /"', ctx)).toBe(true)
  })

  it('handles /remotes and /notify', () => {
    expect(handleExtendedSlashCommand('/remotes', ctx)).toBe(true)
    expect(responses[0]).toContain('prod -> user@prod.example.com:2222')

    fs.writeFileSync(configPath, 'shortcut: ctrl+space\n', 'utf-8')
    expect(handleExtendedSlashCommand('/remotes', ctx)).toBe(true)
    expect(responses[1]).toContain('No remote hosts configured')

    expect(handleExtendedSlashCommand('/notify -c green -d 3 "Build passed"', ctx)).toBe(true)
    expect(sayCalls[0]).toEqual({
      message: 'Build passed',
      options: { color: 'green', ttlMs: 3000 }
    })

    expect(handleExtendedSlashCommand('/notify --clear', ctx)).toBe(true)
    expect(sayCalls[1]).toEqual({ message: '', options: {} })

    expect(handleExtendedSlashCommand('/notify -c blue bad', ctx)).toBe(true)
    expect(responses[4]).toContain('Invalid color')

    expect(handleExtendedSlashCommand('/notify -d -1 bad', ctx)).toBe(true)
    expect(responses[5]).toContain('Invalid duration')

    expect(handleExtendedSlashCommand('/notify', ctx)).toBe(true)
    expect(responses[6]).toContain('Usage: /notify')
  })

  it('handles /recipes list, add, auto-run, run, remove, and logs', async () => {
    const onRecipeComplete = vi.fn()
    ctx.onRecipeComplete = onRecipeComplete

    expect(handleExtendedSlashCommand('/recipes list', ctx)).toBe(true)
    expect(responses[0]).toContain('No recipes saved yet')

    expect(handleExtendedSlashCommand('/recipes add', ctx)).toBe(true)
    expect(responses[1]).toContain('Usage: /recipes add')

    expect(handleExtendedSlashCommand('/recipes add hello "echo <who>" -d "Say hello"', ctx)).toBe(true)
    expect(responses[2]).toContain('Saved recipe "hello"')

    expect(handleExtendedSlashCommand('/recipes list', ctx)).toBe(true)
    expect(responses[3]).toContain('hello')

    expect(handleExtendedSlashCommand('/recipes auto-run hello on', ctx)).toBe(true)
    expect(responses[4]).toContain('auto-run is now enabled')

    expect(handleExtendedSlashCommand('/recipes auto-run hello invalid', ctx)).toBe(true)
    expect(responses[5]).toContain('State must be "on" or "off"')

    expect(handleExtendedSlashCommand('/recipes run hello', ctx)).toBe(true)
    expect(responses[6]).toContain('Missing required parameters: who')

    expect(handleExtendedSlashCommand('/recipes run hello who=world', ctx)).toBe(true)
    expect(responses[7]).toContain('Started recipe "hello"')
    await vi.waitFor(() => expect(onRecipeComplete).toHaveBeenCalledOnce())

    expect(handleExtendedSlashCommand('/recipes logs -n 10', ctx)).toBe(true)
    expect(responses[8]).toContain('Log file:')

    expect(handleExtendedSlashCommand('/recipes remove hello', ctx)).toBe(true)
    expect(responses[9]).toContain('Deleted recipe "hello"')

    expect(handleExtendedSlashCommand('/recipes unknown', ctx)).toBe(true)
    expect(responses[10]).toContain('Usage: /recipes')
  })

  it('handles /sessions local lifecycle and store', async () => {
    saveSession({
      id: 's1',
      cwd: tmpDir,
      tabs: [{ id: 'tab-1', cwd: tmpDir, promptHistory: [] }]
    })

    expect(handleExtendedSlashCommand('/sessions', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(1))
    expect(responses[0]).toContain('s1')

    expect(handleExtendedSlashCommand('/sessions info s1', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(2))
    expect(responses[1]).toContain('Session: s1')

    expect(handleExtendedSlashCommand('/sessions rename s1 s2', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(3))
    expect(responses[2]).toContain('Renamed local session "s1" to "s2"')

    expect(handleExtendedSlashCommand('/sessions purge --dry-run --days 1', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(4))
    expect(responses[3]).toContain('Would purge')

    expect(handleExtendedSlashCommand('/sessions delete s2 --local', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(5))
    expect(responses[4]).toContain('Deleted local session "s2"')

    expect(handleExtendedSlashCommand('/sessions store show', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(6))
    expect(responses[5]).toContain('No remote session store configured')

    expect(handleExtendedSlashCommand('/sessions store set git@github.com:user/hal-sessions.git --branch main', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(7))
    expect(responses[6]).toContain('Configured remote session store')

    expect(handleExtendedSlashCommand('/sessions store show', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(8))
    expect(responses[7]).toContain('git@github.com:user/hal-sessions.git')

    expect(handleExtendedSlashCommand('/sessions store unset', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(9))
    expect(responses[8]).toContain('Removed remote session store')

    expect(handleExtendedSlashCommand('/sessions bogus', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(10))
    expect(responses[9]).toContain('Usage: /sessions')
  })

  it('handles /security status, sign, cve, and watch subcommands', async () => {
    expect(handleExtendedSlashCommand('/security status', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(1))
    expect(responses[0]).toContain('Hal Security Services:')
    expect(responses[0]).toContain('CVE Service:')
    expect(responses[0]).toContain('Watch Service:')

    expect(handleExtendedSlashCommand('/security sign', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(2))
    expect(responses[1]).toContain('Security signing is disabled')

    expect(handleExtendedSlashCommand('/security cve list', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(3))
    expect(responses[2]).toContain('No cached CVE findings')

    expect(handleExtendedSlashCommand('/security cve ignore CVE-2026-1111 --reason test', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(4))
    expect(responses[3]).toContain('Ignored CVE-2026-1111')

    expect(handleExtendedSlashCommand('/security cve unignore CVE-2026-1111', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(5))
    expect(responses[4]).toContain('Removed CVE-2026-1111 from ignored CVEs')

    expect(handleExtendedSlashCommand('/security cve status', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(6))
    expect(responses[5]).toContain('Hal CVE Background Service:')

    expect(handleExtendedSlashCommand('/security cve enabled', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(7))
    expect(responses[6]).toContain('Enabled CVE monitoring.')

    expect(handleExtendedSlashCommand('/security cve logs -n 5', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(8))
    expect(responses[7]).toContain('No CVE scanner logs recorded yet.')

    expect(handleExtendedSlashCommand('/security watch status', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(9))
    expect(responses[8]).toContain('Hal Security Watch Service:')

    expect(handleExtendedSlashCommand('/security watch enabled', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(10))
    expect(responses[9]).toContain('Enabled security watch.')

    expect(handleExtendedSlashCommand('/security watch logs -n 5', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(11))
    expect(responses[10]).toContain('No matching security watch events recorded.')

    expect(handleExtendedSlashCommand('/security watch baseline show', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(12))
    expect(responses[11]).toContain('No baseline recorded yet')

    expect(handleExtendedSlashCommand('/security watch ignore fp-123 --reason ok', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(13))
    expect(responses[12]).toContain('Ignored fingerprint fp-123')

    expect(handleExtendedSlashCommand('/security unknown', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(14))
    expect(responses[13]).toContain('Usage: /security')
  })

  it('handles /config sync helper', () => {
    handleConfigSyncSlash(ctx)
    expect(responses[0]).toMatch(/Updated|already up to date/)
    handleConfigSyncSlash(ctx)
    expect(responses[1]).toContain('already up to date')
  })

  it('handles remote /sessions store operations and edge cases', async () => {
    expect(handleExtendedSlashCommand('/sessions store set git@github.com:user/hal-sessions.git', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(1))

    const mockMeta = {
      id: 'remote-1',
      cwd: tmpDir,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      activeTabIndex: 0,
      tabs: [{ id: 'tab-1', cwd: tmpDir, promptHistory: [] }]
    }
    const fakeStore = {
      list: vi.fn().mockResolvedValue([mockMeta]),
      getInfo: vi.fn().mockResolvedValue(mockMeta),
      push: vi.fn().mockResolvedValue({ id: 'remote-1', bytes: 1234 }),
      pull: vi.fn().mockResolvedValue({ meta: mockMeta }),
      rename: vi.fn().mockResolvedValue({ ...mockMeta, id: 'remote-2' }),
      delete: vi.fn().mockResolvedValue(undefined)
    }
    const storeSpy = vi.spyOn(sessionStoreModule, 'createSessionStore').mockReturnValue(fakeStore as unknown as sessionStoreModule.SessionStore)
    const purgeSpy = vi.spyOn(sessionStoreModule, 'purgeRemoteSessions').mockResolvedValue({ purged: ['remote-1'], skippedActive: [], retained: [] } as never)

    expect(handleExtendedSlashCommand('/sessions remote', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(2))
    expect(responses[1]).toContain('remote-1')

    expect(handleExtendedSlashCommand('/sessions info remote-1 -r', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(3))
    expect(responses[2]).toContain('Session: remote-1')

    expect(handleExtendedSlashCommand('/sessions push remote-1', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(4))
    expect(responses[3]).toContain('1234 bytes')

    expect(handleExtendedSlashCommand('/sessions pull remote-1 --force', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(5))
    expect(responses[4]).toContain('Pulled and decrypted')

    expect(handleExtendedSlashCommand('/sessions rename remote-1 remote-2 -r', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(6))
    expect(responses[5]).toContain('Renamed remote session')

    expect(handleExtendedSlashCommand('/sessions purge -r --all', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(7))
    expect(responses[6]).toContain('Purged 1 remote session(s)')

    expect(handleExtendedSlashCommand('/sessions delete remote-1', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(8))
    expect(responses[7]).toContain('Deleted remote session')

    storeSpy.mockRestore()
    purgeSpy.mockRestore()
  })

  it('handles /security cve and watch control/sweep/clear branches', async () => {
    const scanSpy = vi.spyOn(cveModule, 'runCveScan').mockReturnValue({
      osvScanner: { available: true, binaryPath: 'osv-scanner', installHint: '', disableHint: '' },
      workspacePath: tmpDir,
      totalFindings: 0,
      workspaceFindings: [],
      toolchainFindings: []
    } as never)
    const cveStartSpy = vi.spyOn(cveServiceModule, 'startCveService').mockReturnValue({ started: true, message: 'Started CVE service' } as never)
    const cveStopSpy = vi.spyOn(cveServiceModule, 'stopCveService').mockReturnValue({ stopped: true, message: 'Stopped CVE service' } as never)
    const cveClearLogsSpy = vi.spyOn(cveServiceModule, 'clearCveServiceLogs').mockReturnValue({ cleared: true, logFile: '/tmp/cve.log' } as never)
    const watchStartSpy = vi.spyOn(watchServiceModule, 'startWatchService').mockReturnValue({ started: true, message: 'Started watch service' } as never)
    const watchStopSpy = vi.spyOn(watchServiceModule, 'stopWatchService').mockReturnValue({ stopped: true, message: 'Stopped watch service' } as never)
    const watchSweepSpy = vi.spyOn(watchModule, 'runWatchSweep').mockResolvedValue({ watchersRun: ['ports'], events: [] } as never)
    const watchClearLogsSpy = vi.spyOn(watchModule, 'clearWatchLogs').mockReturnValue({ removed: 0, remaining: 0 } as never)
    const watchBaselineSpy = vi.spyOn(watchModule, 'buildWatchBaseline').mockReturnValue({ updatedAt: '2026-01-01T00:00:00.000Z', ports: [], persistence: [], knownAuthIps: [] } as never)

    expect(handleExtendedSlashCommand('/security cve check --no-toolchain --no-brew', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(1))

    expect(handleExtendedSlashCommand('/security cve start', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(2))

    expect(handleExtendedSlashCommand('/security cve stop', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(3))

    expect(handleExtendedSlashCommand('/security cve logs --clear', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(4))

    expect(handleExtendedSlashCommand('/security watch start', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(5))

    expect(handleExtendedSlashCommand('/security watch stop', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(6))

    expect(handleExtendedSlashCommand('/security watch once -w ports', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(7))

    expect(handleExtendedSlashCommand('/security watch logs --clear --older-than 7', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(8))

    expect(handleExtendedSlashCommand('/security watch baseline update', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(9))

    expect(handleExtendedSlashCommand('/security cve disabled', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(10))

    expect(handleExtendedSlashCommand('/security watch disabled', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(11))

    scanSpy.mockReturnValueOnce({
      osvScanner: { available: false, binaryPath: 'osv-scanner', installHint: 'brew install osv-scanner', disableHint: 'hal security cve disabled' },
      workspacePath: tmpDir,
      totalFindings: 0,
      workspaceFindings: [],
      toolchainFindings: []
    } as never)
    expect(handleExtendedSlashCommand('/security cve check', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(12))
    expect(responses[11]).toContain('osv-scanner is not installed')

    scanSpy.mockReturnValueOnce({
      osvScanner: { available: true, binaryPath: 'osv-scanner', installHint: '', disableHint: '' },
      workspacePath: tmpDir,
      totalFindings: 1,
      workspaceFindings: [{
        id: 'CVE-2026-0001',
        displayId: 'CVE-2026-0001',
        severity: 'high',
        packageName: 'pkg',
        packageVersion: '1.0.0',
        source: 'npm',
        ecosystem: 'npm',
        fixedVersions: ['1.0.1'],
        summary: 'vuln'
      }],
      toolchainFindings: []
    } as never)
    expect(handleExtendedSlashCommand('/security cve check', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(13))
    expect(responses[12]).toContain('CVE-2026-0001')

    watchSweepSpy.mockResolvedValueOnce({
      watchersRun: ['ports'],
      events: [{
        severity: 'medium',
        watcher: 'ports',
        title: 'New port 8080',
        timestamp: '2026-01-01T00:00:00Z',
        details: 'tcp 0.0.0.0:8080',
        fingerprint: 'fp-8080'
      }]
    } as never)
    expect(handleExtendedSlashCommand('/security watch once', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(14))
    expect(responses[13]).toContain('New port 8080')

    const readBaselineSpy = vi.spyOn(watchModule, 'readWatchBaseline').mockReturnValueOnce({
      updatedAt: '2026-01-01T00:00:00Z',
      ports: [80],
      persistence: [],
      knownAuthIps: ['1.2.3.4']
    } as never)
    expect(handleExtendedSlashCommand('/security watch baseline show', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(15))
    expect(responses[14]).toContain('Listening ports:')
    readBaselineSpy.mockRestore()

    const cachedCveSpy = vi.spyOn(cveModule, 'getCachedCveSummary').mockReturnValueOnce({
      workspaceFindings: [{
        id: 'CVE-2026-0002',
        displayId: 'CVE-2026-0002',
        severity: 'medium',
        packageName: 'pkg2',
        packageVersion: '2.0.0',
        source: 'npm',
        ecosystem: 'npm',
        fixedVersions: [],
        summary: 'vuln2'
      }],
      toolchainFindings: []
    } as never)
    expect(handleExtendedSlashCommand('/security cve list', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(16))
    expect(responses[15]).toContain('Cached CVE Findings (1):')
    cachedCveSpy.mockRestore()

    const watchLogsSpy = vi.spyOn(watchModule, 'readWatchLogs').mockReturnValueOnce([{
      severity: 'high',
      watcher: 'auth',
      title: 'SSH brute force',
      timestamp: '2026-01-01T00:00:00Z',
      details: '5 failed attempts',
      fingerprint: 'fp-auth'
    }] as never)
    expect(handleExtendedSlashCommand('/security watch logs', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(17))
    expect(responses[16]).toContain('Security Watch Events (1):')
    watchLogsSpy.mockRestore()

    const cveLogsSpy = vi.spyOn(cveServiceModule, 'readCveServiceLogs').mockReturnValueOnce({
      logFile: '/tmp/cve.log',
      lines: ['2026-01-01T00:00:00Z scan ok']
    } as never)
    expect(handleExtendedSlashCommand('/security cve logs', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(18))
    expect(responses[17]).toContain('scan ok')
    cveLogsSpy.mockRestore()

    scanSpy.mockRestore()
    cveStartSpy.mockRestore()
    cveStopSpy.mockRestore()
    cveClearLogsSpy.mockRestore()
    watchStartSpy.mockRestore()
    watchStopSpy.mockRestore()
    watchSweepSpy.mockRestore()
    watchClearLogsSpy.mockRestore()
    watchBaselineSpy.mockRestore()
  })

  it('handles /sessions --host, missing args, and error branches', async () => {
    const remoteListSpy = vi.spyOn(remoteModule, 'listRemoteSessions').mockResolvedValue([
      { id: 'rem-1', active: true, updatedAt: '2026-01-01T00:00:00Z', tabs: 2, cwd: '/srv' }
    ] as never)

    expect(handleExtendedSlashCommand('/sessions --host prod', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(1))
    expect(responses[0]).toContain('rem-1')

    expect(handleExtendedSlashCommand('/sessions pull', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(2))
    expect(responses[1]).toContain('Usage: /sessions pull')

    expect(handleExtendedSlashCommand('/sessions rename onlyone', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(3))
    expect(responses[2]).toContain('Usage: /sessions rename')

    expect(handleExtendedSlashCommand('/sessions delete', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(4))
    expect(responses[3]).toContain('Usage: /sessions delete')

    expect(handleExtendedSlashCommand('/sessions store set', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(5))
    expect(responses[4]).toContain('Usage: /sessions store set')

    expect(handleExtendedSlashCommand('/sessions remote', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(6))
    expect(responses[5]).toContain('Error:')

    expect(handleExtendedSlashCommand('/recipes remove', ctx)).toBe(true)
    expect(responses[6]).toContain('Usage: /recipes remove')

    expect(handleExtendedSlashCommand('/recipes auto-run', ctx)).toBe(true)
    expect(responses[7]).toContain('Usage: /recipes auto-run')

    expect(handleExtendedSlashCommand('/recipes run', ctx)).toBe(true)
    expect(responses[8]).toContain('Usage: /recipes run')

    expect(handleExtendedSlashCommand('/recipes run missing-recipe', ctx)).toBe(true)
    expect(responses[9]).toContain('not found')

    ctx.sessionId = undefined
    expect(handleExtendedSlashCommand('/sessions info', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(11))
    expect(responses[10]).toContain('No session id specified')

    expect(handleExtendedSlashCommand('/sessions push', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(12))
    expect(responses[11]).toContain('No session id specified')

    expect(handleExtendedSlashCommand('/sessions info missing-id', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(13))
    expect(responses[12]).toContain('not found')

    remoteListSpy.mockResolvedValueOnce([])
    expect(handleExtendedSlashCommand('/sessions --host prod', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(14))
    expect(responses[13]).toContain('No Hal sessions found on prod')

    expect(handleExtendedSlashCommand('/sessions store set git@github.com:user/hal-sessions.git --type git --branch dev --path /tmp/cache --identity-file ~/.ssh/id_ed25519 --public-key ~/.ssh/id_ed25519.pub --ssh-option StrictHostKeyChecking=no', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(15))
    expect(responses[14]).toContain('branch: dev')

    expect(handleExtendedSlashCommand('/sessions rename s1 s2', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(16))
    expect(responses[15]).toContain('Error:')

    expect(handleExtendedSlashCommand('/history clear --before 2020-01-01', ctx)).toBe(true)
    expect(responses[16]).toContain('No command history files found')

    expect(handleExtendedSlashCommand('/recipes add autorun-test "echo ok" --auto-run', ctx)).toBe(true)
    expect(responses[17]).toContain('Saved recipe "autorun-test"')

    fs.mkdirSync(path.join(tmpDir, 'logs'), { recursive: true })
    fs.writeFileSync(
      path.join(tmpDir, 'logs', 'recipes.log'),
      '=== [2026-01-01] Started: build ===\n2026-01-01T00:00:00Z step 1\nwarn: slow step\nerror: failed\nplain line\n',
      'utf-8'
    )
    expect(handleExtendedSlashCommand('/recipes logs -n 10', ctx)).toBe(true)
    expect(responses[18]).toContain('warn: slow step')

    saveSession({
      id: 'rich-s',
      cwd: tmpDir,
      tabs: [{ id: 'tab-1', name: 'main', runningCommand: 'npm test', cwd: tmpDir, promptHistory: ['ls'] }]
    })
    expect(handleExtendedSlashCommand('/sessions info rich-s', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(20))
    expect(responses[19]).toContain('[npm test]')

    fs.writeFileSync(configPath, 'security:\n  signing:\n    enabled: true\n', 'utf-8')
    const onSignPrompt = vi.fn().mockResolvedValue(undefined)
    ctx.onSignPrompt = onSignPrompt
    expect(handleExtendedSlashCommand('/security sign --verify', ctx)).toBe(true)
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(21))

    remoteListSpy.mockRestore()
  })
})
