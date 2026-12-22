import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {
  readCveTrigger,
  registerTrackedWorkspace,
  triggerCveRescan
} from '../../src/cve'
import {
  createFileChangeWatcher,
  ensureCveServiceRunning,
  formatCveStatusBarSummary,
  getCveServiceLogPath,
  getCveServicePidPath,
  getCveServiceStatus,
  getWorkspaceCveStatusBarSummary,
  initializeSessionCveMonitoring,
  notifySessionCommandCompleted,
  runCveServiceCycle,
  runCveServiceLoop,
  runCveTriggeredScan,
  startCveService,
  stopCveService,
  watchCveStateChanges
} from '../../src/cve/service'

describe('CVE Background Service', () => {
  let tmpDir: string
  let halDir: string
  let workspaceDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-cve-svc-'))
    halDir = path.join(tmpDir, 'hal')
    workspaceDir = path.join(tmpDir, 'workspace')
    fs.mkdirSync(halDir, { recursive: true })
    fs.mkdirSync(workspaceDir, { recursive: true })
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('reports stopped status and cleans stale PID files', () => {
    const pidPath = getCveServicePidPath(halDir)
    fs.mkdirSync(path.dirname(pidPath), { recursive: true })
    fs.writeFileSync(pidPath, '999999\n', 'utf8')

    const status = getCveServiceStatus({
      halDir,
      runner: () => ({ status: 0, stdout: 'osv-scanner version: 2.0.0\n', stderr: '' })
    })

    expect(status.running).toBe(false)
    expect(status.osvScannerAvailable).toBe(true)
    expect(fs.existsSync(pidPath)).toBe(false)

    const stopped = stopCveService(halDir)
    expect(stopped.stopped).toBe(false)
  })

  it('runs a service cycle across tracked workspaces and formats status bar summary', () => {
    registerTrackedWorkspace(workspaceDir, halDir)

    const osvPayload = JSON.stringify({
      results: [
        {
          packages: [
            {
              package: { name: 'minimist', version: '1.2.5', ecosystem: 'npm' },
              vulnerabilities: [
                {
                  id: 'CVE-2021-44906',
                  summary: 'Prototype pollution',
                  database_specific: { severity: 'CRITICAL' },
                  affected: [{ ranges: [{ events: [{ fixed: '1.2.6' }] }] }]
                }
              ]
            }
          ]
        }
      ]
    })

    const cycle = runCveServiceCycle({
      halDir,
      runner: (cmd, args) => {
        if (cmd === 'osv-scanner' && args[0] === '--version') {
          return { status: 0, stdout: 'osv-scanner version: 2.0.0\n', stderr: '' }
        }
        if (cmd === 'osv-scanner' && args.includes('-r')) {
          return { status: 1, stdout: osvPayload, stderr: '' }
        }
        if (cmd === 'osv-scanner' && args.includes('--sbom')) {
          return { status: 0, stdout: '{"results":[]}', stderr: '' }
        }
        return { status: 1, stdout: '', stderr: '' }
      }
    })

    expect(cycle.osvScannerAvailable).toBe(true)
    expect(cycle.scannedWorkspaces).toBe(1)
    expect(cycle.newFindings).toHaveLength(1)
    expect(fs.existsSync(getCveServiceLogPath(halDir))).toBe(true)

    expect(formatCveStatusBarSummary([])).toBeNull()
    const bar = formatCveStatusBarSummary(cycle.newFindings)
    expect(bar).toContain('minimist@1.2.5')
    expect(bar).toContain('fix: 1.2.6')

    const multiBar = formatCveStatusBarSummary([
      ...cycle.newFindings,
      {
        id: 'CVE-2026-0002',
        displayId: 'CVE-2026-0002',
        aliases: [],
        severity: 'high',
        packageName: 'other',
        packageVersion: '2.0.0',
        ecosystem: 'npm',
        source: 'workspace',
        summary: 'Another bug',
        fixedVersions: [],
        references: []
      }
    ])
    expect(multiBar).toContain('(+1 pkg)')

    const noFixBar = formatCveStatusBarSummary([{
      id: 'CVE-2026-0003',
      displayId: 'CVE-2026-0003',
      aliases: [],
      severity: 'high',
      packageName: 'nofix',
      packageVersion: '1.0.0',
      ecosystem: 'npm',
      source: 'workspace',
      summary: 'No fix',
      fixedVersions: [],
      references: []
    }])
    expect(noFixBar).not.toContain('fix:')
  })

  it('skips cycle cleanly when osv-scanner is missing or CVE checking is disabled', () => {
    const disabled = runCveServiceCycle({
      halDir,
      config: { security: { cve: { enabled: false } } }
    })
    expect(disabled.osvScannerAvailable).toBe(false)
    expect(disabled.scannedWorkspaces).toBe(0)

    const missing = runCveServiceCycle({
      halDir,
      runner: () => ({ status: null, stdout: '', stderr: '', error: new Error('ENOENT') })
    })
    expect(missing.osvScannerAvailable).toBe(false)

    const noAutoStart = ensureCveServiceRunning({
      halDir,
      config: { security: { cve: { autoStartService: false } } }
    })
    expect(noAutoStart.started).toBe(false)

    const emptyWsCycle = runCveServiceCycle({
      halDir,
      runner: (cmd, args) => {
        if (cmd === 'osv-scanner' && args[0] === '--version') {
          return { status: 0, stdout: 'osv-scanner version: 2.0.0\n', stderr: '' }
        }
        if (cmd === 'osv-scanner' && args.includes('--sbom')) {
          return { status: 0, stdout: '{"results":[]}', stderr: '' }
        }
        if (cmd === 'node') return { status: 0, stdout: 'v22.0.0\n', stderr: '' }
        return { status: 1, stdout: '', stderr: '' }
      }
    })
    expect(emptyWsCycle.osvScannerAvailable).toBe(true)
    expect(emptyWsCycle.scannedWorkspaces).toBe(0)
  })

  it('starts, detects running, and stops the detached service process', () => {
    const stubEntry = path.join(tmpDir, 'stub-service.js')
    fs.writeFileSync(stubEntry, 'setInterval(() => {}, 1000)\n', 'utf8')

    const started = startCveService({
      halDir,
      entryScript: stubEntry
    })
    expect(started.started).toBe(true)
    expect(started.pid).toBeTypeOf('number')

    const secondStart = startCveService({
      halDir,
      entryScript: stubEntry
    })
    expect(secondStart.started).toBe(false)
    expect(secondStart.alreadyRunning).toBe(true)

    const status = getCveServiceStatus({ halDir })
    expect(status.running).toBe(true)
    expect(status.pid).toBe(started.pid)

    const stopped = stopCveService(halDir)
    expect(stopped.stopped).toBe(true)
    expect(stopped.pid).toBe(started.pid)
  })

  it('runs and stops the foreground service loop cleanly', () => {
    const cfgPath = path.join(halDir, 'config.yaml')
    fs.writeFileSync(cfgPath, 'security:\n  cve:\n    enabled: false\n', 'utf8')

    const loop = runCveServiceLoop({ halDir, configPath: cfgPath })
    expect(fs.existsSync(getCveServicePidPath(halDir))).toBe(true)
    loop.stop()
    expect(fs.existsSync(getCveServicePidPath(halDir))).toBe(false)
  })

  it('writes trigger payloads and runs debounced triggered scans on file or command events', async () => {
    registerTrackedWorkspace(workspaceDir, halDir)
    const trigger = triggerCveRescan(workspaceDir, 'command:npm install lodash', halDir)
    expect(trigger.workspacePath).toBe(path.resolve(workspaceDir))
    expect(readCveTrigger(halDir)?.reason).toBe('command:npm install lodash')

    const osvPayload = JSON.stringify({
      results: [{
        packages: [{
          package: { name: 'lodash', version: '4.17.20', ecosystem: 'npm' },
          vulnerabilities: [{
            id: 'CVE-2021-23337',
            summary: 'Command injection',
            database_specific: { severity: 'HIGH' }
          }]
        }]
      }]
    })

    const res = runCveTriggeredScan({
      workspacePath: workspaceDir,
      reason: 'file:package-lock.json',
      halDir,
      runner: (cmd, args) => {
        if (cmd === 'osv-scanner' && args[0] === '--version') {
          return { status: 0, stdout: 'osv-scanner version: 2.0.0\n', stderr: '' }
        }
        if (cmd === 'osv-scanner' && args.includes('-r')) {
          return { status: 1, stdout: osvPayload, stderr: '' }
        }
        return { status: 1, stdout: '', stderr: '' }
      }
    })

    expect(res.osvScannerAvailable).toBe(true)
    expect(res.newFindings).toHaveLength(1)

    const disabledTrig = runCveTriggeredScan({
      workspacePath: workspaceDir,
      reason: 'command:brew install jq',
      halDir,
      config: { security: { cve: { enabled: false } } }
    })
    expect(disabledTrig.osvScannerAvailable).toBe(false)

    const missingTrig = runCveTriggeredScan({
      workspacePath: workspaceDir,
      reason: 'command:brew install jq',
      halDir,
      runner: () => ({ status: null, stdout: '', stderr: '', error: new Error('ENOENT') })
    })
    expect(missingTrig.osvScannerAvailable).toBe(false)

    const cfgPath = path.join(halDir, 'config.yaml')
    fs.writeFileSync(cfgPath, 'security:\n  cve:\n    enabled: true\n', 'utf8')
    let loopScans = 0
    const loop = runCveServiceLoop({
      halDir,
      configPath: cfgPath,
      debounceMs: 30,
      pollIntervalMs: 30,
      runner: (cmd, args) => {
        if (cmd === 'osv-scanner' && args[0] === '--version') {
          return { status: 0, stdout: 'osv-scanner version: 2.0.0\n', stderr: '' }
        }
        if (cmd === 'osv-scanner' && args.includes('-r')) {
          loopScans += 1
          return { status: 0, stdout: '{"results":[]}', stderr: '' }
        }
        return { status: 1, stdout: '', stderr: '' }
      }
    })

    const initialScans = loopScans
    fs.writeFileSync(path.join(workspaceDir, 'package.json'), '{"name":"demo"}', 'utf8')
    fs.writeFileSync(path.join(workspaceDir, 'package.json'), '{"name":"demo2"}', 'utf8')
    triggerCveRescan(workspaceDir, 'command:npm install', halDir)
    await new Promise(resolve => setTimeout(resolve, 150))
    loop.stop()

    expect(loopScans).toBeGreaterThan(initialScans)
  })

  it('initializes session CVE monitoring and triggers on completed package commands', async () => {
    expect(initializeSessionCveMonitoring({
      workspacePath: workspaceDir,
      halDir,
      config: { security: { cve: { enabled: false } } }
    })).toBeNull()

    const missingNotice = initializeSessionCveMonitoring({
      workspacePath: workspaceDir,
      halDir,
      runner: () => ({ status: null, stdout: '', stderr: '', error: new Error('ENOENT') })
    })
    expect(missingNotice).toContain('osv-scanner not found')

    const stubEntry = path.join(tmpDir, 'stub-session-svc.js')
    fs.writeFileSync(stubEntry, 'setInterval(() => {}, 1000)\n', 'utf8')
    const okNotice = initializeSessionCveMonitoring({
      workspacePath: workspaceDir,
      halDir,
      entryScript: stubEntry,
      runner: () => ({ status: 0, stdout: 'osv-scanner version: 2.0.0\n', stderr: '' })
    })
    expect(okNotice).toBeNull()
    stopCveService(halDir)

    const autoStarted = ensureCveServiceRunning({
      halDir,
      config: { security: { cve: { enabled: false } } }
    })
    expect(autoStarted.started).toBe(false)

    expect(notifySessionCommandCompleted(workspaceDir, 'npm install lodash', 1, halDir)).toBe(false)
    expect(notifySessionCommandCompleted(workspaceDir, 'ls -la', 0, halDir)).toBe(false)
    expect(notifySessionCommandCompleted(workspaceDir, 'npm install lodash', 0, halDir)).toBe(true)
    expect(readCveTrigger(halDir)?.reason).toBe('command:npm install lodash')

    expect(getWorkspaceCveStatusBarSummary({ workspacePath: workspaceDir, halDir })).toBeNull()
    let stateChanges = 0
    const watcher = watchCveStateChanges(() => { stateChanges += 1 }, halDir, 30)
    expect(watcher).not.toBeNull()
    fs.writeFileSync(path.join(halDir, 'security', 'cve-state.json'), '{"version":1,"updatedAt":"","ignored":[],"targets":{}}', 'utf8')
    await new Promise(resolve => setTimeout(resolve, 120))
    watcher.close()
    expect(stateChanges).toBeGreaterThan(0)

    let pollChanges = 0
    const pollWatcher = watchCveStateChanges(
      () => { pollChanges += 1 },
      halDir,
      20,
      (() => { throw new Error('EMFILE') }) as never
    )
    await new Promise(resolve => setTimeout(resolve, 15))
    fs.writeFileSync(path.join(halDir, 'security', 'cve-state.json'), '{"version":1,"updatedAt":"2","ignored":[],"targets":{}}', 'utf8')
    await new Promise(resolve => setTimeout(resolve, 150))
    pollWatcher.close()
    expect(pollChanges).toBeGreaterThan(0)

    let mockWatchChanges = 0
    let listener: ((event: string, filename: string) => void) | undefined
    const closeListeners: Array<() => void> = []
    const mockWatcher = {
      once: (_ev: string, cb: () => void) => { closeListeners.push(cb) },
      close: () => { closeListeners.forEach(cb => cb()) }
    }
    const mockHandle = watchCveStateChanges(
      () => { mockWatchChanges += 1 },
      halDir,
      1000,
      ((_dir: string, _opts: unknown, cb: (ev: string, fn: string) => void) => {
        listener = cb
        return mockWatcher
      }) as never
    )
    listener?.('change', 'cve-state.json')
    listener?.('change', 'cve-state.json')
    await new Promise(resolve => setTimeout(resolve, 70))
    mockHandle.close()
    expect(mockWatchChanges).toBe(1)

    const disabledStart = startCveService({
      halDir,
      config: { security: { cve: { enabled: false } } }
    })
    expect(disabledStart.started).toBe(false)

    let immediateWatchCalls = 0
    let immediateCb: ((ev: string, fn: string) => void) | undefined
    const immHandle = createFileChangeWatcher(
      path.join(halDir, 'security'),
      'cve-trigger.json',
      () => { immediateWatchCalls += 1 },
      {
        debounceMs: 0,
        watchFn: ((_d: string, _o: unknown, cb: (ev: string, fn: string) => void) => {
          immediateCb = cb
          return { once: () => {}, close: () => {} }
        }) as never
      }
    )
    immediateCb?.('change', 'cve-trigger.json')
    immHandle.close()
    expect(immediateWatchCalls).toBe(1)

    const cfgPath = path.join(halDir, 'config.yaml')
    fs.writeFileSync(cfgPath, 'security:\n  cve:\n    enabled: true\n', 'utf8')
    let wsCb: ((ev: string, fn: string) => void) | undefined
    let trigCb: ((ev: string, fn: string) => void) | undefined
    const loopWithMockWatch = runCveServiceLoop({
      halDir,
      configPath: cfgPath,
      debounceMs: 10,
      watchFn: ((dir: string, _o: unknown, cb: (ev: string, fn: string) => void) => {
        if (dir.endsWith('security')) {
          trigCb = cb
        } else {
          wsCb = cb
        }
        return { once: () => {}, close: () => {} }
      }) as never,
      runner: (cmd, args) => {
        if (cmd === 'osv-scanner' && args[0] === '--version') {
          return { status: 0, stdout: 'osv-scanner version: 2.0.0\n', stderr: '' }
        }
        if (cmd === 'osv-scanner' && args.includes('-r')) {
          return { status: 0, stdout: '{"results":[]}', stderr: '' }
        }
        return { status: 1, stdout: '', stderr: '' }
      }
    })
    wsCb?.('change', 'package.json')
    trigCb?.('change', 'cve-trigger.json')
    await new Promise(resolve => setTimeout(resolve, 40))
    wsCb?.('change', 'package.json')
    fs.rmSync(workspaceDir, { recursive: true, force: true })
    loopWithMockWatch.stop()

    const statePath = path.join(halDir, 'security', 'cve-state.json')
    fs.writeFileSync(statePath, JSON.stringify({
      version: 1,
      updatedAt: new Date().toISOString(),
      ignored: [],
      targets: {
        [`workspace:${path.resolve(workspaceDir)}`]: {
          targetKey: `workspace:${path.resolve(workspaceDir)}`,
          targetPath: workspaceDir,
          fingerprint: 'fp',
          lastScannedAt: new Date().toISOString(),
          findings: [{
            id: 'CVE-2021-23337',
            displayId: 'CVE-2021-23337',
            aliases: [],
            severity: 'high',
            packageName: 'lodash',
            packageVersion: '4.17.20',
            ecosystem: 'npm',
            source: 'workspace',
            summary: 'Command injection',
            fixedVersions: ['4.17.21'],
            references: []
          }]
        }
      }
    }), 'utf8')
    const alertNotice = initializeSessionCveMonitoring({
      workspacePath: workspaceDir,
      halDir,
      entryScript: stubEntry,
      runner: () => ({ status: 0, stdout: 'osv-scanner version: 2.0.0\n', stderr: '' })
    })
    expect(alertNotice).toContain('CVE alert: 1 high+')

    // Re-initializing while service is already running (e.g. /reload) triggers toolchain/brew rescan
    const reloadNotice = initializeSessionCveMonitoring({
      workspacePath: workspaceDir,
      halDir,
      entryScript: stubEntry,
      runner: () => ({ status: 0, stdout: 'osv-scanner version: 2.0.0\n', stderr: '' })
    })
    expect(reloadNotice).toContain('CVE alert: 1 high+')
    expect(readCveTrigger(halDir)?.reason).toBe('session:reload')

    const sbomScans: string[] = []
    runCveTriggeredScan({
      workspacePath: workspaceDir,
      reason: 'session:reload',
      halDir,
      runner: (cmd, args) => {
        if (cmd === 'osv-scanner' && args.includes('--version')) {
          return { status: 0, stdout: 'osv-scanner version: 2.0.0\n', stderr: '' }
        }
        if (cmd === 'node') return { status: 0, stdout: 'v26.15.1\n', stderr: '' }
        if (cmd === 'osv-scanner' && args.includes('--sbom')) {
          sbomScans.push('sbom')
          return { status: 0, stdout: '{"results":[]}', stderr: '' }
        }
        if (cmd === 'osv-scanner') return { status: 0, stdout: '{"results":[]}', stderr: '' }
        return { status: 1, stdout: '', stderr: '' }
      }
    })
    expect(sbomScans).toEqual(['sbom'])
    stopCveService(halDir)
  })
})
