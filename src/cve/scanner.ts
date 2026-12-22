import { spawnSync } from 'child_process'
import * as crypto from 'crypto'
import * as fs from 'fs'
import * as path from 'path'
import { CveSeverityLevel } from '../config'
import {
  CveFinding,
  CveFindingSource,
  OsvScannerAvailability
} from './types'
import { CommandRunner } from './sbom'

export const OSV_INSTALL_HINT = 'Install osv-scanner with: brew install osv-scanner (or: go install github.com/google/osv-scanner/v2/cmd/osv-scanner@latest)'
export const OSV_DISABLE_HINT = 'To disable background CVE checks, set security.cve.enabled: false in ~/.hal/config.yaml'

const SEVERITY_RANK: Record<CveSeverityLevel, number> = {
  low: 1,
  medium: 2,
  high: 3,
  critical: 4
}

export const PACKAGE_MANIFEST_FILES = new Set([
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'npm-shrinkwrap.json',
  'tsconfig.json',
  'requirements.txt',
  'poetry.lock',
  'uv.lock',
  'pipfile.lock',
  'Pipfile',
  'Pipfile.lock',
  'pyproject.toml',
  'go.mod',
  'go.sum',
  'Cargo.toml',
  'Cargo.lock',
  'Gemfile',
  'Gemfile.lock',
  'composer.json',
  'composer.lock',
  'Dockerfile'
])

const PACKAGE_INSTALL_COMMAND_PATTERN = /\b(?:npm\s+(?:i|install|ci|update|upgrade|add|rm|remove|uninstall)|pnpm\s+(?:i|install|add|update|up|remove|rm)|yarn\s+(?:add|install|upgrade|remove)|(?:pip3?|python3?\s+-m\s+pip)\s+(?:install|uninstall)|uv\s+(?:pip\s+install|add|remove|sync)|poetry\s+(?:add|install|update|remove)|(?:bundle|bundler)\s+(?:install|update)|gem\s+(?:install|update|uninstall)|cargo\s+(?:add|update|install)|go\s+get|brew\s+(?:install|upgrade|reinstall|uninstall))\b/i

export function isPackageInstallCommand(command: string): boolean {
  const trimmed = command.trim()
  if (!trimmed) return false
  return PACKAGE_INSTALL_COMMAND_PATTERN.test(trimmed)
}

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'coverage',
  '.next',
  '.venv',
  'venv',
  '__pycache__',
  'target'
])

function defaultOsvRunner(command: string, args: string[]) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: 60000,
    maxBuffer: 10 * 1024 * 1024
  })
  return {
    status: result.status,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
    error: result.error
  }
}

export function checkOsvScannerAvailable(
  customPath?: string,
  runner: CommandRunner = defaultOsvRunner
): OsvScannerAvailability {
  const binaryPath = customPath?.trim() || 'osv-scanner'
  const res = runner(binaryPath, ['--version'])
  if (res.error || res.status !== 0) {
    return {
      available: false,
      binaryPath,
      installHint: OSV_INSTALL_HINT,
      disableHint: OSV_DISABLE_HINT
    }
  }
  const combined = `${res.stdout}\n${res.stderr}`.trim()
  const versionMatch = combined.match(/\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/)
  return {
    available: true,
    binaryPath,
    ...(versionMatch ? { version: versionMatch[1] } : {}),
    installHint: OSV_INSTALL_HINT,
    disableHint: OSV_DISABLE_HINT
  }
}

export function getWorkspaceLockfileFingerprint(
  workspacePath: string,
  maxDepth: number = 3
): { files: string[], fingerprint: string } {
  const resolved = path.resolve(workspacePath)
  const found: string[] = []

  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.')) {
          walk(path.join(dir, entry.name), depth + 1)
        }
      } else if (entry.isFile() && PACKAGE_MANIFEST_FILES.has(entry.name)) {
        found.push(path.join(dir, entry.name))
      }
    }
  }

  walk(resolved, 0)
  found.sort()

  const parts = found.map((filePath) => {
    try {
      const stat = fs.statSync(filePath)
      const rel = path.relative(resolved, filePath)
      return `${rel}:${stat.size}:${Math.floor(stat.mtimeMs)}`
    } catch {
      return filePath
    }
  })

  const fingerprint = crypto.createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16)
  return {
    files: found,
    fingerprint
  }
}

function scoreToSeverity(score: number): CveSeverityLevel {
  if (score >= 9.0) return 'critical'
  if (score >= 7.0) return 'high'
  if (score >= 4.0) return 'medium'
  return 'low'
}

function normalizeSeverityLabel(label: unknown): CveSeverityLevel | null {
  if (typeof label !== 'string') return null
  const upper = label.trim().toUpperCase()
  if (upper === 'CRITICAL') return 'critical'
  if (upper === 'HIGH') return 'high'
  if (upper === 'MODERATE' || upper === 'MEDIUM') return 'medium'
  if (upper === 'LOW') return 'low'
  return null
}

interface RawOsvVulnerability {
  id?: string
  aliases?: string[]
  summary?: string
  details?: string
  severity?: Array<{ type?: string, score?: string }>
  database_specific?: { severity?: string }
  affected?: Array<{
    ranges?: Array<{
      events?: Array<{ fixed?: string }>
    }>
  }>
  references?: Array<{ url?: string }>
}

interface RawOsvGroup {
  ids?: string[]
  max_severity?: string
}

interface RawOsvPackageEntry {
  package?: {
    name?: string
    version?: string
    ecosystem?: string
  }
  vulnerabilities?: RawOsvVulnerability[]
  groups?: RawOsvGroup[]
}

interface RawOsvOutput {
  results?: Array<{
    source?: { path?: string, type?: string }
    packages?: RawOsvPackageEntry[]
  }>
}

function resolveVulnerabilitySeverity(
  vuln: RawOsvVulnerability,
  groupSeverity?: string
): { severity: CveSeverityLevel, cvssScore?: number } {
  if (groupSeverity) {
    const parsed = parseFloat(groupSeverity)
    if (!Number.isNaN(parsed)) {
      return { severity: scoreToSeverity(parsed), cvssScore: parsed }
    }
    const label = normalizeSeverityLabel(groupSeverity)
    if (label) return { severity: label }
  }

  const dbLabel = normalizeSeverityLabel(vuln.database_specific?.severity)
  if (dbLabel) {
    return { severity: dbLabel }
  }

  if (Array.isArray(vuln.severity)) {
    for (const sev of vuln.severity) {
      if (typeof sev.score === 'string') {
        const numeric = parseFloat(sev.score)
        if (!Number.isNaN(numeric) && /^\d+(?:\.\d+)?$/.test(sev.score.trim())) {
          return { severity: scoreToSeverity(numeric), cvssScore: numeric }
        }
      }
    }
  }

  return { severity: 'medium' }
}

function extractFixedVersions(vuln: RawOsvVulnerability): string[] {
  const fixed: string[] = []
  if (!Array.isArray(vuln.affected)) return fixed
  for (const aff of vuln.affected) {
    if (!Array.isArray(aff.ranges)) continue
    for (const range of aff.ranges) {
      if (!Array.isArray(range.events)) continue
      for (const evt of range.events) {
        if (typeof evt.fixed === 'string' && evt.fixed.trim()) {
          fixed.push(evt.fixed.trim())
        }
      }
    }
  }
  return [...new Set(fixed)]
}

function buildGroupSeverityMap(groups: RawOsvGroup[] = []): Map<string, string> {
  const map = new Map<string, string>()
  for (const grp of groups) {
    if (!Array.isArray(grp.ids) || !grp.max_severity) continue
    for (const gid of grp.ids) {
      map.set(gid, grp.max_severity)
    }
  }
  return map
}

function parsePackageFindings(
  pkgEntry: RawOsvPackageEntry,
  defaultSource: CveFindingSource,
  seen: Set<string>,
  brewPackageNames?: Set<string>
): CveFinding[] {
  const pkgName = pkgEntry.package?.name || 'unknown'
  const pkgVersion = pkgEntry.package?.version || 'unknown'
  const ecosystem = pkgEntry.package?.ecosystem || 'unknown'
  const vulns = Array.isArray(pkgEntry.vulnerabilities) ? pkgEntry.vulnerabilities : []
  const groupSeverityById = buildGroupSeverityMap(pkgEntry.groups)
  const resolvedSource: CveFindingSource =
    defaultSource === 'toolchain' &&
    (ecosystem.toLowerCase() === 'homebrew' || brewPackageNames?.has(pkgName))
      ? 'brew'
      : defaultSource

  const findings: CveFinding[] = []
  for (const vuln of vulns) {
    const id = vuln.id || 'UNKNOWN'
    const dedupeKey = `${id}:${pkgName}:${pkgVersion}`
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)

    const aliases = Array.isArray(vuln.aliases) ? vuln.aliases.filter(Boolean) : []
    const cveAlias = aliases.find(a => /^CVE-/i.test(a))
    const displayId = /^CVE-/i.test(id) ? id : (cveAlias || id)
    const { severity, cvssScore } = resolveVulnerabilitySeverity(vuln, groupSeverityById.get(id))
    const references = Array.isArray(vuln.references)
      ? vuln.references.map(r => r.url).filter((u): u is string => Boolean(u)).slice(0, 3)
      : []

    findings.push({
      id,
      displayId,
      aliases,
      severity,
      ...(cvssScore !== undefined ? { cvssScore } : {}),
      packageName: pkgName,
      packageVersion: pkgVersion,
      ecosystem,
      source: resolvedSource,
      summary: (vuln.summary || vuln.details || 'Known vulnerability').split('\n')[0].slice(0, 240),
      fixedVersions: extractFixedVersions(vuln),
      references
    })
  }
  return findings
}

export function parseOsvScannerJson(
  rawJson: string,
  defaultSource: CveFindingSource,
  brewPackageNames?: Set<string>
): CveFinding[] {
  const trimmed = rawJson.trim()
  if (!trimmed) return []

  const parsed = JSON.parse(trimmed) as RawOsvOutput
  if (!Array.isArray(parsed.results)) return []

  const findings: CveFinding[] = []
  const seen = new Set<string>()

  for (const result of parsed.results) {
    if (!Array.isArray(result.packages)) continue
    for (const pkgEntry of result.packages) {
      findings.push(...parsePackageFindings(pkgEntry, defaultSource, seen, brewPackageNames))
    }
  }

  return findings.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity])
}

export function filterCveFindings(
  findings: CveFinding[],
  minSeverity: CveSeverityLevel = 'high',
  ignoredIds: string[] = []
): { findings: CveFinding[], ignoredCount: number } {
  const minRank = SEVERITY_RANK[minSeverity]
  const ignoredSet = new Set(ignoredIds.map(id => id.trim().toUpperCase()).filter(Boolean))
  let ignoredCount = 0

  const filtered = findings.filter((finding) => {
    const candidateIds = [finding.id, finding.displayId, ...finding.aliases]
      .map(id => id.trim().toUpperCase())
    if (candidateIds.some(id => ignoredSet.has(id))) {
      ignoredCount += 1
      return false
    }
    return SEVERITY_RANK[finding.severity] >= minRank
  })

  return { findings: filtered, ignoredCount }
}

function runOsvScanCommand(
  binaryPath: string,
  args: string[],
  runner: CommandRunner
): string {
  const res = runner(binaryPath, args)
  if (res.error) {
    throw res.error
  }
  // osv-scanner exits 0 (no vulns) or 1 (vulns found)
  if (res.status !== 0 && res.status !== 1) {
    const detail = (res.stderr || res.stdout || '').trim()
    throw new Error(`osv-scanner exited with code ${res.status}${detail ? `: ${detail}` : ''}`)
  }
  return res.stdout
}

export function scanWorkspaceWithOsv(
  workspacePath: string,
  options: {
    binaryPath?: string
    runner?: CommandRunner
  } = {}
): CveFinding[] {
  const binaryPath = options.binaryPath || 'osv-scanner'
  const runner = options.runner || defaultOsvRunner
  const resolved = path.resolve(workspacePath)
  const stdout = runOsvScanCommand(
    binaryPath,
    ['scan', 'source', '--format', 'json', '-r', resolved],
    runner
  )
  return parseOsvScannerJson(stdout, 'workspace')
}

export function scanSbomWithOsv(
  sbomPath: string,
  options: {
    binaryPath?: string
    runner?: CommandRunner
    brewPackageNames?: Set<string>
  } = {}
): CveFinding[] {
  const binaryPath = options.binaryPath || 'osv-scanner'
  const runner = options.runner || defaultOsvRunner
  const stdout = runOsvScanCommand(
    binaryPath,
    ['scan', 'source', '--format', 'json', '--sbom', sbomPath],
    runner
  )
  return parseOsvScannerJson(stdout, 'toolchain', options.brewPackageNames)
}
