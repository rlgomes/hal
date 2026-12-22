import * as fs from 'fs'
import * as path from 'path'
import { getHalDir } from '../config'
import {
  CveFinding,
  CveState,
  IgnoredCveEntry
} from './types'

export function getSecurityDir(halDir?: string): string {
  return path.join(halDir || getHalDir(), 'security')
}

export function getCveStatePath(halDir?: string): string {
  return path.join(getSecurityDir(halDir), 'cve-state.json')
}

export function getCveWorkspacesPath(halDir?: string): string {
  return path.join(getSecurityDir(halDir), 'cve-workspaces.json')
}

export function getCveTriggerPath(halDir?: string): string {
  return path.join(getSecurityDir(halDir), 'cve-trigger.json')
}

export interface CveTriggerPayload {
  workspacePath: string
  reason: string
  triggeredAt: string
}

export function triggerCveRescan(workspacePath: string, reason: string, halDir?: string): CveTriggerPayload {
  const triggerPath = getCveTriggerPath(halDir)
  const payload: CveTriggerPayload = {
    workspacePath: path.resolve(workspacePath),
    reason,
    triggeredAt: new Date().toISOString()
  }
  fs.mkdirSync(path.dirname(triggerPath), { recursive: true })
  fs.writeFileSync(triggerPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  return payload
}

export function readCveTrigger(halDir?: string): CveTriggerPayload | null {
  const triggerPath = getCveTriggerPath(halDir)
  if (!fs.existsSync(triggerPath)) return null
  try {
    const parsed = JSON.parse(fs.readFileSync(triggerPath, 'utf8')) as Partial<CveTriggerPayload>
    if (typeof parsed.workspacePath !== 'string' || typeof parsed.triggeredAt !== 'string') {
      return null
    }
    return {
      workspacePath: parsed.workspacePath,
      reason: typeof parsed.reason === 'string' ? parsed.reason : 'trigger',
      triggeredAt: parsed.triggeredAt
    }
  } catch {
    return null
  }
}

export function getWorkspaceTargetKey(workspacePath: string): string {
  return `workspace:${path.resolve(workspacePath)}`
}

export const TOOLCHAIN_TARGET_KEY = 'toolchain'

function createEmptyState(): CveState {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    ignored: [],
    targets: {}
  }
}

export function readCveState(halDir?: string): CveState {
  const statePath = getCveStatePath(halDir)
  if (!fs.existsSync(statePath)) {
    return createEmptyState()
  }
  const raw = fs.readFileSync(statePath, 'utf8')
  const parsed = JSON.parse(raw) as Partial<CveState>
  return {
    version: typeof parsed.version === 'number' ? parsed.version : 1,
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
    ...(typeof parsed.osvScannerAvailable === 'boolean' ? { osvScannerAvailable: parsed.osvScannerAvailable } : {}),
    ...(typeof parsed.osvScannerMissingNotifiedAt === 'string' ? { osvScannerMissingNotifiedAt: parsed.osvScannerMissingNotifiedAt } : {}),
    ignored: Array.isArray(parsed.ignored) ? parsed.ignored : [],
    targets: parsed.targets && typeof parsed.targets === 'object' ? parsed.targets : {}
  }
}

export function writeCveState(state: CveState, halDir?: string): void {
  const statePath = getCveStatePath(halDir)
  fs.mkdirSync(path.dirname(statePath), { recursive: true })
  const next: CveState = {
    ...state,
    updatedAt: new Date().toISOString()
  }
  fs.writeFileSync(statePath, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
}

export function updateTargetScanState(
  state: CveState,
  targetKey: string,
  findings: CveFinding[],
  fingerprint: string,
  options: { targetPath?: string, now?: string } = {}
): { state: CveState, newFindings: CveFinding[] } {
  const now = options.now || new Date().toISOString()
  const prevTarget = state.targets[targetKey]
  const prevByKey = new Map<string, CveFinding>()
  if (prevTarget) {
    for (const prev of prevTarget.findings) {
      prevByKey.set(`${prev.id}:${prev.packageName}:${prev.packageVersion}`, prev)
    }
  }

  const newFindings: CveFinding[] = []
  const stampedFindings = findings.map((finding) => {
    const key = `${finding.id}:${finding.packageName}:${finding.packageVersion}`
    const existing = prevByKey.get(key)
    if (!existing) {
      newFindings.push(finding)
    }
    return {
      ...finding,
      firstSeenAt: existing?.firstSeenAt || now,
      lastSeenAt: now
    }
  })

  const nextState: CveState = {
    ...state,
    updatedAt: now,
    targets: {
      ...state.targets,
      [targetKey]: {
        targetKey,
        ...(options.targetPath ? { targetPath: options.targetPath } : {}),
        fingerprint,
        lastScannedAt: now,
        findings: stampedFindings
      }
    }
  }

  return { state: nextState, newFindings }
}

export function registerTrackedWorkspace(workspacePath: string, halDir?: string): string[] {
  const resolved = path.resolve(workspacePath)
  const filePath = getCveWorkspacesPath(halDir)
  let workspaces: string[] = []
  if (fs.existsSync(filePath)) {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    if (Array.isArray(parsed)) {
      workspaces = parsed.filter((item): item is string => typeof item === 'string')
    }
  }
  if (!workspaces.includes(resolved)) {
    workspaces.push(resolved)
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(filePath, `${JSON.stringify(workspaces, null, 2)}\n`, 'utf8')
  }
  return workspaces
}

export function listTrackedWorkspaces(halDir?: string): string[] {
  const baseDir = halDir || getHalDir()
  const workspaces = new Set<string>()

  const regPath = getCveWorkspacesPath(baseDir)
  if (fs.existsSync(regPath)) {
    const parsed = JSON.parse(fs.readFileSync(regPath, 'utf8'))
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (typeof entry === 'string' && fs.existsSync(entry)) {
          workspaces.add(path.resolve(entry))
        }
      }
    }
  }

  const sessionsDir = path.join(baseDir, 'sessions')
  if (fs.existsSync(sessionsDir)) {
    for (const entry of fs.readdirSync(sessionsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const metaPath = path.join(sessionsDir, entry.name, 'session.json')
      if (!fs.existsSync(metaPath)) continue
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as { cwd?: string }
        if (typeof meta.cwd === 'string' && meta.cwd.trim() && fs.existsSync(meta.cwd)) {
          workspaces.add(path.resolve(meta.cwd))
        }
      } catch {
        // Skip malformed session metadata
      }
    }
  }

  return [...workspaces]
}

export function ignoreCveId(
  cveId: string,
  reason?: string,
  halDir?: string
): { added: boolean, entry: IgnoredCveEntry } {
  const normalized = cveId.trim().toUpperCase()
  if (!normalized) {
    throw new Error('CVE ID cannot be empty.')
  }
  const state = readCveState(halDir)
  const existing = state.ignored.find(i => i.id.toUpperCase() === normalized)
  if (existing) {
    return { added: false, entry: existing }
  }
  const entry: IgnoredCveEntry = {
    id: normalized,
    ...(reason?.trim() ? { reason: reason.trim() } : {}),
    ignoredAt: new Date().toISOString()
  }
  state.ignored.push(entry)
  writeCveState(state, halDir)
  return { added: true, entry }
}

export function unignoreCveId(cveId: string, halDir?: string): boolean {
  const normalized = cveId.trim().toUpperCase()
  const state = readCveState(halDir)
  const next = state.ignored.filter(i => i.id.toUpperCase() !== normalized)
  if (next.length === state.ignored.length) {
    return false
  }
  state.ignored = next
  writeCveState(state, halDir)
  return true
}

export function getCombinedIgnoredIds(configIgnored: string[], state: CveState): string[] {
  return [...new Set([
    ...configIgnored.map(id => id.trim().toUpperCase()),
    ...state.ignored.map(i => i.id.trim().toUpperCase())
  ].filter(Boolean))]
}
