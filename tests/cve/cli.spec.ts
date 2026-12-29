import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { Command } from 'commander'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { setHalDir } from '../../src/config'
import { registerSecurityCveCommands } from '../../src/cve/cli'

vi.mock('../../src/cve/sbom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/cve/sbom')>()
  return {
    ...actual,
    writeToolchainSbom: vi.fn((options: { halDir: string; includeToolchain?: boolean; includeBrew?: boolean }) => {
      const sbomDir = path.join(options.halDir, 'security', 'cve')
      fs.mkdirSync(sbomDir, { recursive: true })
      const sbomPath = path.join(sbomDir, 'toolchain-sbom.json')
      const components = options.includeToolchain
        ? [{ name: 'node', version: process.version.replace(/^v/, ''), source: 'toolchain' as const, purl: `pkg:generic/node@${process.version.replace(/^v/, '')}` }]
        : []
      fs.writeFileSync(sbomPath, JSON.stringify({ bomFormat: 'CycloneDX', specVersion: '1.5', components }), 'utf8')
      return {
        path: sbomPath,
        fingerprint: 'mock-toolchain-fp',
        components
      }
    })
  }
})

describe('CVE CLI Commands', () => {
  let tmpDir: string
  let halDir: string
  let workspaceDir: string
  let origHalDir: string | undefined
  let origConfigFile: string | undefined
  let logs: string[]
  let logSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-cve-cli-'))
    halDir = path.join(tmpDir, 'hal')
    workspaceDir = path.join(tmpDir, 'workspace')
    fs.mkdirSync(halDir, { recursive: true })
    fs.mkdirSync(workspaceDir, { recursive: true })

    origHalDir = process.env.HAL_DIR
    origConfigFile = process.env.HAL_CONFIG_FILE
    setHalDir(halDir)
    const cfgPath = path.join(halDir, 'config.yaml')
    fs.writeFileSync(cfgPath, 'security:\n  cve:\n    osv_scanner_path: /nonexistent/osv-scanner\n', 'utf8')
    process.env.HAL_CONFIG_FILE = cfgPath

    logs = []
    logSpy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '))
    })
  })

  afterEach(() => {
    logSpy.mockRestore()
    if (origHalDir) {
      setHalDir(origHalDir)
    } else {
      delete process.env.HAL_DIR
    }
    if (origConfigFile) {
      process.env.HAL_CONFIG_FILE = origConfigFile
    } else {
      delete process.env.HAL_CONFIG_FILE
    }
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('runs security cve check, list, ignore, unignore, and service status/stop', async () => {
    const program = new Command()
    registerSecurityCveCommands(program)

    await program.parseAsync(['node', 'hal', 'security', 'cve', 'check', workspaceDir])
    expect(logs.join('\n')).toContain('osv-scanner is not installed')

    logs = []
    await program.parseAsync(['node', 'hal', 'security', 'cve', 'check', workspaceDir, '--json'])
    const parsedCheck = JSON.parse(logs.join('\n'))
    expect(parsedCheck.osvScanner.available).toBe(false)

    logs = []
    await program.parseAsync(['node', 'hal', 'security', 'cve', 'list', workspaceDir])
    expect(logs.join('\n')).toContain('No cached CVE findings')

    logs = []
    await program.parseAsync(['node', 'hal', 'security', 'cve', 'list', workspaceDir, '--json'])
    const parsedList = JSON.parse(logs.join('\n'))
    expect(parsedList.workspaceFindings).toEqual([])

    logs = []
    await program.parseAsync(['node', 'hal', 'security', 'cve', 'ignore', 'CVE-2026-4321', '--reason', 'false positive'])
    expect(logs.join('\n')).toContain('Ignored CVE-2026-4321')

    logs = []
    await program.parseAsync(['node', 'hal', 'security', 'cve', 'ignore', 'CVE-2026-4321'])
    expect(logs.join('\n')).toContain('already ignored')

    logs = []
    await program.parseAsync(['node', 'hal', 'security', 'cve', 'unignore', 'CVE-2026-4321'])
    expect(logs.join('\n')).toContain('Removed CVE-2026-4321')

    logs = []
    await program.parseAsync(['node', 'hal', 'security', 'cve', 'unignore', 'CVE-2026-4321'])
    expect(logs.join('\n')).toContain('was not in the ignored list')

    logs = []
    await program.parseAsync(['node', 'hal', 'security', 'cve', 'status'])
    expect(logs.join('\n')).toContain('Hal CVE Background Service')

    logs = []
    await program.parseAsync(['node', 'hal', 'security', 'cve', 'status', '--json'])
    const parsedSvc = JSON.parse(logs.join('\n'))
    expect(parsedSvc.running).toBe(false)

    logs = []
    await program.parseAsync(['node', 'hal', 'security', 'cve', 'stop'])
    expect(logs.join('\n')).toContain('not running')
  })

  it('prints cached findings when present in state', async () => {
    const statePath = path.join(halDir, 'security', 'cve-state.json')
    fs.mkdirSync(path.dirname(statePath), { recursive: true })
    fs.writeFileSync(statePath, JSON.stringify({
      version: 1,
      updatedAt: new Date().toISOString(),
      ignored: [],
      targets: {
        [`workspace:${path.resolve(workspaceDir)}`]: {
          targetKey: `workspace:${path.resolve(workspaceDir)}`,
          targetPath: workspaceDir,
          fingerprint: 'abc',
          lastScannedAt: new Date().toISOString(),
          findings: [
            {
              id: 'GHSA-1',
              displayId: 'CVE-2026-1111',
              aliases: ['CVE-2026-1111'],
              severity: 'critical',
              cvssScore: 9.8,
              packageName: 'pkg-a',
              packageVersion: '1.0.0',
              ecosystem: 'npm',
              source: 'workspace',
              summary: 'Critical bug',
              fixedVersions: ['1.0.1'],
              references: []
            }
          ]
        }
      }
    }), 'utf8')

    const program = new Command()
    registerSecurityCveCommands(program)
    await program.parseAsync(['node', 'hal', 'security', 'cve', 'list', workspaceDir])
    const output = logs.join('\n')
    expect(output).toContain('CVE-2026-1111')
    expect(output).toContain('pkg-a@1.0.0')
    expect(output).toContain('fix: 1.0.1')
  })

  it('prints check results when osv-scanner binary returns findings and clean results', async () => {
    const mockBin = path.join(tmpDir, 'mock-osv-scanner.sh')
    const outFile = path.join(tmpDir, 'mock-osv-output.json')
    fs.writeFileSync(outFile, JSON.stringify({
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
    }), 'utf8')
    fs.writeFileSync(mockBin, `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "osv-scanner version: 2.0.0"
  exit 0
fi
cat "${outFile}"
exit 1
`, { mode: 0o755 })

    const cfgPath = process.env.HAL_CONFIG_FILE!
    fs.writeFileSync(cfgPath, `security:\n  cve:\n    osv_scanner_path: ${mockBin}\n    scan_toolchain: true\n    scan_brew: false\n`, 'utf8')

    const program = new Command()
    registerSecurityCveCommands(program)
    await program.parseAsync(['node', 'hal', 'security', 'cve', 'check', workspaceDir])
    expect(logs.join('\n')).toContain('CVE-2021-23337')
    expect(logs.join('\n')).toContain('Toolchain & OS Packages')

    logs = []
    await program.parseAsync(['node', 'hal', 'security', 'cve', 'check', workspaceDir, '--no-toolchain', '--no-brew'])
    expect(logs.join('\n')).toContain('CVE-2021-23337')

    fs.writeFileSync(outFile, '{"results":[]}', 'utf8')
    logs = []
    await program.parseAsync(['node', 'hal', 'security', 'cve', 'check', workspaceDir])
    expect(logs.join('\n')).toContain('No matching vulnerabilities found')

    const stubEntry = path.join(tmpDir, 'stub-entry.js')
    fs.writeFileSync(stubEntry, 'setInterval(() => {}, 1000)\n', 'utf8')
    const origArgv1 = process.argv[1]
    process.argv[1] = stubEntry
    try {
      logs = []
      await program.parseAsync(['node', 'hal', 'security', 'cve', 'start'])
      expect(logs.join('\n')).toContain('Started CVE background service')

      logs = []
      await program.parseAsync(['node', 'hal', 'security', 'cve', 'stop'])
      expect(logs.join('\n')).toContain('Stopped CVE background service')
    } finally {
      process.argv[1] = origArgv1
    }
  })
})
