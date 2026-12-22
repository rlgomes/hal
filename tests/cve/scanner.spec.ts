import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { getCveSecurityConfig } from '../../src/config'
import {
  buildCycloneDxSbom,
  checkOsvScannerAvailable,
  detectBrewComponents,
  detectToolchainComponents,
  filterCveFindings,
  getCachedCveSummary,
  getWorkspaceLockfileFingerprint,
  ignoreCveId,
  isPackageInstallCommand,
  listTrackedWorkspaces,
  parseBrewVersionsOutput,
  parseOsvScannerJson,
  registerTrackedWorkspace,
  runCveScan,
  scanSbomWithOsv,
  scanWorkspaceWithOsv,
  unignoreCveId,
  writeToolchainSbom
} from '../../src/cve'

describe('CVE Security Config & Scanner', () => {
  let tmpDir: string
  let halDir: string
  let workspaceDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-cve-test-'))
    halDir = path.join(tmpDir, 'hal')
    workspaceDir = path.join(tmpDir, 'workspace')
    fs.mkdirSync(halDir, { recursive: true })
    fs.mkdirSync(workspaceDir, { recursive: true })
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('resolves getCveSecurityConfig defaults, snake_case, and camelCase', () => {
    const defaults = getCveSecurityConfig()
    expect(defaults.enabled).toBe(true)
    expect(defaults.autoStartService).toBe(true)
    expect(defaults.intervalMinutes).toBe(60)
    expect(defaults.minSeverity).toBe('high')
    expect(defaults.scanWorkspace).toBe(true)
    expect(defaults.scanToolchain).toBe(true)
    expect(defaults.scanBrew).toBe(true)
    expect(defaults.notify).toBe(true)
    expect(defaults.ignoredCves).toEqual([])

    const snake = getCveSecurityConfig({
      security: {
        cve: {
          enabled: false,
          auto_start_service: false,
          interval_minutes: 1440,
          min_severity: 'critical',
          scan_workspace: false,
          scan_toolchain: false,
          scan_brew: false,
          notify: false,
          ignored_cves: ['CVE-2026-0001'],
          osv_scanner_path: '/opt/bin/osv-scanner'
        }
      }
    })
    expect(snake.enabled).toBe(false)
    expect(snake.autoStartService).toBe(false)
    expect(snake.intervalMinutes).toBe(1440)
    expect(snake.minSeverity).toBe('critical')
    expect(snake.scanWorkspace).toBe(false)
    expect(snake.scanToolchain).toBe(false)
    expect(snake.scanBrew).toBe(false)
    expect(snake.notify).toBe(false)
    expect(snake.ignoredCves).toEqual(['CVE-2026-0001'])
    expect(snake.osvScannerPath).toBe('/opt/bin/osv-scanner')

    const camel = getCveSecurityConfig({
      security: {
        cve: {
          intervalMinutes: 30,
          minSeverity: 'invalid' as never,
          ignoredCves: ['GHSA-1111-2222-3333']
        }
      }
    })
    expect(camel.intervalMinutes).toBe(30)
    expect(camel.minSeverity).toBe('high')
    expect(camel.ignoredCves).toEqual(['GHSA-1111-2222-3333'])
  })

  it('detects toolchain and brew components and builds CycloneDX SBOM', () => {
    const runner = (cmd: string) => {
      if (cmd === 'node') return { status: 0, stdout: 'v22.11.0\n', stderr: '' }
      if (cmd === 'npm') return { status: 0, stdout: '10.9.0\n', stderr: '' }
      if (cmd === 'tsc') return { status: 0, stdout: 'Version 5.7.2\n', stderr: '' }
      if (cmd === 'python3') return { status: 0, stdout: 'Python 3.12.4\n', stderr: '' }
      if (cmd === 'git') return { status: 0, stdout: 'git version 2.47.0\n', stderr: '' }
      if (cmd === 'docker') return { status: 0, stdout: 'Docker version 27.3.1, build ce12230\n', stderr: '' }
      if (cmd === 'brew') return { status: 0, stdout: 'openssl@3 3.3.2\ncurl 8.10.1_1\n', stderr: '' }
      return { status: 1, stdout: '', stderr: 'not found' }
    }

    const toolchain = detectToolchainComponents(runner)
    expect(toolchain.map(c => c.name)).toEqual(['node', 'npm', 'typescript', 'python3', 'git', 'docker'])
    expect(toolchain.find(c => c.name === 'node')?.purl).toBe('pkg:npm/node@22.11.0')
    expect(toolchain.find(c => c.name === 'typescript')?.purl).toBe('pkg:npm/typescript@5.7.2')

    const brew = detectBrewComponents(runner)
    expect(brew).toHaveLength(2)
    expect(brew[1]).toMatchObject({
      name: 'curl',
      version: '8.10.1',
      ecosystem: 'Homebrew',
      source: 'brew'
    })

    const parsedEmpty = parseBrewVersionsOutput('\n  \nsingleword\n')
    expect(parsedEmpty).toEqual([])

    const sbom = buildCycloneDxSbom([...toolchain, ...brew])
    expect(sbom.bomFormat).toBe('CycloneDX')
    expect(sbom.specVersion).toBe('1.5')
    expect(sbom.components).toHaveLength(8)

    const written = writeToolchainSbom({ halDir, runner })
    expect(fs.existsSync(written.path)).toBe(true)
    expect(written.components).toHaveLength(8)
    expect(written.fingerprint).toHaveLength(16)
  })

  it('checks osv-scanner availability and provides install/disable hints when missing', () => {
    const missing = checkOsvScannerAvailable('osv-scanner', () => ({
      status: null,
      stdout: '',
      stderr: '',
      error: new Error('ENOENT')
    }))
    expect(missing.available).toBe(false)
    expect(missing.installHint).toContain('brew install osv-scanner')
    expect(missing.disableHint).toContain('security.cve.enabled: false')

    const present = checkOsvScannerAvailable('osv-scanner', () => ({
      status: 0,
      stdout: 'osv-scanner version: 2.0.1\n',
      stderr: ''
    }))
    expect(present.available).toBe(true)
    expect(present.version).toBe('2.0.1')
  })

  it('fingerprints workspace lockfiles and skips ignored directories', () => {
    fs.writeFileSync(path.join(workspaceDir, 'package-lock.json'), '{}', 'utf8')
    fs.mkdirSync(path.join(workspaceDir, 'node_modules', 'foo'), { recursive: true })
    fs.writeFileSync(path.join(workspaceDir, 'node_modules', 'foo', 'package-lock.json'), '{}', 'utf8')

    const fp1 = getWorkspaceLockfileFingerprint(workspaceDir)
    expect(fp1.files).toEqual([path.join(workspaceDir, 'package-lock.json')])

    fs.writeFileSync(path.join(workspaceDir, 'package-lock.json'), '{"lockfileVersion":3}', 'utf8')
    const fp2 = getWorkspaceLockfileFingerprint(workspaceDir)
    expect(fp2.fingerprint).not.toBe(fp1.fingerprint)
  })

  it('parses osv-scanner JSON output, filters by severity and ignored CVEs', () => {
    const raw = JSON.stringify({
      results: [
        {
          packages: [
            {
              package: { name: 'lodash', version: '4.17.20', ecosystem: 'npm' },
              vulnerabilities: [
                {
                  id: 'GHSA-35jh-r3h4-6jhm',
                  aliases: ['CVE-2021-23337'],
                  summary: 'Command injection in lodash',
                  affected: [{ ranges: [{ events: [{ fixed: '4.17.21' }] }] }],
                  references: [{ url: 'https://nvd.nist.gov/vuln/detail/CVE-2021-23337' }]
                },
                {
                  id: 'GHSA-low-0001',
                  summary: 'Low severity issue',
                  database_specific: { severity: 'LOW' }
                }
              ],
              groups: [
                { ids: ['GHSA-35jh-r3h4-6jhm'], max_severity: '7.2' }
              ]
            },
            {
              package: { name: 'curl', version: '8.10.1', ecosystem: 'Homebrew' },
              vulnerabilities: [
                {
                  id: 'CVE-2026-9999',
                  summary: 'Critical curl issue',
                  database_specific: { severity: 'CRITICAL' }
                }
              ]
            }
          ]
        }
      ]
    })

    const wsFindings = parseOsvScannerJson(raw, 'workspace')
    expect(wsFindings).toHaveLength(3)
    expect(wsFindings[0].severity).toBe('critical')
    expect(wsFindings[1].displayId).toBe('CVE-2021-23337')
    expect(wsFindings[1].fixedVersions).toEqual(['4.17.21'])

    const tcFindings = parseOsvScannerJson(raw, 'toolchain', new Set(['curl']))
    expect(tcFindings.find(f => f.packageName === 'curl')?.source).toBe('brew')

    const filtered = filterCveFindings(wsFindings, 'high', ['CVE-2021-23337'])
    expect(filtered.ignoredCount).toBe(1)
    expect(filtered.findings.map(f => f.displayId)).toEqual(['CVE-2026-9999'])

    const scoreFallback = parseOsvScannerJson(JSON.stringify({
      results: [
        {
          packages: [
            {
              package: { name: 'a', version: '1.0.0', ecosystem: 'npm' },
              vulnerabilities: [
                { id: 'GHSA-a', severity: [{ type: 'CVSS_V3', score: '5.5' }] },
                { id: 'GHSA-b', groups: [] },
                { id: 'GHSA-c' }
              ],
              groups: [{ ids: ['GHSA-b'], max_severity: 'MODERATE' }]
            }
          ]
        }
      ]
    }), 'workspace')
    expect(scoreFallback.find(f => f.id === 'GHSA-a')?.severity).toBe('medium')
    expect(scoreFallback.find(f => f.id === 'GHSA-b')?.severity).toBe('medium')
    expect(scoreFallback.find(f => f.id === 'GHSA-c')?.severity).toBe('medium')
  })

  it('runs workspace and SBOM scans via osv-scanner and persists state', () => {
    const osvPayload = JSON.stringify({
      results: [
        {
          packages: [
            {
              package: { name: 'express', version: '4.17.0', ecosystem: 'npm' },
              vulnerabilities: [
                {
                  id: 'GHSA-xxxx-yyyy-zzzz',
                  aliases: ['CVE-2024-29041'],
                  summary: 'Open redirect in express',
                  database_specific: { severity: 'HIGH' },
                  affected: [{ ranges: [{ events: [{ fixed: '4.19.2' }] }] }]
                }
              ]
            }
          ]
        }
      ]
    })

    const runner = (cmd: string, args: string[]) => {
      if (cmd === 'osv-scanner' && args[0] === '--version') {
        return { status: 0, stdout: 'osv-scanner version: 2.0.0\n', stderr: '' }
      }
      if (cmd === 'osv-scanner' && args.includes('-r')) {
        return { status: 1, stdout: osvPayload, stderr: '' }
      }
      if (cmd === 'osv-scanner' && args.includes('--sbom')) {
        return { status: 0, stdout: '{"results":[]}', stderr: '' }
      }
      if (cmd === 'node') return { status: 0, stdout: 'v22.11.0\n', stderr: '' }
      return { status: 1, stdout: '', stderr: '' }
    }

    const report = runCveScan({
      workspacePath: workspaceDir,
      halDir,
      runner
    })

    expect(report.osvScanner.available).toBe(true)
    expect(report.workspaceFindings).toHaveLength(1)
    expect(report.newFindings).toHaveLength(1)
    expect(report.totalFindings).toBe(1)

    // Second scan should not mark the same CVE as new
    const report2 = runCveScan({
      workspacePath: workspaceDir,
      halDir,
      runner
    })
    expect(report2.newFindings).toHaveLength(0)

    const summary = getCachedCveSummary({ workspacePath: workspaceDir, halDir })
    expect(summary.workspaceFindings).toHaveLength(1)

    // Ignore and unignore
    const ignored = ignoreCveId('CVE-2024-29041', 'Mitigated at proxy', halDir)
    expect(ignored.added).toBe(true)
    const afterIgnore = getCachedCveSummary({ workspacePath: workspaceDir, halDir })
    expect(afterIgnore.workspaceFindings).toHaveLength(0)

    expect(unignoreCveId('CVE-2024-29041', halDir)).toBe(true)
    expect(unignoreCveId('CVE-2024-29041', halDir)).toBe(false)
  })

  it('throws on osv-scanner error exit codes and tracks workspaces', () => {
    expect(() => scanWorkspaceWithOsv(workspaceDir, {
      runner: () => ({ status: 2, stdout: '', stderr: 'invalid flag' })
    })).toThrow('osv-scanner exited with code 2')

    expect(() => scanSbomWithOsv('/tmp/nonexistent.json', {
      runner: () => ({ status: 0, stdout: '', stderr: '' })
    })).not.toThrow()

    registerTrackedWorkspace(workspaceDir, halDir)
    const sessionsDir = path.join(halDir, 'sessions', 'sess-1')
    fs.mkdirSync(sessionsDir, { recursive: true })
    fs.writeFileSync(path.join(sessionsDir, 'session.json'), JSON.stringify({ cwd: tmpDir }), 'utf8')

    const tracked = listTrackedWorkspaces(halDir)
    expect(tracked).toContain(path.resolve(workspaceDir))
    expect(tracked).toContain(path.resolve(tmpDir))
  })

  it('detects package installation commands across Node, Python, Ruby, Rust, Go, and Brew', () => {
    expect(isPackageInstallCommand('npm install lodash')).toBe(true)
    expect(isPackageInstallCommand('npm i --save-dev vitest')).toBe(true)
    expect(isPackageInstallCommand('pnpm add zod')).toBe(true)
    expect(isPackageInstallCommand('yarn add react')).toBe(true)
    expect(isPackageInstallCommand('pip install requests')).toBe(true)
    expect(isPackageInstallCommand('python3 -m pip install flask')).toBe(true)
    expect(isPackageInstallCommand('uv add httpx')).toBe(true)
    expect(isPackageInstallCommand('poetry add fastapi')).toBe(true)
    expect(isPackageInstallCommand('bundle install')).toBe(true)
    expect(isPackageInstallCommand('gem install rails')).toBe(true)
    expect(isPackageInstallCommand('cargo add serde')).toBe(true)
    expect(isPackageInstallCommand('go get github.com/gin-gonic/gin')).toBe(true)
    expect(isPackageInstallCommand('brew install jq')).toBe(true)

    expect(isPackageInstallCommand('ls -la')).toBe(false)
    expect(isPackageInstallCommand('git status')).toBe(false)
    expect(isPackageInstallCommand('')).toBe(false)
  })
})
