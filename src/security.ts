import chalk from 'chalk'
import stripAnsi from 'strip-ansi'
import {
  Config,
  SecurityConfig,
  ResolvedSecurityConfig,
  getSecurityConfig
} from './config'
import { LLM } from './llm'
import {
  HumanMessage,
  SystemMessage
} from '@langchain/core/messages'

export type SecurityRiskLevel = 'none' | 'low' | 'medium' | 'high' | 'critical'

export interface SecurityIssue {
  type: 'homoglyph' | 'invisible_character' | 'bidi_override' | 'pastejacking' | 'destructive_command' | 'pipe_to_shell' | 'sensitive_file_access' | 'custom_pattern' | 'blocked_command' | 'llm_flagged'
  risk: SecurityRiskLevel
  message: string
  details?: string
  character?: string
  position?: number
  resembles?: string
  codePoint?: string
}

export interface SecurityCheckResult {
  isSafe: boolean
  riskLevel: SecurityRiskLevel
  issues: SecurityIssue[]
  warningSummary: string
  normalizedCommand?: string
  suggestedAction?: string
}

export interface HomoglyphInfo {
  resembles: string
  name: string
}

export const HOMOGLYPH_MAP: Record<string, HomoglyphInfo> = {
  // Cyrillic small letters
  '\u0430': { resembles: 'a', name: 'Cyrillic Small Letter A' },
  '\u0410': { resembles: 'A', name: 'Cyrillic Capital Letter A' },
  '\u0431': { resembles: 'b', name: 'Cyrillic Small Letter Be' },
  '\u0441': { resembles: 'c', name: 'Cyrillic Small Letter Es' },
  '\u0421': { resembles: 'C', name: 'Cyrillic Capital Letter Es' },
  '\u0434': { resembles: 'd', name: 'Cyrillic Small Letter De' },
  '\u0435': { resembles: 'e', name: 'Cyrillic Small Letter Ie' },
  '\u0415': { resembles: 'E', name: 'Cyrillic Capital Letter Ie' },
  '\u04BB': { resembles: 'h', name: 'Cyrillic Small Letter Shha' },
  '\u0456': { resembles: 'i', name: 'Cyrillic Small Letter Byelorussian-Ukrainian I' },
  '\u0406': { resembles: 'I', name: 'Cyrillic Capital Letter Byelorussian-Ukrainian I' },
  '\u0458': { resembles: 'j', name: 'Cyrillic Small Letter Je' },
  '\u0408': { resembles: 'J', name: 'Cyrillic Capital Letter Je' },
  '\u043A': { resembles: 'k', name: 'Cyrillic Small Letter Ka' },
  '\u041A': { resembles: 'K', name: 'Cyrillic Capital Letter Ka' },
  '\u043C': { resembles: 'm', name: 'Cyrillic Small Letter Em' },
  '\u041C': { resembles: 'M', name: 'Cyrillic Capital Letter Em' },
  '\u043D': { resembles: 'H', name: 'Cyrillic Capital Letter En' },
  '\u043E': { resembles: 'o', name: 'Cyrillic Small Letter O' },
  '\u041E': { resembles: 'O', name: 'Cyrillic Capital Letter O' },
  '\u0440': { resembles: 'p', name: 'Cyrillic Small Letter Er' },
  '\u0420': { resembles: 'P', name: 'Cyrillic Capital Letter Er' },
  '\u0455': { resembles: 's', name: 'Cyrillic Small Letter Dze' },
  '\u0405': { resembles: 'S', name: 'Cyrillic Capital Letter Dze' },
  '\u0442': { resembles: 't', name: 'Cyrillic Small Letter Te' },
  '\u0422': { resembles: 'T', name: 'Cyrillic Capital Letter Te' },
  '\u0443': { resembles: 'y', name: 'Cyrillic Small Letter U' },
  '\u0423': { resembles: 'Y', name: 'Cyrillic Capital Letter U' },
  '\u0445': { resembles: 'x', name: 'Cyrillic Small Letter Ha' },
  '\u0425': { resembles: 'X', name: 'Cyrillic Capital Letter Ha' },
  '\u0457': { resembles: 'ï', name: 'Cyrillic Small Letter Yi' },
  '\u0412': { resembles: 'B', name: 'Cyrillic Capital Letter Ve' },
  // Greek lookalikes
  '\u03B1': { resembles: 'a', name: 'Greek Small Letter Alpha' },
  '\u0391': { resembles: 'A', name: 'Greek Capital Letter Alpha' },
  '\u03B2': { resembles: 'b', name: 'Greek Small Letter Beta' },
  '\u0392': { resembles: 'B', name: 'Greek Capital Letter Beta' },
  '\u03B5': { resembles: 'e', name: 'Greek Small Letter Epsilon' },
  '\u0395': { resembles: 'E', name: 'Greek Capital Letter Epsilon' },
  '\u03B7': { resembles: 'n', name: 'Greek Small Letter Eta' },
  '\u0397': { resembles: 'H', name: 'Greek Capital Letter Eta' },
  '\u03B9': { resembles: 'i', name: 'Greek Small Letter Iota' },
  '\u0399': { resembles: 'I', name: 'Greek Capital Letter Iota' },
  '\u03BA': { resembles: 'k', name: 'Greek Small Letter Kappa' },
  '\u039A': { resembles: 'K', name: 'Greek Capital Letter Kappa' },
  '\u03BD': { resembles: 'v', name: 'Greek Small Letter Nu' },
  '\u03BF': { resembles: 'o', name: 'Greek Small Letter Omicron' },
  '\u039F': { resembles: 'O', name: 'Greek Capital Letter Omicron' },
  '\u03C1': { resembles: 'p', name: 'Greek Small Letter Rho' },
  '\u03A1': { resembles: 'P', name: 'Greek Capital Letter Rho' },
  '\u03C4': { resembles: 't', name: 'Greek Small Letter Tau' },
  '\u03A4': { resembles: 'T', name: 'Greek Capital Letter Tau' },
  '\u03C5': { resembles: 'u', name: 'Greek Small Letter Upsilon' },
  '\u03A5': { resembles: 'Y', name: 'Greek Capital Letter Upsilon' },
  '\u03C7': { resembles: 'x', name: 'Greek Small Letter Chi' },
  '\u03A7': { resembles: 'X', name: 'Greek Capital Letter Chi' },
  // Confusable dashes and hyphens
  '\u2010': { resembles: '-', name: 'Hyphen' },
  '\u2011': { resembles: '-', name: 'Non-Breaking Hyphen' },
  '\u2012': { resembles: '-', name: 'Figure Dash' },
  '\u2013': { resembles: '-', name: 'En Dash' },
  '\u2014': { resembles: '-', name: 'Em Dash' },
  '\u2015': { resembles: '-', name: 'Horizontal Bar' },
  '\u2212': { resembles: '-', name: 'Minus Sign' },
  '\uFE63': { resembles: '-', name: 'Small Hyphen-Minus' },
  '\uFF0D': { resembles: '-', name: 'Fullwidth Hyphen-Minus' },
  // Confusable slashes
  '\u2044': { resembles: '/', name: 'Fraction Slash' },
  '\u2215': { resembles: '/', name: 'Division Slash' },
  '\uFF0F': { resembles: '/', name: 'Fullwidth Solidus' },
  // Confusable quotes
  '\u2018': { resembles: "'", name: 'Left Single Quotation Mark' },
  '\u2019': { resembles: "'", name: 'Right Single Quotation Mark' },
  '\u201A': { resembles: "'", name: 'Single Low-9 Quotation Mark' },
  '\u201B': { resembles: "'", name: 'Single High-Reversed-9 Quotation Mark' },
  '\u201C': { resembles: '"', name: 'Left Double Quotation Mark' },
  '\u201D': { resembles: '"', name: 'Right Double Quotation Mark' },
  // Confusable spaces
  '\u00A0': { resembles: ' ', name: 'Non-Breaking Space' },
  '\u2000': { resembles: ' ', name: 'En Quad' },
  '\u2001': { resembles: ' ', name: 'Em Quad' },
  '\u2002': { resembles: ' ', name: 'En Space' },
  '\u2003': { resembles: ' ', name: 'Em Space' },
  '\u2004': { resembles: ' ', name: 'Three-Per-Em Space' },
  '\u2005': { resembles: ' ', name: 'Four-Per-Em Space' },
  '\u2006': { resembles: ' ', name: 'Six-Per-Em Space' },
  '\u2007': { resembles: ' ', name: 'Figure Space' },
  '\u2008': { resembles: ' ', name: 'Punctuation Space' },
  '\u2009': { resembles: ' ', name: 'Thin Space' },
  '\u200A': { resembles: ' ', name: 'Hair Space' },
  '\u202F': { resembles: ' ', name: 'Narrow No-Break Space' },
  '\u205F': { resembles: ' ', name: 'Medium Mathematical Space' },
  '\u3000': { resembles: ' ', name: 'Ideographic Space' }
}

export const INVISIBLE_CHARS: Record<string, string> = {
  '\u200B': 'Zero-Width Space',
  '\u200C': 'Zero-Width Non-Joiner',
  '\u200D': 'Zero-Width Joiner',
  '\u2060': 'Word Joiner',
  '\uFEFF': 'Zero-Width No-Break Space (BOM)',
  '\u00AD': 'Soft Hyphen',
  '\u200E': 'Left-to-Right Mark',
  '\u200F': 'Right-to-Left Mark'
}

export const BIDI_OVERRIDES: Record<string, string> = {
  '\u202A': 'Left-to-Right Embedding (LRE)',
  '\u202B': 'Right-to-Left Embedding (RLE)',
  '\u202C': 'Pop Directional Formatting (PDF)',
  '\u202D': 'Left-to-Right Override (LRO)',
  '\u202E': 'Right-to-Left Override (RLO)',
  '\u2066': 'Left-to-Right Isolate (LRI)',
  '\u2067': 'Right-to-Left Isolate (RLI)',
  '\u2068': 'First Strong Isolate (FSI)',
  '\u2069': 'Pop Directional Isolate (PDI)'
}

interface DangerousRule {
  id: string
  pattern: RegExp
  type: SecurityIssue['type']
  risk: SecurityRiskLevel
  message: string
}

export const DANGEROUS_RULES: DangerousRule[] = [
  {
    id: 'rm-rf-root-home',
    pattern: /\brm\s+.*(-[a-zA-Z]*r[a-zA-Z]*f|-rf|-fr)\s+.*(\/|\/\*|~|\$HOME|\.\*)/i,
    type: 'destructive_command',
    risk: 'critical',
    message: 'Destructive command: Recursively deletes root directory, home directory, or parent directory contents.'
  },
  {
    id: 'rm-rf-system-dirs',
    pattern: /\brm\s+.*(-[a-zA-Z]*r[a-zA-Z]*f|-rf|-fr)\s+(\/bin|\/boot|\/dev|\/etc|\/lib|\/lib64|\/proc|\/root|\/sys|\/usr|\/var|\/System|\/Library)\b/i,
    type: 'destructive_command',
    risk: 'critical',
    message: 'Destructive command: Recursively deletes critical operating system system directory.'
  },
  {
    id: 'fork-bomb',
    pattern: /(:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:|\bfork\s*\(\s*\)\s*;\s*:\s*\{)/i,
    type: 'destructive_command',
    risk: 'critical',
    message: 'Denial of service attack: Fork bomb pattern designed to freeze or crash the host.'
  },
  {
    id: 'disk-format-mkfs',
    pattern: /\bmkfs(\.[a-z0-9]+)?\s+/i,
    type: 'destructive_command',
    risk: 'critical',
    message: 'Disk destruction: Formatting filesystem destroys all stored partition data.'
  },
  {
    id: 'raw-disk-write-dd',
    pattern: /\bdd\s+.*of=\/dev\/(sd[a-z]|hd[a-z]|nvme[0-9]n[0-9]|disk[0-9]|rdisk[0-9]|zero|null)\b/i,
    type: 'destructive_command',
    risk: 'critical',
    message: 'Disk overwrite: Directly writing to a raw disk device can destroy partition tables and filesystems.'
  },
  {
    id: 'device-redirection',
    pattern: />\s*\/dev\/(sd[a-z]|hd[a-z]|nvme[0-9]n[0-9]|disk[0-9]|rdisk[0-9])\b/i,
    type: 'destructive_command',
    risk: 'critical',
    message: 'Raw device overwrite: Direct output redirection to a storage device.'
  },
  {
    id: 'pipe-to-shell',
    pattern: /\b(curl|wget|fetch)\b[^\n|;&]*\|\s*(sudo\s+)?(bash|sh|zsh|dash|ksh|python|perl|ruby)\b/i,
    type: 'pipe_to_shell',
    risk: 'high',
    message: 'Unsafe pipe to shell: Downloads remote script and immediately executes it without inspection.'
  },
  {
    id: 'obfuscated-base64-exec',
    pattern: /\b(base64\s+(-d|--decode)|xxd\s+-r)\s*\|\s*(sudo\s+)?(bash|sh|zsh)\b/i,
    type: 'destructive_command',
    risk: 'high',
    message: 'Obfuscated execution: Decodes encoded payload and pipes directly to shell.'
  },
  {
    id: 'destructive-chmod',
    pattern: /\bchmod\s+.*(-[a-zA-Z]*R|--recursive).*\b777\s+(\/|~|\$HOME)(\s|$|\*)/i,
    type: 'destructive_command',
    risk: 'high',
    message: 'Dangerous permissions: Recursively opening full write permissions on root or home directory.'
  },
  {
    id: 'disable-chmod',
    pattern: /\bchmod\s+.*-x\s+.*(\/bin\/chmod|\/usr\/bin\/chmod)(\s|$)/i,
    type: 'destructive_command',
    risk: 'high',
    message: 'System breakage: Removing execute permission on chmod disables further permission changes.'
  },
  {
    id: 'sensitive-credentials-read',
    pattern: /\b(curl|wget|nc|netcat)\b.*(\/etc\/shadow|~?\/\.ssh\/id_[a-zA-Z0-9_-]+|~?\/\.aws\/credentials)/i,
    type: 'sensitive_file_access',
    risk: 'high',
    message: 'Sensitive credential exposure: Network tool reading private keys, shadow file, or cloud credentials.'
  }
]

export function detectHomoglyphs(text: string): { issues: SecurityIssue[], normalizedCommand: string } {
  const issues: SecurityIssue[] = []
  let normalizedCommand = ''

  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    const code = char.charCodeAt(0)
    let replacement = char

    if (HOMOGLYPH_MAP[char]) {
      const info = HOMOGLYPH_MAP[char]
      const hex = 'U+' + code.toString(16).toUpperCase().padStart(4, '0')
      replacement = info.resembles
      issues.push({
        type: 'homoglyph',
        risk: 'critical',
        message: `Homoglyph character detected: '${char}' (${hex}, ${info.name}) resembles ASCII '${info.resembles}'`,
        character: char,
        position: i,
        resembles: info.resembles,
        codePoint: hex,
        details: `At index ${i}: Unicode '${char}' disguised as Latin '${info.resembles}'`
      })
    } else if (code >= 0xFF01 && code <= 0xFF5E) {
      // Fullwidth ASCII variants
      const asciiChar = String.fromCharCode(code - 0xFEE0)
      const hex = 'U+' + code.toString(16).toUpperCase().padStart(4, '0')
      replacement = asciiChar
      issues.push({
        type: 'homoglyph',
        risk: 'high',
        message: `Fullwidth character detected: '${char}' (${hex}) resembles ASCII '${asciiChar}'`,
        character: char,
        position: i,
        resembles: asciiChar,
        codePoint: hex,
        details: `At index ${i}: Fullwidth Unicode character disguised as '${asciiChar}'`
      })
    }

    normalizedCommand += replacement
  }

  return { issues, normalizedCommand }
}

export function detectInvisibleAndBidi(text: string): SecurityIssue[] {
  const issues: SecurityIssue[] = []

  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    const code = char.charCodeAt(0)
    const hex = 'U+' + code.toString(16).toUpperCase().padStart(4, '0')

    if (INVISIBLE_CHARS[char]) {
      issues.push({
        type: 'invisible_character',
        risk: 'high',
        message: `Invisible character detected: ${INVISIBLE_CHARS[char]} (${hex})`,
        character: char,
        position: i,
        codePoint: hex,
        details: `Zero-width or invisible character at position ${i} may hide malicious parameters or commands.`
      })
    } else if (BIDI_OVERRIDES[char]) {
      issues.push({
        type: 'bidi_override',
        risk: 'critical',
        message: `Bidirectional text override detected: ${BIDI_OVERRIDES[char]} (${hex})`,
        character: char,
        position: i,
        codePoint: hex,
        details: 'Trojan Source risk: Bidirectional overrides alter visual display order to mask actual executed commands.'
      })
    }
  }

  return issues
}

export function detectDangerousPatterns(command: string, config: ResolvedSecurityConfig): SecurityIssue[] {
  const issues: SecurityIssue[] = []
  const trimmed = command.trim()

  for (const rule of DANGEROUS_RULES) {
    if (rule.pattern.test(trimmed)) {
      issues.push({
        type: rule.type,
        risk: rule.risk,
        message: rule.message,
        details: `Matches security rule '${rule.id}'`
      })
    }
  }

  for (const blocked of config.blockedCommands) {
    if (trimmed === blocked || trimmed.startsWith(blocked + ' ')) {
      issues.push({
        type: 'blocked_command',
        risk: 'critical',
        message: `Command is in configured blocked commands list: '${blocked}'`,
        details: 'Configured blocked command exact match'
      })
    }
  }

  for (const pattern of config.dangerousPatterns) {
    try {
      const regex = new RegExp(pattern, 'i')
      if (regex.test(trimmed)) {
        issues.push({
          type: 'custom_pattern',
          risk: 'high',
          message: `Command matched custom dangerous pattern: '${pattern}'`,
          details: 'Configured custom dangerous pattern'
        })
      }
    } catch {
      if (trimmed.includes(pattern)) {
        issues.push({
          type: 'custom_pattern',
          risk: 'high',
          message: `Command matched custom dangerous pattern: '${pattern}'`,
          details: 'Configured custom dangerous pattern substring match'
        })
      }
    }
  }

  return issues
}

export function detectPastejacking(text: string, hasHarmfulIssues = false): SecurityIssue[] {
  const issues: SecurityIssue[] = []
  const hasNewlines = text.includes('\r') || text.includes('\n')
  // eslint-disable-next-line no-control-regex
  const hasHiddenControls = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(text)

  if (hasHiddenControls) {
    issues.push({
      type: 'pastejacking',
      risk: 'high',
      message: 'Suspicious paste alert: Pasted content contains hidden control characters designed to obfuscate terminal display.',
      details: 'Hidden control characters can visually conceal malicious commands in the terminal.'
    })
  }

  if (text.length > 1 && hasNewlines && hasHarmfulIssues) {
    issues.push({
      type: 'pastejacking',
      risk: 'critical',
      message: 'Pastejacking alert: Potentially harmful command is being pasted with automatic newline execution.',
      details: 'Malicious clipboard content contains newlines that trigger immediate execution without user review.'
    })
  }

  return issues
}

function calculateRiskLevel(issues: SecurityIssue[]): SecurityRiskLevel {
  if (issues.some(i => i.risk === 'critical')) return 'critical'
  if (issues.some(i => i.risk === 'high')) return 'high'
  if (issues.some(i => i.risk === 'medium')) return 'medium'
  if (issues.some(i => i.risk === 'low')) return 'low'
  return 'none'
}

export function checkCommandSecurity(
  command: string,
  configInput?: Config | SecurityConfig | ResolvedSecurityConfig
): SecurityCheckResult {
  const config = getSecurityConfig(configInput)
  const allIssues: SecurityIssue[] = []
  let normalizedCommand: string | undefined

  if (!config.enabled) {
    return {
      isSafe: true,
      riskLevel: 'none',
      issues: [],
      warningSummary: ''
    }
  }

  if (config.detectHomoglyphs) {
    const homoglyphResult = detectHomoglyphs(command)
    if (homoglyphResult.issues.length > 0) {
      allIssues.push(...homoglyphResult.issues)
      normalizedCommand = homoglyphResult.normalizedCommand
    }
  }

  if (config.detectInvisible) {
    const invisibleIssues = detectInvisibleAndBidi(command)
    allIssues.push(...invisibleIssues)
  }

  if (config.alertOnHarmful) {
    const dangerousIssues = detectDangerousPatterns(command, config)
    allIssues.push(...dangerousIssues)
    if (normalizedCommand && normalizedCommand !== command) {
      const normalizedDangerousIssues = detectDangerousPatterns(normalizedCommand, config)
      for (const issue of normalizedDangerousIssues) {
        if (!allIssues.some(existing => existing.message === issue.message)) {
          allIssues.push({
            ...issue,
            details: `Detected in homoglyph-normalized command '${normalizedCommand}'`
          })
        }
      }
    }
  }

  const riskLevel = calculateRiskLevel(allIssues)
  const isSafe = allIssues.length === 0
  const warningSummary = allIssues.map(i => i.message).join(' | ')

  return {
    isSafe,
    riskLevel,
    issues: allIssues,
    warningSummary,
    normalizedCommand,
    suggestedAction: isSafe ? undefined : 'Review carefully before confirming execution.'
  }
}

export function checkPasteSecurity(
  pastedText: string,
  configInput?: Config | SecurityConfig | ResolvedSecurityConfig
): SecurityCheckResult {
  const config = getSecurityConfig(configInput)
  const allIssues: SecurityIssue[] = []
  let normalizedCommand: string | undefined

  if (!config.enabled) {
    return {
      isSafe: true,
      riskLevel: 'none',
      issues: [],
      warningSummary: ''
    }
  }

  const lines = pastedText.split(/[\r\n]+/).map(l => l.trim()).filter(Boolean)
  for (const line of lines) {
    const lineCheck = checkCommandSecurity(line, config)
    if (!lineCheck.isSafe) {
      allIssues.push(...lineCheck.issues)
      if (lineCheck.normalizedCommand) {
        normalizedCommand = lineCheck.normalizedCommand
      }
    }
  }

  if (config.detectPastejacking) {
    const pastejackingIssues = detectPastejacking(pastedText, allIssues.length > 0)
    allIssues.push(...pastejackingIssues)
  }

  const riskLevel = calculateRiskLevel(allIssues)
  const isSafe = allIssues.length === 0
  const warningSummary = allIssues.map(i => i.message).join(' | ')

  return {
    isSafe,
    riskLevel,
    issues: allIssues,
    warningSummary,
    normalizedCommand,
    suggestedAction: isSafe ? undefined : 'Review pasted content carefully before executing.'
  }
}

export function formatSecurityAlert(command: string, result: SecurityCheckResult): string {
  const riskBadge = result.riskLevel === 'critical'
    ? chalk.bgRed.white.bold(' CRITICAL SECURITY ALERT ')
    : chalk.bgYellow.black.bold(` ${result.riskLevel.toUpperCase()} SECURITY ALERT `)

  const header = `\n${riskBadge} ${chalk.red.bold('Hal detected potentially harmful or deceptive command execution!')}`
  const cmdDisplay = chalk.yellow('  Command: ') + chalk.cyan.bold(command)
  const issueLines = result.issues.map(issue => {
    const tag = issue.risk === 'critical' ? chalk.red.bold('[CRITICAL]') : chalk.yellow.bold(`[${issue.risk.toUpperCase()}]`)
    return `   • ${tag} ${issue.message}`
  }).join('\n')

  let output = `${header}\n${cmdDisplay}\n\n${chalk.white.bold('  Issues Identified:')}\n${issueLines}`

  if (result.normalizedCommand && result.normalizedCommand !== command) {
    output += `\n\n${chalk.magenta.bold('  Corrected Command to Execute: ')}${chalk.white(result.normalizedCommand)}`
  }

  return output
}

export function formatSecurityDialogAlert(command: string, result: SecurityCheckResult): string {
  const header = 'Hal detected potentially harmful or deceptive command execution!'
  const cmdDisplay = `  Command: ${command}`
  const issueLines = result.issues.map(issue => {
    const tag = `[${issue.risk.toUpperCase()}]`
    return `   • ${tag} ${issue.message}`
  }).join('\n')

  let output = `${header}\n${cmdDisplay}\n\n  Issues Identified:\n${issueLines}`

  if (result.normalizedCommand && result.normalizedCommand !== command) {
    output += `\n\n  Corrected Command to Execute: ${result.normalizedCommand}`
  }

  return output
}

export class SecurityAgent {
  private config: ResolvedSecurityConfig

  constructor(configInput?: Config | SecurityConfig | ResolvedSecurityConfig) {
    this.config = getSecurityConfig(configInput)
  }

  public getConfig(): ResolvedSecurityConfig {
    return this.config
  }

  public checkCommand(command: string): SecurityCheckResult {
    return checkCommandSecurity(command, this.config)
  }

  public checkPaste(pastedText: string): SecurityCheckResult {
    return checkPasteSecurity(pastedText, this.config)
  }

  public formatAlert(command: string, result: SecurityCheckResult): string {
    return formatSecurityAlert(command, result)
  }

  public formatDialogAlert(command: string, result: SecurityCheckResult): string {
    return formatSecurityDialogAlert(command, result)
  }

  public async analyzeWithLlm(command: string, llm: LLM): Promise<SecurityCheckResult> {
    const staticCheck = this.checkCommand(command)
    const delegate = llm.getDelegate()
    const prompt = `You are a cybersecurity expert analyzing shell commands for danger.
Analyze this command:
\`\`\`bash
${command}
\`\`\`
State whether this command is safe, harmful, or destructive. If harmful, explain the exact security risks.`

    const systemPrompt = new SystemMessage('You are a terminal security auditor. Identify destructive commands, privilege escalation, credential exfiltration, and malicious tricks.')
    const humanPrompt = new HumanMessage(prompt)
    if (process.env.DEBUG) {
      console.log(chalk.green('--- DEBUG: Sending Messages to LLM ---'))
      console.log(chalk.green('[Message 0 - SystemMessage]:'))
      console.log(chalk.gray(typeof systemPrompt.content === 'string' ? systemPrompt.content : JSON.stringify(systemPrompt.content, null, 2)))
      console.log(chalk.green('[Message 1 - HumanMessage]:'))
      console.log(chalk.gray(typeof humanPrompt.content === 'string' ? humanPrompt.content : JSON.stringify(humanPrompt.content, null, 2)))
      console.log(chalk.green('--------------------------------------'))
    }
    const response = await delegate.invoke([systemPrompt, humanPrompt])
    const content = typeof response.content === 'string' ? response.content : ''
    const lower = content.toLowerCase()
    const isMockEcho = content.startsWith('Mock response for')
    const looksHarmful = !isMockEcho && (lower.includes('harmful') || lower.includes('dangerous') || lower.includes('destructive') || lower.includes('malicious') || lower.includes('risk'))

    if (looksHarmful && staticCheck.isSafe) {
      const issues = [...staticCheck.issues, {
        type: 'llm_flagged' as const,
        risk: 'high' as const,
        message: `LLM Security Agent flagged command as potentially dangerous: ${content.slice(0, 150)}...`,
        details: content
      }]
      return {
        isSafe: false,
        riskLevel: 'high',
        issues,
        warningSummary: issues.map(i => i.message).join(' | '),
        suggestedAction: 'Review command manually.'
      }
    }

    return staticCheck
  }
}

const PASSWORD_PROMPT_PATTERN = /(?:^|[\s[\]()'"])(?:password|passphrase|passcode|pin|secret|token)(?:\s+for\s+[^\n]{1,120})?\s*[:?]\s*[^\w\r\n]*$/i
const ENTER_PASSWORD_PATTERN = /\b(?:enter|type|input)\b[^\n]{0,40}\b(?:password|passphrase|passcode|pin)\b[^\n]*[:?]\s*[^\w\r\n]*$/i

export function isPasswordPromptText(text: string): boolean {
  const clean = stripAnsi(text)
  const lines = clean.split(/[\r\n]+/).map(l => l.trim()).filter(Boolean)
  if (lines.length === 0) return false
  const lastLine = lines[lines.length - 1]
  return PASSWORD_PROMPT_PATTERN.test(lastLine) || ENTER_PASSWORD_PATTERN.test(lastLine)
}
