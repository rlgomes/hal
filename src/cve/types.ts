import { CveSeverityLevel } from '../config'

export type CveFindingSource = 'workspace' | 'toolchain' | 'brew'

export interface CveFinding {
  id: string
  displayId: string
  aliases: string[]
  severity: CveSeverityLevel
  cvssScore?: number
  packageName: string
  packageVersion: string
  ecosystem: string
  source: CveFindingSource
  summary: string
  fixedVersions: string[]
  references: string[]
  firstSeenAt?: string
  lastSeenAt?: string
}

export interface OsvScannerAvailability {
  available: boolean
  binaryPath: string
  version?: string
  installHint: string
  disableHint: string
}

export interface DetectedComponent {
  name: string
  version: string
  ecosystem: string
  purl: string
  source: 'toolchain' | 'brew'
}

export interface CveTargetScanState {
  targetKey: string
  targetPath?: string
  fingerprint: string
  lastScannedAt: string
  findings: CveFinding[]
}

export interface IgnoredCveEntry {
  id: string
  reason?: string
  ignoredAt: string
}

export interface CveState {
  version: number
  updatedAt: string
  osvScannerAvailable?: boolean
  osvScannerMissingNotifiedAt?: string
  ignored: IgnoredCveEntry[]
  targets: Record<string, CveTargetScanState>
}

export interface CveServiceStatus {
  running: boolean
  pid?: number
  startedAt?: string
  lastCycleAt?: string
  intervalMinutes?: number
  osvScannerAvailable: boolean
  trackedWorkspaces: string[]
  logFile?: string
}

export interface CveScanReport {
  workspacePath: string
  osvScanner: OsvScannerAvailability
  scannedAt: string
  workspaceFindings: CveFinding[]
  toolchainFindings: CveFinding[]
  newFindings: CveFinding[]
  totalFindings: number
  ignoredCount: number
}
