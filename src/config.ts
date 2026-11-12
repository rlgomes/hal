import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import * as YAML from 'yaml'

export interface PermissionsConfig {
  auto_run?: string[]
  autoRun?: string[]
  allowed_commands?: string[]
  allowedCommands?: string[]
  commands?: string[] | {
    auto_run?: string[]
    autoRun?: string[]
    allow?: string[]
    allowed_commands?: string[]
    [key: string]: unknown
  }
  [key: string]: unknown
}

export interface SecurityConfig {
  enabled?: boolean
  alert_on_harmful?: boolean
  alertOnHarmful?: boolean
  detect_homoglyphs?: boolean
  detectHomoglyphs?: boolean
  detect_invisible?: boolean
  detectInvisible?: boolean
  detect_pastejacking?: boolean
  detectPastejacking?: boolean
  blocked_commands?: string[]
  blockedCommands?: string[]
  dangerous_patterns?: string[]
  dangerousPatterns?: string[]
  [key: string]: unknown
}

export interface ResolvedSecurityConfig {
  enabled: boolean
  alertOnHarmful: boolean
  detectHomoglyphs: boolean
  detectInvisible: boolean
  detectPastejacking: boolean
  blockedCommands: string[]
  dangerousPatterns: string[]
}

export function getSecurityConfig(config?: Config | SecurityConfig): ResolvedSecurityConfig {
  const sec: SecurityConfig = (config && 'security' in config ? ((config as Config).security || {}) : (config as SecurityConfig || {}))
  const enabled = sec.enabled !== false
  const alertOnHarmful = sec.alertOnHarmful !== false && sec.alert_on_harmful !== false
  const detectHomoglyphs = sec.detectHomoglyphs !== false && sec.detect_homoglyphs !== false
  const detectInvisible = sec.detectInvisible !== false && sec.detect_invisible !== false
  const detectPastejacking = sec.detectPastejacking !== false && sec.detect_pastejacking !== false
  const blockedList: string[] = []
  const patternList: string[] = []

  if (Array.isArray(sec.blockedCommands)) {
    blockedList.push(...sec.blockedCommands)
  }
  if (Array.isArray(sec.blocked_commands)) {
    blockedList.push(...sec.blocked_commands)
  }

  if (Array.isArray(sec.dangerousPatterns)) {
    patternList.push(...sec.dangerousPatterns)
  }
  if (Array.isArray(sec.dangerous_patterns)) {
    patternList.push(...sec.dangerous_patterns)
  }

  return {
    enabled,
    alertOnHarmful,
    detectHomoglyphs,
    detectInvisible,
    detectPastejacking,
    blockedCommands: [...new Set(blockedList.map(s => s.trim()).filter(Boolean))],
    dangerousPatterns: [...new Set(patternList.map(s => s.trim()).filter(Boolean))]
  }
}

export interface DiagnosticsConfig {
  enabled?: boolean
  auto_diagnose?: boolean
  autoDiagnose?: boolean
  shortcut?: string
  [key: string]: unknown
}

export interface ResolvedDiagnosticsConfig {
  enabled: boolean
  autoDiagnose: boolean
  shortcut?: string
}

export function getDiagnosticsConfig(config?: Config | DiagnosticsConfig): ResolvedDiagnosticsConfig {
  const diag: DiagnosticsConfig = (config && 'diagnostics' in config ? ((config as Config).diagnostics || {}) : (config as DiagnosticsConfig || {}))
  const enabled = diag.enabled !== false
  const autoDiagnose = diag.autoDiagnose !== false && diag.auto_diagnose !== false
  const shortcut = diag.shortcut !== undefined ? diag.shortcut : 'none'

  return {
    enabled,
    autoDiagnose,
    shortcut
  }
}

export interface RoutinesConfig {
  log_retention_days?: number
  logRetentionDays?: number
  [key: string]: unknown
}

export interface ResolvedRoutinesConfig {
  logRetentionDays: number
}

export function getRoutinesConfig(config?: Config | RoutinesConfig): ResolvedRoutinesConfig {
  const routines: RoutinesConfig = (config && 'routines' in config ? ((config as Config).routines || {}) : (config as RoutinesConfig || {}))
  let retention = routines.logRetentionDays ?? routines.log_retention_days
  if (typeof retention !== 'number' || isNaN(retention) || retention < 0) {
    retention = 7
  }
  return {
    logRetentionDays: retention
  }
}

export interface Config {
  model?: string
  showThinking?: boolean
  shortcut?: string
  permissions?: PermissionsConfig
  security?: SecurityConfig
  diagnostics?: DiagnosticsConfig
  routines?: RoutinesConfig
}

export const HAL_DIR_ENV = 'HAL_CONFIG'

export const DEFAULT_SETTINGS_TEMPLATE = `# Hal configuration file

# Default model (optional)
# model: gemini/gemini-2.5-flash

# Show LLM thinking process (optional)
# showThinking: false

# Quick activation shortcut (default: alt+h)
shortcut: alt+h

# Permissions configuration
permissions:
  # Commands that can be automatically executed without user confirmation
  auto_run:
    - ls
    - whoami
    - pwd

# Security configuration (Security-minded agent protection)
security:
  # Protect against harmful commands and homoglyph attacks
  enabled: true
  alert_on_harmful: true
  detect_homoglyphs: true
  detect_invisible: true
  detect_pastejacking: true

# Diagnostics configuration (Automatic command failure assistance)
diagnostics:
  # Automatically diagnose command failures and suggest fixes
  enabled: true
  auto_diagnose: true

# Routines configuration (Recurring background tasks)
routines:
  # Days to retain daily execution logs for routines (default: 7)
  log_retention_days: 7
`

export function getHalDir(): string {
  return process.env[HAL_DIR_ENV] || path.join(os.homedir(), '.hal')
}

export function parseShortcutToSequence(shortcut?: string): string | null {
  if (!shortcut || shortcut === 'none') return null

  const lower = shortcut.toLowerCase()
  if (lower.startsWith('ctrl+')) {
    const char = lower.slice(5)
    if (char.length === 1 && char >= 'a' && char <= 'z') {
      // ctrl+a maps to \x01, ctrl+z maps to \x1a
      const code = char.charCodeAt(0) - 'a'.charCodeAt(0) + 1
      return String.fromCharCode(code)
    }
  } else if (lower.startsWith('alt+')) {
    const char = lower.slice(4)
    if (char.length === 1) {
      // alt+a maps to \x1ba
      return '\x1b' + char
    }
  }
  return null
}

export function setHalDir(dir: string): void {
  process.env[HAL_DIR_ENV] = dir
}

export function getConfigPath(): string {
  return process.env.HAL_CONFIG_FILE || path.join(getHalDir(), 'settings.yaml')
}

export function ensureSettingsFile(dir?: string): string {
  const targetDir = dir || getHalDir()
  const settingsPath = path.join(targetDir, 'settings.yaml')
  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true })
  }
  if (!fs.existsSync(settingsPath)) {
    fs.writeFileSync(settingsPath, DEFAULT_SETTINGS_TEMPLATE)
  }
  return settingsPath
}

export function loadConfig(): Config {
  const configFile = getConfigPath()
  if (!fs.existsSync(configFile)) {
    return {}
  }

  const fileContent = fs.readFileSync(configFile, 'utf-8')
  return YAML.parse(fileContent) || {}
}

export function getAutoRunCommands(permissions?: PermissionsConfig): string[] {
  if (!permissions) return []
  const list: string[] = []

  const addItems = (items: unknown) => {
    if (Array.isArray(items)) {
      for (const item of items) {
        if (typeof item === 'string') {
          list.push(item.trim())
        }
      }
    }
  }

  addItems(permissions.auto_run)
  addItems(permissions.autoRun)
  addItems(permissions.allowed_commands)
  addItems(permissions.allowedCommands)

  if (Array.isArray(permissions.commands)) {
    addItems(permissions.commands)
  } else if (permissions.commands && typeof permissions.commands === 'object') {
    addItems(permissions.commands.auto_run)
    addItems(permissions.commands.autoRun)
    addItems(permissions.commands.allow)
    addItems(permissions.commands.allowed_commands)
  }

  return [...new Set(list.filter(Boolean))]
}

export function isCommandAllowed(command: string, permissions?: PermissionsConfig): boolean {
  if (!command || typeof command !== 'string') return false
  const trimmed = command.trim()
  if (!trimmed) return false

  const autoRunList = getAutoRunCommands(permissions)
  if (autoRunList.length === 0) return false

  const dangerousPatterns = /[;&|`$\n><]/
  if (dangerousPatterns.test(trimmed)) {
    return false
  }

  const tokens = trimmed.split(/\s+/)
  const firstToken = tokens[0]
  const baseCommand = path.basename(firstToken)

  return autoRunList.some(allowed => {
    const allowedTrimmed = allowed.trim()
    if (!allowedTrimmed) return false

    if (trimmed === allowedTrimmed) return true
    if (trimmed.startsWith(allowedTrimmed + ' ')) return true
    if (firstToken === allowedTrimmed) return true
    if (baseCommand === allowedTrimmed) return true

    return false
  })
}


