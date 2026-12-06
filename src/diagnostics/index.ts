import { findCommandTypoCorrection, getAvailableCommands } from './typos'

export type FailureCategory = 'bad_command' | 'bad_execution' | 'unknown'

export interface FailureAnalysis {
  category: FailureCategory
  reason: string
  description: string
  lastLines: string[]
  suggestedCommand?: string
  suggestedLabel?: string
}

export function extractLastOutputLines(output: string, count = 10): string[] {
  if (!output) return []
  const lines = output
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
  return lines.slice(-count)
}

export function analyzeCommandFailure(
  command: string,
  output = '',
  exitCode?: number
): FailureAnalysis {
  const trimmed = command.trim()
  const lastLines = extractLastOutputLines(output, 10)
  const fullSnippet = (output.length > 3000 ? output.slice(-3000) : output).toLowerCase()
  const recentText = (lastLines.join('\n') + '\n' + fullSnippet).toLowerCase()

  // 1. Check for command typo or subcommand misspelling
  const typo = findCommandTypoCorrection(trimmed, output, exitCode)
  if (typo) {
    const isNotFound = exitCode === 127 || recentText.includes('command not found')
    return {
      category: 'bad_command',
      reason: isNotFound ? 'command_not_found' : 'command_typo',
      description: 'Misspelled command or subcommand',
      lastLines,
      suggestedCommand: typo.corrected,
      suggestedLabel: typo.label
    }
  }

  // 2. Command not found without a clear typo match
  const isCommandNotFound = exitCode === 127 ||
    recentText.includes('command not found') ||
    recentText.includes('is not recognized as an internal or external command')
  if (isCommandNotFound) {
    return {
      category: 'bad_command',
      reason: 'command_not_found',
      description: 'Command not found',
      lastLines
    }
  }

  // 3. Syntax errors, unknown flags or unrecognized options
  const hasSyntaxError =
    /syntax error|parse error|unexpected token/.test(recentText) ||
    /unrecognized option|invalid option|unknown option|no such option|unsupported option/.test(recentText) ||
    /unknown flag|invalid flag|flag provided but not defined/.test(recentText) ||
    /missing required argument|missing operand|requires an argument|too few arguments/.test(recentText)
  if (hasSyntaxError) {
    return {
      category: 'bad_command',
      reason: 'syntax_error',
      description: 'Invalid command syntax or option',
      lastLines
    }
  }

  // 4. Bad execution: Permission denied or elevated privileges needed
  const isPermissionError =
    exitCode === 126 ||
    /\b(permission denied|operation not permitted|access denied|eacces|eperm)\b/.test(recentText) ||
    /\b(must be run as root|requires root|need to be root|are you root\?|root privileges required)\b/.test(recentText) ||
    /\b(sudo: a password is required)\b/.test(recentText)

  if (isPermissionError) {
    let suggestedCommand: string | undefined
    if (trimmed && !trimmed.startsWith('sudo ') && trimmed !== 'sudo') {
      suggestedCommand = `sudo ${trimmed}`
    }
    return {
      category: 'bad_execution',
      reason: 'permission_denied',
      description: 'Permission denied',
      lastLines,
      suggestedCommand,
      suggestedLabel: suggestedCommand
    }
  }

  // 5. Bad execution: Port or address already in use
  const isPortInUse = /\b(address already in use|eaddrinuse|port \d+ is already in use|bind: address already in use)\b/.test(recentText)
  if (isPortInUse) {
    return {
      category: 'bad_execution',
      reason: 'port_in_use',
      description: 'Port or address already in use',
      lastLines
    }
  }

  // 6. Bad execution: File or directory path not found at runtime
  const isPathError =
    /\b(no such file or directory|enoent|cannot open file|cannot find the path|path does not exist|file does not exist)\b/.test(recentText) ||
    /\b(not a directory|is a directory|directory not empty|enotdir|eisdir|enotempty)\b/.test(recentText)
  if (isPathError) {
    return {
      category: 'bad_execution',
      reason: 'file_not_found',
      description: 'File or directory not found',
      lastLines
    }
  }

  // 7. Bad execution: Resource or disk exhaustion
  const isDiskFull = /\b(no space left on device|enospc|disk quota exceeded|edquot)\b/.test(recentText)
  if (isDiskFull) {
    return {
      category: 'bad_execution',
      reason: 'disk_full',
      description: 'No space left on device',
      lastLines
    }
  }

  // 8. Bad execution: Out of memory or killed by OS
  const isOOM = exitCode === 137 || /\b(out of memory|oom-killer|killed|outofmemoryerror|heap out of memory)\b/.test(recentText)
  if (isOOM) {
    return {
      category: 'bad_execution',
      reason: 'out_of_memory',
      description: 'Process killed / Out of memory',
      lastLines
    }
  }

  // 9. Bad execution: Segmentation fault or process crash
  const isSegfault = exitCode === 139 || /\b(segmentation fault|core dumped|sigsegv)\b/.test(recentText)
  if (isSegfault) {
    return {
      category: 'bad_execution',
      reason: 'segfault',
      description: 'Process crashed (Segmentation fault)',
      lastLines
    }
  }

  // 10. Bad execution: Network or connection failure
  const isNetworkError = /\b(connection refused|econnrefused|could not resolve host|name or service not known|enotfound|network is unreachable|enetunreach|connection timed out|etimedout|operation timed out|connection reset by peer|econnreset|temporary failure in name resolution)\b/.test(recentText)
  if (isNetworkError) {
    return {
      category: 'bad_execution',
      reason: 'network_error',
      description: 'Network or connection failure',
      lastLines
    }
  }

  // 11. Bad execution: Lock or resource busy
  const isResourceBusy = /\b(could not get lock|resource temporarily unavailable|device or resource busy|ebusy|waiting for cache lock|lock file exists)\b/.test(recentText)
  if (isResourceBusy) {
    return {
      category: 'bad_execution',
      reason: 'resource_busy',
      description: 'Resource locked or busy',
      lastLines
    }
  }

  // 12. Bad execution: Missing runtime module or dependency
  const isMissingDependency = /\b(cannot find module|modulenotfounderror|importerror: no module named|package .* is not installed)\b/.test(recentText)
  if (isMissingDependency) {
    return {
      category: 'bad_execution',
      reason: 'missing_dependency',
      description: 'Missing runtime module or dependency',
      lastLines
    }
  }

  // 13. Bad execution: Repository or Git state error
  const isRepoStateError = /\b(not a git repository|fatal: not a git repository|your local changes to the following files would be overwritten|merge conflict|automatic merge failed)\b/.test(recentText)
  if (isRepoStateError) {
    return {
      category: 'bad_execution',
      reason: 'repo_state_error',
      description: 'Repository state error or conflict',
      lastLines
    }
  }

  // 14. Fallback based on whether command binary exists in available commands
  const firstWord = trimmed.split(/\s+/)[0]
  if (firstWord && !firstWord.includes('/') && !firstWord.includes('\\')) {
    const available = getAvailableCommands()
    const binaryExists = available.has(firstWord.toLowerCase()) || available.has(firstWord)
    if (binaryExists && exitCode !== undefined && exitCode !== 0) {
      return {
        category: 'bad_execution',
        reason: 'execution_failure',
        description: `Command executed but failed with exit code ${exitCode}`,
        lastLines
      }
    }
  }

  return {
    category: 'unknown',
    reason: 'unknown',
    description: exitCode !== undefined ? `Failed with exit code ${exitCode}` : 'Command failed',
    lastLines
  }
}
