import * as path from 'path'
import {
  Config,
  getCveSecurityConfig,
  getHalDir,
  loadConfig,
  ResolvedCveSecurityConfig
} from '../config'
import {
  CommandRunner,
  writeToolchainSbom
} from './sbom'
import {
  checkOsvScannerAvailable,
  filterCveFindings,
  getWorkspaceLockfileFingerprint,
  scanSbomWithOsv,
  scanWorkspaceWithOsv
} from './scanner'
import {
  getCombinedIgnoredIds,
  getWorkspaceTargetKey,
  readCveState,
  registerTrackedWorkspace,
  TOOLCHAIN_TARGET_KEY,
  updateTargetScanState,
  writeCveState
} from './state'
import {
  CveFinding,
  CveScanReport
} from './types'

export * from './types'
export * from './sbom'
export * from './scanner'
export * from './state'

export interface RunCveScanOptions {
  workspacePath?: string
  includeToolchain?: boolean
  includeBrew?: boolean
  config?: Config
  configPath?: string
  halDir?: string
  runner?: CommandRunner
  registerWorkspace?: boolean
}

export function runCveScan(options: RunCveScanOptions = {}): CveScanReport {
  const halDir = options.halDir || getHalDir()
  const config = options.config || loadConfig(options.configPath)
  const cveConfig: ResolvedCveSecurityConfig = getCveSecurityConfig(config)
  const workspacePath = path.resolve(options.workspacePath || process.cwd())
  const scannedAt = new Date().toISOString()

  if (options.registerWorkspace !== false) {
    registerTrackedWorkspace(workspacePath, halDir)
  }

  const osvScanner = checkOsvScannerAvailable(cveConfig.osvScannerPath, options.runner)
  let state = readCveState(halDir)
  state.osvScannerAvailable = osvScanner.available

  if (!osvScanner.available) {
    writeCveState(state, halDir)
    return {
      workspacePath,
      osvScanner,
      scannedAt,
      workspaceFindings: [],
      toolchainFindings: [],
      newFindings: [],
      totalFindings: 0,
      ignoredCount: 0
    }
  }

  const ignoredIds = getCombinedIgnoredIds(cveConfig.ignoredCves, state)
  const newFindings: CveFinding[] = []
  let workspaceFindings: CveFinding[] = []
  let toolchainFindings: CveFinding[] = []
  let ignoredCount = 0

  if (cveConfig.scanWorkspace) {
    const { fingerprint } = getWorkspaceLockfileFingerprint(workspacePath)
    const rawWorkspaceFindings = scanWorkspaceWithOsv(workspacePath, {
      binaryPath: osvScanner.binaryPath,
      runner: options.runner
    })
    const filtered = filterCveFindings(rawWorkspaceFindings, cveConfig.minSeverity, ignoredIds)
    workspaceFindings = filtered.findings
    ignoredCount += filtered.ignoredCount

    const updated = updateTargetScanState(
      state,
      getWorkspaceTargetKey(workspacePath),
      workspaceFindings,
      fingerprint,
      { targetPath: workspacePath, now: scannedAt }
    )
    state = updated.state
    newFindings.push(...updated.newFindings)
  }

  const includeToolchain = options.includeToolchain ?? cveConfig.scanToolchain
  const includeBrew = options.includeBrew ?? cveConfig.scanBrew

  if (includeToolchain || includeBrew) {
    const sbom = writeToolchainSbom({
      halDir,
      includeToolchain,
      includeBrew,
      runner: options.runner
    })
    const brewNames = new Set(sbom.components.filter(c => c.source === 'brew').map(c => c.name))
    let rawToolchainFindings: CveFinding[] = []
    if (sbom.components.length > 0) {
      rawToolchainFindings = scanSbomWithOsv(sbom.path, {
        binaryPath: osvScanner.binaryPath,
        runner: options.runner,
        brewPackageNames: brewNames
      })
    }
    const filtered = filterCveFindings(rawToolchainFindings, cveConfig.minSeverity, ignoredIds)
    toolchainFindings = filtered.findings
    ignoredCount += filtered.ignoredCount

    const updated = updateTargetScanState(
      state,
      TOOLCHAIN_TARGET_KEY,
      toolchainFindings,
      sbom.fingerprint,
      { now: scannedAt }
    )
    state = updated.state
    newFindings.push(...updated.newFindings)
  }

  writeCveState(state, halDir)

  return {
    workspacePath,
    osvScanner,
    scannedAt,
    workspaceFindings,
    toolchainFindings,
    newFindings,
    totalFindings: workspaceFindings.length + toolchainFindings.length,
    ignoredCount
  }
}

export interface CachedCveSummary {
  osvScannerAvailable?: boolean
  workspaceFindings: CveFinding[]
  toolchainFindings: CveFinding[]
  lastScannedAt?: string
}

export function getCachedCveSummary(options: {
  workspacePath?: string
  halDir?: string
  config?: Config
  configPath?: string
} = {}): CachedCveSummary {
  const halDir = options.halDir || getHalDir()
  const config = options.config || loadConfig(options.configPath)
  const cveConfig = getCveSecurityConfig(config)
  const state = readCveState(halDir)
  const ignoredIds = getCombinedIgnoredIds(cveConfig.ignoredCves, state)
  const wsKey = getWorkspaceTargetKey(options.workspacePath || process.cwd())

  const wsTarget = state.targets[wsKey]
  const tcTarget = state.targets[TOOLCHAIN_TARGET_KEY]

  const workspaceFindings = wsTarget
    ? filterCveFindings(wsTarget.findings, cveConfig.minSeverity, ignoredIds).findings
    : []
  const toolchainFindings = tcTarget
    ? filterCveFindings(tcTarget.findings, cveConfig.minSeverity, ignoredIds).findings
    : []

  return {
    ...(typeof state.osvScannerAvailable === 'boolean' ? { osvScannerAvailable: state.osvScannerAvailable } : {}),
    workspaceFindings,
    toolchainFindings,
    lastScannedAt: wsTarget?.lastScannedAt || tcTarget?.lastScannedAt
  }
}
