import { describe, it, expect } from 'vitest'
import chalk from 'chalk'
import { stripVTControlCharacters } from 'util'
import { formatToolResultForConsole } from '../../src/tools/formatters'

describe('formatToolResultForConsole', () => {
  it('returns null for empty or unparseable non-text outputs', () => {
    expect(formatToolResultForConsole('list_saved_sessions', '')).toBeNull()
    expect(formatToolResultForConsole('list_saved_sessions', 'not json')).toBeNull()
    expect(formatToolResultForConsole('unknown_tool', '{"ok":true}')).toBeNull()
  })

  it('passes through direct text tools', () => {
    const prevLevel = chalk.level
    chalk.level = 0
    try {
      const output = 'Configured auto-run commands:\n  - git status'
      expect(formatToolResultForConsole('list_allowed_commands', output)).toBe(output)
      expect(formatToolResultForConsole('list_blocked_commands', 'No blocked commands configured.')).toBe('No blocked commands configured.')
      expect(formatToolResultForConsole('get_personality', 'Current personality calibration:\n  - Humor: 50%')).toBe('Current Personality Calibration:\n  - Humor: 50%')
      expect(formatToolResultForConsole('set_personality', 'Updated personality.')).toBe('Updated personality.')
    } finally {
      chalk.level = prevLevel
    }
  })

  it('emits ANSI color codes when chalk color is enabled', () => {
    const prevLevel = chalk.level
    chalk.level = 3
    try {
      const personality = formatToolResultForConsole(
        'get_personality',
        'Current personality calibration:\n  - Preset: tars\n  - Humor: 50%\n  - Sarcasm: 40%\n  - Honesty: 90%\n  - Verbosity: 30%\n  - Warmth: 20%'
      )!
      expect(personality).toContain('\x1b[')
      expect(stripVTControlCharacters(personality)).toContain('Current Personality Calibration:')

      const sec = formatToolResultForConsole('security_status', JSON.stringify({
        cve: { running: true, pid: 1, intervalMinutes: 60, osvScannerAvailable: true, trackedWorkspaces: [] },
        watch: { running: false, intervalSeconds: 30, watchers: ['ports'] },
        signing: { enabled: true, allValid: true, mode: 'ssh', targets: ['a'] }
      }))!
      expect(sec).toContain('\x1b[')
      expect(stripVTControlCharacters(sec)).toContain('Hal Security Services:')

      const cfg = formatToolResultForConsole('get_config', JSON.stringify({
        key: 'security',
        found: true,
        value: { enabled: true, max_risk: 5 }
      }))!
      expect(cfg).toContain('\x1b[')
      expect(stripVTControlCharacters(cfg)).toContain('enabled: true')

      const perms = formatToolResultForConsole(
        'list_allowed_commands',
        'Configured auto-run commands:\n  - git status\n\nDefault read-only commands (always auto-run):\n  - ls'
      )!
      expect(perms).toContain('\x1b[')
      expect(stripVTControlCharacters(perms)).toContain('Configured auto-run commands:')
    } finally {
      chalk.level = prevLevel
    }
  })

  it('formats session tools like hal sessions CLI commands', () => {
    const localEmpty = formatToolResultForConsole('list_saved_sessions', JSON.stringify({
      currentSessionId: null,
      lastSessionId: null,
      sessions: []
    }))
    expect(localEmpty).toBe('No saved Hal sessions.')

    const localList = formatToolResultForConsole('list_saved_sessions', JSON.stringify({
      currentSessionId: 's1',
      lastSessionId: 's1',
      sessions: [
        { id: 's1', cwd: '/tmp', tabs: 2, updatedAt: '2026-12-28T10:00:00Z', runningCommands: [] },
        { id: 's2', cwd: '/var', tabs: 1, updatedAt: '2026-12-27T10:00:00Z', runningCommands: [] }
      ]
    }))
    expect(localList).toContain('* s1  2026-12-28T10:00:00Z  (2 tabs)')
    expect(localList).toContain('  s2  2026-12-27T10:00:00Z  (1 tab)')
    expect(localList).toContain('Restore with: hal -r (last, marked *) or hal --session <id>')

    const remoteList = formatToolResultForConsole('list_remote_sessions', JSON.stringify({
      type: 'git',
      location: 'git@github.com:u/s.git',
      sessions: [{ id: 'r1', updatedAt: '2026-12-28T10:00:00Z', tabs: 1 }]
    }))
    expect(remoteList).toContain('r1  2026-12-28T10:00:00Z  (1 tab)')
    expect(formatToolResultForConsole('list_remote_sessions', JSON.stringify({
      type: 'git',
      location: 'git@github.com:u/s.git',
      sessions: []
    }))).toBe('No remote Hal sessions found in git@github.com:u/s.git.')

    const info = formatToolResultForConsole('get_session_info', JSON.stringify({
      source: 'local',
      active: true,
      session: {
        id: 's1',
        createdAt: '2026-12-28T09:00:00Z',
        updatedAt: '2026-12-28T10:00:00Z',
        cwd: '/tmp',
        activeTabIndex: 0,
        tabs: [
          { id: 't1', name: 'main', cwd: '/tmp', runningCommand: 'npm test', promptHistory: ['a', 'b'] }
        ]
      }
    }))
    expect(info).toContain('Session: s1 [active]  (local)')
    expect(info).toContain('1. t1 (main)  /tmp  [npm test] (2 prompts)')

    expect(formatToolResultForConsole('configure_session_store', JSON.stringify({ configured: false, removed: true })))
      .toBe('Removed remote session store configuration.')
    expect(formatToolResultForConsole('configure_session_store', JSON.stringify({ configured: false, store: null })))
      .toContain('No remote session store configured.')
    const configured = formatToolResultForConsole('configure_session_store', JSON.stringify({
      configured: true,
      store: {
        type: 'git',
        url: 'git@github.com:u/s.git',
        branch: 'main',
        cachePath: '/tmp/cache',
        identityFile: '~/.ssh/id_ed25519',
        publicKey: '~/.ssh/id_ed25519.pub',
        sshOptions: ['-p', '2222']
      }
    }))
    expect(configured).toContain('Configured remote session store:')
    expect(configured).toContain('URL:           git@github.com:u/s.git')
    expect(configured).toContain('SSH options:   -p 2222')

    expect(formatToolResultForConsole('push_session', JSON.stringify({
      pushed: true,
      location: 'origin',
      session: { id: 's1', tabs: 2 }
    }))).toBe('Pushed session s1 (2 tabs) to origin.')
    expect(formatToolResultForConsole('pull_session', JSON.stringify({
      pulled: true,
      location: 'origin',
      id: 's1',
      tabs: 1
    }))).toBe('Pulled session s1 (1 tab) from origin.\nRestore with: hal --session s1')
    expect(formatToolResultForConsole('delete_remote_session', JSON.stringify({ deleted: true, id: 's1', location: 'origin' })))
      .toBe('Deleted remote session s1 from origin.')
    expect(formatToolResultForConsole('delete_remote_session', JSON.stringify({ deleted: false, id: 's1', location: 'origin' })))
      .toBe('Remote session "s1" not found in origin.')
    expect(formatToolResultForConsole('delete_local_session', JSON.stringify({ deleted: true, id: 's1' })))
      .toBe('Deleted local session s1.')
    expect(formatToolResultForConsole('delete_local_session', JSON.stringify({ deleted: false, id: 's1' })))
      .toBe('Local session "s1" not found.')
    expect(formatToolResultForConsole('rename_local_session', JSON.stringify({ renamed: true, oldId: 'a', newId: 'b' })))
      .toBe('Renamed local session a -> b.')
    expect(formatToolResultForConsole('rename_remote_session', JSON.stringify({ renamed: true, oldId: 'a', newId: 'b', location: 'origin' })))
      .toBe('Renamed remote session a -> b in origin.')
    expect(formatToolResultForConsole('purge_sessions', JSON.stringify({ source: 'local', purged: [], count: 0 })))
      .toBe('No local sessions matched purge criteria.')
    expect(formatToolResultForConsole('purge_sessions', JSON.stringify({ source: 'remote', dryRun: true, purged: ['s1'], count: 1 })))
      .toBe('Dry run: would purge 1 remote session:\n  - s1')
  })

  it('formats config and remote tools like hal config and hal remotes', () => {
    expect(formatToolResultForConsole('get_config', JSON.stringify({ key: 'model', found: true, value: 'gemini/gemini-2.5-flash' })))
      .toBe('model: gemini/gemini-2.5-flash')
    expect(formatToolResultForConsole('get_config', JSON.stringify({ key: 'missing', found: false, value: null })))
      .toBe('Config key "missing" is not set.')
    expect(formatToolResultForConsole('get_config', JSON.stringify({ key: 'tabs', found: true, value: { modifier: 'alt' } })))
      .toBe('tabs:\nmodifier: alt')
    expect(formatToolResultForConsole('get_config', JSON.stringify({ status_bar_position: 'top' })))
      .toBe('status_bar_position: top')

    expect(formatToolResultForConsole('set_config', JSON.stringify({ cancelled: true, key: 'security.enabled' })))
      .toBe('Cancelled: did not update "security.enabled".')
    expect(formatToolResultForConsole('set_config', JSON.stringify({ success: true, message: 'Updated status_bar_position' })))
      .toBe('Updated status_bar_position')

    expect(formatToolResultForConsole('sync_config', JSON.stringify({ updated: false, targetPath: '/tmp/config.yaml' })))
      .toBe('Config is already up to date (/tmp/config.yaml).')
    expect(formatToolResultForConsole('sync_config', JSON.stringify({
      updated: true,
      targetPath: '/tmp/config.yaml',
      addedSections: ['remotes'],
      addedSubKeys: ['tabs.modifier']
    }))).toBe('Updated /tmp/config.yaml with new commented defaults:\n  + section: remotes\n  + option:  tabs.modifier')

    expect(formatToolResultForConsole('list_remotes', JSON.stringify({ count: 0, remotes: [] })))
      .toBe('No remote hosts configured. Add a \'remotes:\' section to ~/.hal/config.yaml.')
    expect(formatToolResultForConsole('list_remotes', JSON.stringify({
      count: 2,
      remotes: [
        { name: 'dev', host: 'user@dev.local', halBin: 'hal' },
        { name: 'prod', host: 'user@prod.local', port: 2222, halBin: '/usr/local/bin/hal' }
      ]
    }))).toBe('dev -> user@dev.local\nprod -> user@prod.local:2222 (/usr/local/bin/hal)')
  })

  it('formats security, CVE, and watch tools like hal security CLI commands', () => {
    expect(formatToolResultForConsole('check_command_security', JSON.stringify({
      isSafe: true,
      normalizedCommand: 'ls -la'
    }))).toBe('Command is safe: ls -la')
    expect(formatToolResultForConsole('check_command_security', JSON.stringify({
      isSafe: false,
      riskLevel: 'high',
      warningSummary: 'Destructive command',
      issues: [{ type: 'destructive', risk: 'high', message: 'rm -rf /' }]
    }))).toBe('Security Alert (high): Destructive command\n  - [destructive/high] rm -rf /')

    expect(formatToolResultForConsole('check_workspace_cves', JSON.stringify({
      osvScannerAvailable: false,
      binaryPath: 'osv-scanner',
      installHint: 'brew install osv-scanner',
      disableHint: 'Set HAL_DISABLE_CVE_CHECK=1'
    }))).toBe('osv-scanner is not installed (checked "osv-scanner").\nbrew install osv-scanner\nSet HAL_DISABLE_CVE_CHECK=1')

    expect(formatToolResultForConsole('check_workspace_cves', JSON.stringify({
      osvScannerAvailable: true,
      workspacePath: '/repo',
      totalFindings: 0,
      workspaceFindings: [],
      toolchainFindings: []
    }))).toBe('CVE Scan (/repo)\nNo matching vulnerabilities found.')

    expect(formatToolResultForConsole('list_workspace_cves', JSON.stringify({
      workspaceFindings: [],
      toolchainFindings: [],
      lastScannedAt: '2026-12-28T10:00:00Z'
    }))).toBe('No cached CVE findings for this workspace.\nLast scanned: 2026-12-28T10:00:00Z')

    expect(formatToolResultForConsole('ignore_cve', JSON.stringify({
      added: true,
      entry: { id: 'CVE-2026-0001' }
    }))).toBe('Ignored CVE-2026-0001.')
    expect(formatToolResultForConsole('unignore_cve', JSON.stringify({
      id: 'cve-2026-0001',
      removed: true
    }))).toBe('Removed CVE-2026-0001 from ignored CVEs.')

    const secStatus = formatToolResultForConsole('security_status', JSON.stringify({
      cve: { running: true, pid: 123, intervalMinutes: 60, osvScannerAvailable: true, trackedWorkspaces: ['/repo'] },
      watch: { running: false, intervalSeconds: 30, watchers: ['ports', 'auth'] },
      signing: { enabled: true, allValid: true, mode: 'ssh', targets: ['a', 'b'] }
    }))
    expect(secStatus).toContain('Hal Security Services:')
    expect(secStatus).toContain('CVE Service:    running (PID 123)')
    expect(secStatus).toContain('Watch Service:  stopped')
    expect(secStatus).toContain('Policy Signing: verified (ssh, 2 artifacts)')

    expect(formatToolResultForConsole('security_watch_control', JSON.stringify({
      watchersRun: ['ports'],
      events: []
    }))).toBe('Security Watch Sweep (ports)\nNo new security events detected.')

    expect(formatToolResultForConsole('security_watch_logs', JSON.stringify({
      count: 0,
      events: []
    }))).toBe('No matching security watch events recorded.')

    expect(formatToolResultForConsole('security_watch_baseline', JSON.stringify({
      exists: false
    }))).toBe('No baseline recorded yet. Run "hal security watch baseline update" or "hal security watch once".')

    expect(formatToolResultForConsole('security_watch_ignore', JSON.stringify({
      added: true,
      entry: { fingerprint: 'fp-1' }
    }))).toBe('Ignored security watch fingerprint fp-1.')

    expect(formatToolResultForConsole('security_sign', JSON.stringify({
      enabled: false,
      allValid: true,
      summary: 'disabled'
    }))).toBe('Policy signing is disabled (run "hal security sign init" to enable).')

    expect(formatToolResultForConsole('check_workspace_cves', JSON.stringify({
      osvScannerAvailable: true,
      workspacePath: '/repo',
      totalFindings: 2,
      workspaceFindings: [{
        displayId: 'CVE-2026-1111',
        severity: 'high',
        packageName: 'lodash',
        packageVersion: '4.17.20',
        source: 'workspace',
        ecosystem: 'npm',
        fixedVersions: ['4.17.21'],
        summary: 'Prototype pollution'
      }],
      toolchainFindings: [{
        displayId: 'CVE-2026-2222',
        severity: 'medium',
        packageName: 'node',
        packageVersion: '20.0.0',
        source: 'toolchain',
        ecosystem: 'node',
        fixedVersions: [],
        summary: 'HTTP issue'
      }]
    }))).toContain('Workspace (1):')

    expect(formatToolResultForConsole('list_workspace_cves', JSON.stringify({
      workspaceFindings: [{
        displayId: 'CVE-2026-1111',
        severity: 'high',
        packageName: 'lodash',
        packageVersion: '4.17.20',
        source: 'workspace',
        ecosystem: 'npm',
        fixedVersions: [],
        summary: 'Prototype pollution'
      }],
      toolchainFindings: []
    }))).toContain('Cached CVE Findings (1):')

    expect(formatToolResultForConsole('ignore_cve', JSON.stringify({ cancelled: true, id: 'CVE-1' }))).toBe('Cancelled: did not ignore CVE-1.')
    expect(formatToolResultForConsole('ignore_cve', JSON.stringify({ added: false, id: 'CVE-1' }))).toBe('CVE-1 is already ignored.')
    expect(formatToolResultForConsole('unignore_cve', JSON.stringify({ cancelled: true, id: 'CVE-1' }))).toBe('Cancelled: did not unignore CVE-1.')
    expect(formatToolResultForConsole('unignore_cve', JSON.stringify({ removed: false, id: 'cve-1' }))).toBe('CVE-1 was not in the ignored list.')

    expect(formatToolResultForConsole('cve_service_control', JSON.stringify({ cancelled: true, action: 'stop' }))).toBe('Cancelled CVE service stop.')
    expect(formatToolResultForConsole('cve_service_control', JSON.stringify({ message: 'Started CVE service' }))).toBe('Started CVE service')
    expect(formatToolResultForConsole('cve_service_control', JSON.stringify({
      running: true,
      pid: 42,
      osvScannerAvailable: true,
      intervalMinutes: 60,
      trackedWorkspaces: ['/repo'],
      lastCycleAt: '2026-12-28T10:00:00Z',
      logFile: '/tmp/cve.log'
    }))).toContain('Hal CVE Background Service:')

    expect(formatToolResultForConsole('cve_service_logs', JSON.stringify({ cancelled: true }))).toBe('Cancelled clearing CVE scanner logs.')
    expect(formatToolResultForConsole('cve_service_logs', JSON.stringify({ cleared: true, logFile: '/tmp/cve.log' }))).toBe('Cleared CVE scanner logs (/tmp/cve.log).')
    expect(formatToolResultForConsole('cve_service_logs', JSON.stringify({ lines: [], logFile: '/tmp/cve.log' }))).toBe('No CVE service logs recorded (/tmp/cve.log).')
    expect(formatToolResultForConsole('cve_service_logs', JSON.stringify({ lines: ['line 1', 'line 2'], logFile: '/tmp/cve.log' }))).toBe('CVE Service Logs (2):\nline 1\nline 2')

    expect(formatToolResultForConsole('security_status', JSON.stringify({
      cve: { running: false, intervalMinutes: 60, osvScannerAvailable: false, trackedWorkspaces: [] },
      watch: { running: true, pid: 99, intervalSeconds: 30, watchers: [] },
      signing: { enabled: true, allValid: false, mode: 'ssh', summary: 'tampered', targets: [] }
    }))).toContain('Policy Signing: FAILED (ssh) — tampered')

    expect(formatToolResultForConsole('security_watch_control', JSON.stringify({ cancelled: true, action: 'stop' }))).toBe('Cancelled security watch stop.')
    expect(formatToolResultForConsole('security_watch_control', JSON.stringify({ message: 'Started watch' }))).toBe('Started watch')
    expect(formatToolResultForConsole('security_watch_control', JSON.stringify({
      watchersRun: ['ports'],
      events: [{
        watcher: 'ports',
        severity: 'high',
        title: 'New port 8080',
        details: 'node listening',
        timestamp: '2026-12-28T10:00:00Z',
        fingerprint: 'fp-8080'
      }]
    }))).toContain('New port 8080')
    expect(formatToolResultForConsole('security_watch_control', JSON.stringify({
      running: false,
      watchers: ['ports'],
      intervalSeconds: 30,
      notifyInShell: true,
      lastCycleAt: '2026-12-28T10:00:00Z',
      eventsFile: '/tmp/events.json',
      logFile: '/tmp/watch.log'
    }))).toContain('Hal Security Watch Service:')

    expect(formatToolResultForConsole('security_watch_logs', JSON.stringify({ cancelled: true }))).toBe('Cancelled clearing security watch logs.')
    expect(formatToolResultForConsole('security_watch_logs', JSON.stringify({ removed: 3, remaining: 1 }))).toBe('Removed 3 security watch event(s) (1 remaining).')
    expect(formatToolResultForConsole('security_watch_logs', JSON.stringify({
      events: [{
        watcher: 'auth',
        severity: 'medium',
        title: 'SSH login',
        details: 'from 1.2.3.4',
        timestamp: '2026-12-28T10:00:00Z',
        fingerprint: 'fp-auth'
      }]
    }))).toContain('Security Watch Events (1):')

    expect(formatToolResultForConsole('security_watch_baseline', JSON.stringify({ cancelled: true }))).toBe('Cancelled updating security watch baseline.')
    expect(formatToolResultForConsole('security_watch_baseline', JSON.stringify({ updated: true, portsCount: 2, persistenceCount: 1 })))
      .toBe('Updated security watch baseline (2 ports, 1 persistence entries).')
    expect(formatToolResultForConsole('security_watch_baseline', JSON.stringify({
      exists: true,
      updatedAt: '2026-12-28T10:00:00Z',
      ports: [22],
      persistence: [],
      knownAuthIps: ['127.0.0.1']
    }))).toContain('Security Watch Baseline:')

    expect(formatToolResultForConsole('security_watch_ignore', JSON.stringify({ cancelled: true, fingerprint: 'fp-1' }))).toBe('Cancelled: did not ignore fp-1.')
    expect(formatToolResultForConsole('security_watch_ignore', JSON.stringify({ added: false, fingerprint: 'fp-1' }))).toBe('Fingerprint fp-1 is already ignored.')

    expect(formatToolResultForConsole('security_sign', JSON.stringify({ cancelled: true }))).toBe('Cancelled security policy signing.')
    expect(formatToolResultForConsole('security_sign', JSON.stringify({ enabled: true, allValid: true, mode: 'ssh', targets: ['a'], summary: 'ok' })))
      .toBe('Policy signing verified (ssh, 1 artifacts).')
    expect(formatToolResultForConsole('security_sign', JSON.stringify({ enabled: true, allValid: false, mode: 'ssh', targets: [], summary: 'bad' })))
      .toBe('Policy signing FAILED (ssh) — bad')
    expect(formatToolResultForConsole('security_sign', JSON.stringify({ message: 'Signed.' }))).toBe('Signed.')

    expect(formatToolResultForConsole('get_session_info', JSON.stringify({ source: 'local' }))).toBeNull()
    expect(formatToolResultForConsole('push_session', JSON.stringify({ pushed: true }))).toBeNull()
    expect(formatToolResultForConsole('pull_session', JSON.stringify({ pulled: true }))).toBeNull()
    expect(formatToolResultForConsole('purge_sessions', JSON.stringify({ source: 'local', dryRun: false, purged: ['s1', 's2'], count: 2 })))
      .toBe('Purged 2 local sessions:\n  - s1\n  - s2')

    expect(formatToolResultForConsole('get_config', 'not json')).toBeNull()
    expect(formatToolResultForConsole('get_config', JSON.stringify({ config: { port: 8080, enabled: true, verbose: false } }))).toContain('8080')
    expect(formatToolResultForConsole('get_personality', 'Current personality:\n  - Custom line\n  - Humor: 50%')).toContain('Custom line')
    expect(formatToolResultForConsole('list_blocked_commands', 'Blocked commands:\n  - rm -rf /\nNo blocked commands configured.')).toContain('rm -rf /')
  })
})
