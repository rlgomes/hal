import * as fs from 'fs'
import * as path from 'path'

export interface TypoCorrection {
  original: string
  corrected: string
  label: string
}

export const COMMON_COMMANDS: string[] = [
  'apt',
  'apt-get',
  'awk',
  'brew',
  'bzip2',
  'cargo',
  'cat',
  'cd',
  'chmod',
  'chown',
  'clear',
  'cmake',
  'code',
  'cp',
  'crontab',
  'curl',
  'df',
  'diff',
  'dig',
  'dnf',
  'docker',
  'du',
  'echo',
  'env',
  'export',
  'find',
  'free',
  'gh',
  'git',
  'go',
  'grep',
  'gunzip',
  'gzip',
  'hal',
  'head',
  'history',
  'htop',
  'ifconfig',
  'ip',
  'journalctl',
  'kill',
  'killall',
  'kubectl',
  'less',
  'ls',
  'make',
  'man',
  'mkdir',
  'more',
  'mv',
  'nano',
  'netstat',
  'node',
  'npm',
  'npx',
  'nslookup',
  'nvim',
  'pacman',
  'ping',
  'pip',
  'pip3',
  'pnpm',
  'ps',
  'pwd',
  'python',
  'python3',
  'rm',
  'rmdir',
  'rsync',
  'rustc',
  'scp',
  'sed',
  'service',
  'sort',
  'source',
  'ssh',
  'systemctl',
  'tail',
  'tar',
  'tmux',
  'top',
  'touch',
  'traceroute',
  'uname',
  'uniq',
  'unzip',
  'vim',
  'wc',
  'wget',
  'whereis',
  'which',
  'whoami',
  'xargs',
  'yarn',
  'yum',
  'zip'
]

export const KNOWN_CLI_SUBCOMMANDS: Record<string, string[]> = {
  cargo: [
    'add',
    'bench',
    'build',
    'check',
    'clean',
    'clippy',
    'config',
    'doc',
    'fetch',
    'fix',
    'fmt',
    'generate-lockfile',
    'help',
    'init',
    'install',
    'locate-project',
    'metadata',
    'new',
    'package',
    'pkgid',
    'publish',
    'read-manifest',
    'remove',
    'report',
    'run',
    'rustc',
    'rustdoc',
    'test',
    'tree',
    'uninstall',
    'update',
    'vendor',
    'verify-project',
    'version',
    'yank'
  ],
  docker: [
    'attach',
    'build',
    'builder',
    'checkpoint',
    'commit',
    'compose',
    'config',
    'container',
    'context',
    'cp',
    'create',
    'diff',
    'events',
    'exec',
    'export',
    'history',
    'image',
    'images',
    'import',
    'info',
    'inspect',
    'kill',
    'load',
    'login',
    'logout',
    'logs',
    'manifest',
    'network',
    'node',
    'pause',
    'plugin',
    'port',
    'ps',
    'pull',
    'push',
    'rename',
    'restart',
    'rm',
    'rmi',
    'run',
    'save',
    'search',
    'secret',
    'service',
    'stack',
    'start',
    'stats',
    'stop',
    'swarm',
    'system',
    'tag',
    'top',
    'trust',
    'unpause',
    'update',
    'version',
    'volume',
    'wait'
  ],
  git: [
    'add',
    'am',
    'archive',
    'bisect',
    'branch',
    'bundle',
    'checkout',
    'cherry-pick',
    'clean',
    'clone',
    'commit',
    'config',
    'describe',
    'diff',
    'fetch',
    'format-patch',
    'gc',
    'grep',
    'init',
    'log',
    'merge',
    'mv',
    'notes',
    'pull',
    'push',
    'range-diff',
    'rebase',
    'reset',
    'restore',
    'revert',
    'rm',
    'shortlog',
    'show',
    'sparse-checkout',
    'stash',
    'status',
    'submodule',
    'switch',
    'tag',
    'worktree'
  ],
  kubectl: [
    'annotate',
    'api-resources',
    'api-versions',
    'apply',
    'attach',
    'auth',
    'autoscale',
    'certificate',
    'cluster-info',
    'completion',
    'config',
    'cordon',
    'cp',
    'create',
    'debug',
    'delete',
    'describe',
    'diff',
    'drain',
    'edit',
    'events',
    'exec',
    'explain',
    'expose',
    'get',
    'kustomize',
    'label',
    'logs',
    'patch',
    'plugin',
    'port-forward',
    'proxy',
    'replace',
    'rollout',
    'run',
    'scale',
    'set',
    'taint',
    'top',
    'uncordon',
    'version',
    'wait'
  ],
  npm: [
    'access',
    'adduser',
    'audit',
    'bugs',
    'cache',
    'ci',
    'completion',
    'config',
    'dedupe',
    'deprecate',
    'diff',
    'dist-tag',
    'docs',
    'doctor',
    'edit',
    'exec',
    'explain',
    'explore',
    'find-dupes',
    'fund',
    'help',
    'hook',
    'init',
    'install',
    'install-ci-test',
    'install-test',
    'link',
    'll',
    'login',
    'logout',
    'ls',
    'org',
    'outdated',
    'owner',
    'pack',
    'ping',
    'pkg',
    'prefix',
    'profile',
    'prune',
    'publish',
    'rebuild',
    'repo',
    'restart',
    'root',
    'run',
    'run-script',
    'search',
    'set',
    'shrinkwrap',
    'star',
    'stars',
    'start',
    'stop',
    'team',
    'test',
    'token',
    'uninstall',
    'unpublish',
    'unstar',
    'update',
    'version',
    'view',
    'whoami'
  ]
}

let cachedPathBinaries: Set<string> | null = null

export function clearCommandCache(): void {
  cachedPathBinaries = null
}

export function damerauLevenshteinDistance(a: string, b: string): number {
  if (a === b) return 0
  if (!a.length) return b.length
  if (!b.length) return a.length

  const d: number[][] = []
  const la = a.length
  const lb = b.length

  for (let i = 0; i <= la; i++) {
    d[i] = [i]
  }
  for (let j = 0; j <= lb; j++) {
    d[0][j] = j
  }

  for (let i = 1; i <= la; i++) {
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      d[i][j] = Math.min(
        d[i - 1][j] + 1,
        d[i][j - 1] + 1,
        d[i - 1][j - 1] + cost
      )

      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1)
      }
    }
  }

  return d[la][lb]
}

export function getAvailableCommands(): Set<string> {
  if (cachedPathBinaries) {
    return cachedPathBinaries
  }

  const commands = new Set<string>(COMMON_COMMANDS)
  const pathEnv = process.env.PATH || ''
  const dirs = pathEnv.split(path.delimiter).filter(Boolean)

  for (const dir of dirs) {
    try {
      if (fs.existsSync(dir)) {
        const files = fs.readdirSync(dir)
        for (const file of files) {
          commands.add(file)
        }
      }
    } catch {
      // ignore unreadable directory
    }
  }

  cachedPathBinaries = commands
  return cachedPathBinaries
}

interface ParsedCommandStructure {
  prefix: string
  binary: string
  args: string
}

function parseCommandStructure(commandLine: string): ParsedCommandStructure {
  let remaining = commandLine.trim()
  let prefix = ''

  // Match leading environment variable assignments (e.g. FOO=bar BAZ=1)
  const envVarRegex = /^([A-Za-z_][A-Za-z0-9_]*=[^\s]+\s+)+/
  const envMatch = remaining.match(envVarRegex)
  if (envMatch) {
    prefix += envMatch[0]
    remaining = remaining.slice(envMatch[0].length)
  }

  // Match leading wrapper commands (sudo, nohup, time, env)
  const wrapperRegex = /^(sudo|nohup|time|env)(\s+-[A-Za-z0-9_-]+)*\s+/
  const wrapperMatch = remaining.match(wrapperRegex)
  if (wrapperMatch) {
    prefix += wrapperMatch[0]
    remaining = remaining.slice(wrapperMatch[0].length)
  }

  const spaceIndex = remaining.search(/\s/)
  if (spaceIndex === -1) {
    return {
      prefix,
      binary: remaining,
      args: ''
    }
  }

  return {
    prefix,
    binary: remaining.slice(0, spaceIndex),
    args: remaining.slice(spaceIndex)
  }
}

function findBestBinaryMatch(misspelled: string, availableCommands: Set<string>): string | null {
  const lower = misspelled.toLowerCase()
  const len = lower.length
  let bestCandidate: string | null = null
  let bestDistance = Infinity
  let bestIsCommon = false

  const maxAllowedDistance = len <= 3 ? 1 : (len <= 6 ? 1 : 2)

  // Prioritize common commands first for high accuracy
  for (const candidate of COMMON_COMMANDS) {
    const dist = damerauLevenshteinDistance(lower, candidate)
    if (dist <= maxAllowedDistance && dist < bestDistance) {
      bestDistance = dist
      bestCandidate = candidate
      bestIsCommon = true
    }
  }

  if (bestCandidate && bestDistance <= 1) {
    return bestCandidate
  }

  // If no high-confidence common command match, check all available commands
  for (const candidate of availableCommands) {
    const dist = damerauLevenshteinDistance(lower, candidate.toLowerCase())
    if (dist <= maxAllowedDistance) {
      if (dist < bestDistance || (dist === bestDistance && !bestIsCommon && COMMON_COMMANDS.includes(candidate))) {
        bestDistance = dist
        bestCandidate = candidate
        bestIsCommon = COMMON_COMMANDS.includes(candidate)
      }
    }
  }

  return bestCandidate
}

function extractSuggestionFromOutput(output: string): string | null {
  // Git: "The most similar command is\n\tcommit"
  const gitSimilar = output.match(/The most similar command is\s*\n\s*([a-z0-9_-]+)/i)
  if (gitSimilar && gitSimilar[1]) {
    return gitSimilar[1].trim()
  }

  // Did you mean: "commit" or Did you mean this?\n  install
  const didYouMean = output.match(/Did you mean (?:this\?[\s\r\n]*)?(?:`|'|")?([a-z0-9_-]+)(?:`|'|")?\??/i)
  if (didYouMean && didYouMean[1]) {
    return didYouMean[1].trim()
  }

  // zsh: correct 'gti' to 'git' [nyae]?
  const zshCorrect = output.match(/correct '([^']+)' to '([^']+)'/i)
  if (zshCorrect && zshCorrect[2]) {
    return zshCorrect[2].trim()
  }

  return null
}

export function findCommandTypoCorrection(
  command: string,
  output = '',
  exitCode?: number
): TypoCorrection | null {
  const trimmed = command.trim()
  if (!trimmed) {
    return null
  }

  const parsed = parseCommandStructure(trimmed)
  const binary = parsed.binary
  if (!binary || binary.includes('/') || binary.includes('\\')) {
    return null
  }

  const available = getAvailableCommands()
  const lowerBinary = binary.toLowerCase()
  const binaryExists = available.has(lowerBinary) || available.has(binary)

  // 1. Check if the binary itself is misspelled
  const isCommandNotFound = exitCode === 127 ||
    /command not found|not found|is not recognized as an internal or external command/i.test(output)

  if (!binaryExists || isCommandNotFound) {
    const match = findBestBinaryMatch(binary, available)
    if (match && match !== binary) {
      const corrected = `${parsed.prefix}${match}${parsed.args}`
      return {
        original: trimmed,
        corrected,
        label: corrected
      }
    }
  }

  // 2. Check if a subcommand is misspelled for known CLIs
  const knownSubcommands = KNOWN_CLI_SUBCOMMANDS[lowerBinary]
  if (binaryExists && knownSubcommands && parsed.args) {
    // Check if the output explicitly suggested a command
    const outputSuggestion = extractSuggestionFromOutput(output)
    const argsTokens = parsed.args.trim().split(/\s+/)
    const firstArg = argsTokens[0]?.replace(/^['"]|['"]$/g, '')

    if (outputSuggestion && knownSubcommands.includes(outputSuggestion)) {
      if (firstArg && damerauLevenshteinDistance(firstArg, outputSuggestion) <= 2) {
        argsTokens[0] = outputSuggestion
        const correctedArgs = argsTokens.join(' ')
        const corrected = `${parsed.prefix}${parsed.binary} ${correctedArgs}`
        return {
          original: trimmed,
          corrected,
          label: corrected
        }
      }
    }

    if (firstArg && !firstArg.startsWith('-') && !knownSubcommands.includes(firstArg)) {
      let bestSub: string | null = null
      let bestDist = Infinity

      for (const sub of knownSubcommands) {
        const dist = damerauLevenshteinDistance(firstArg, sub)
        const maxDist = firstArg.length <= 4 ? 1 : 2
        if (dist <= maxDist && dist < bestDist) {
          bestDist = dist
          bestSub = sub
        }
      }

      if (bestSub) {
        argsTokens[0] = bestSub
        const correctedArgs = argsTokens.join(' ')
        const corrected = `${parsed.prefix}${parsed.binary} ${correctedArgs}`
        return {
          original: trimmed,
          corrected,
          label: corrected
        }
      }
    }
  }

  // 3. Fallback: Check if generic tool output suggested a correction (e.g. zsh correction)
  const zshSuggestion = output.match(/correct '([^']+)' to '([^']+)'/i)
  if (zshSuggestion && zshSuggestion[1] && zshSuggestion[2]) {
    const from = zshSuggestion[1]
    const to = zshSuggestion[2]
    if (trimmed.includes(from)) {
      const corrected = trimmed.replace(from, to)
      return {
        original: trimmed,
        corrected,
        label: corrected
      }
    }
  }

  return null
}
