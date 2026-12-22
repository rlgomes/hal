import { spawnSync } from 'child_process'
import * as crypto from 'crypto'
import * as fs from 'fs'
import * as path from 'path'
import { getHalDir } from '../config'
import { DetectedComponent } from './types'

export type CommandRunner = (
  command: string,
  args: string[]
) => { status: number | null, stdout: string, stderr: string, error?: Error }

function defaultCommandRunner(command: string, args: string[]) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: 5000
  })
  return {
    status: result.status,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
    error: result.error
  }
}

function extractSemver(raw: string): string | null {
  const match = raw.match(/(?:^|[^0-9.])v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/)
  if (match) return match[1]
  const twoPart = raw.match(/(?:^|[^0-9.])v?(\d+\.\d+)\b/)
  return twoPart ? `${twoPart[1]}.0` : null
}

interface ToolchainSpec {
  name: string
  command: string
  args: string[]
  ecosystem: string
  buildPurl: (version: string) => string
}

const TOOLCHAIN_SPECS: ToolchainSpec[] = [
  {
    name: 'node',
    command: 'node',
    args: ['--version'],
    ecosystem: 'Node.js',
    buildPurl: (v) => `pkg:npm/node@${v}`
  },
  {
    name: 'npm',
    command: 'npm',
    args: ['--version'],
    ecosystem: 'npm',
    buildPurl: (v) => `pkg:npm/npm@${v}`
  },
  {
    name: 'typescript',
    command: 'tsc',
    args: ['--version'],
    ecosystem: 'npm',
    buildPurl: (v) => `pkg:npm/typescript@${v}`
  },
  {
    name: 'python3',
    command: 'python3',
    args: ['--version'],
    ecosystem: 'Python',
    buildPurl: (v) => `pkg:generic/python@${v}`
  },
  {
    name: 'git',
    command: 'git',
    args: ['--version'],
    ecosystem: 'Git',
    buildPurl: (v) => `pkg:generic/git@${v}`
  },
  {
    name: 'docker',
    command: 'docker',
    args: ['--version'],
    ecosystem: 'Docker',
    buildPurl: (v) => `pkg:generic/docker@${v}`
  }
]

export function detectToolchainComponents(runner: CommandRunner = defaultCommandRunner): DetectedComponent[] {
  const components: DetectedComponent[] = []
  for (const spec of TOOLCHAIN_SPECS) {
    const res = runner(spec.command, spec.args)
    if (res.error || res.status !== 0) continue
    const combined = `${res.stdout}\n${res.stderr}`.trim()
    const version = extractSemver(combined)
    if (!version) continue
    components.push({
      name: spec.name,
      version,
      ecosystem: spec.ecosystem,
      purl: spec.buildPurl(version),
      source: 'toolchain'
    })
  }
  return components
}

export function parseBrewVersionsOutput(output: string): DetectedComponent[] {
  const components: DetectedComponent[] = []
  const lines = output.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  for (const line of lines) {
    const parts = line.split(/\s+/)
    if (parts.length < 2) continue
    const name = parts[0]
    const rawVersion = parts[parts.length - 1]
    const cleanVersion = rawVersion.replace(/_\d+$/, '')
    if (!name || !cleanVersion) continue
    components.push({
      name,
      version: cleanVersion,
      ecosystem: 'Homebrew',
      purl: `pkg:brew/${encodeURIComponent(name)}@${encodeURIComponent(cleanVersion)}`,
      source: 'brew'
    })
  }
  return components
}

export function detectBrewComponents(runner: CommandRunner = defaultCommandRunner): DetectedComponent[] {
  const res = runner('brew', ['list', '--versions'])
  if (res.error || res.status !== 0) {
    return []
  }
  return parseBrewVersionsOutput(res.stdout)
}

export function buildCycloneDxSbom(components: DetectedComponent[]) {
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    version: 1,
    components: components.map(comp => ({
      type: 'application',
      name: comp.name,
      version: comp.version,
      purl: comp.purl
    }))
  }
}

export function computeComponentsFingerprint(components: DetectedComponent[]): string {
  const normalized = [...components]
    .sort((a, b) => `${a.source}:${a.name}:${a.version}`.localeCompare(`${b.source}:${b.name}:${b.version}`))
    .map(c => `${c.source}:${c.name}@${c.version}`)
    .join('\n')
  return crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 16)
}

export function writeToolchainSbom(options: {
  halDir?: string
  includeToolchain?: boolean
  includeBrew?: boolean
  runner?: CommandRunner
} = {}): { path: string, components: DetectedComponent[], fingerprint: string } {
  const halDir = options.halDir || getHalDir()
  const runner = options.runner || defaultCommandRunner
  const components: DetectedComponent[] = []

  if (options.includeToolchain !== false) {
    components.push(...detectToolchainComponents(runner))
  }
  if (options.includeBrew !== false) {
    components.push(...detectBrewComponents(runner))
  }

  const securityDir = path.join(halDir, 'security')
  fs.mkdirSync(securityDir, { recursive: true })
  const sbomPath = path.join(securityDir, 'toolchain-sbom.cdx.json')
  const sbom = buildCycloneDxSbom(components)
  fs.writeFileSync(sbomPath, `${JSON.stringify(sbom, null, 2)}\n`, 'utf8')

  return {
    path: sbomPath,
    components,
    fingerprint: computeComponentsFingerprint(components)
  }
}
