import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import chalk from 'chalk'
import {
  InteractionHandler,
  ConsoleInteractionHandler
} from '../interaction'

export type SupportedShell = 'zsh' | 'bash' | 'fish'

export interface ShellHookOptions {
  shell?: string
  rc?: string
  yes?: boolean
  remove?: boolean
  bottom?: boolean
}

export const HOOK_START_MARKER = '# >>> hal shell hook >>>'
export const HOOK_END_MARKER = '# <<< hal shell hook <<<'

export function detectShell(customShell?: string, platform: string = os.platform()): SupportedShell {
  if (customShell) {
    const normalized = customShell.toLowerCase().trim()
    if (normalized.includes('zsh')) return 'zsh'
    if (normalized.includes('bash')) return 'bash'
    if (normalized.includes('fish')) return 'fish'
    throw new Error(`Unsupported shell: "${customShell}". Supported shells: zsh, bash, fish`)
  }
  const currentShell = (process.env.SHELL || '').toLowerCase()
  if (currentShell.includes('zsh')) return 'zsh'
  if (currentShell.includes('bash')) return 'bash'
  if (currentShell.includes('fish')) return 'fish'
  return platform === 'darwin' ? 'zsh' : 'bash'
}

export function getDefaultRcPath(
  shell: SupportedShell,
  platform: string = os.platform(),
  homeDir: string = os.homedir()
): string {
  switch (shell) {
    case 'fish':
      return path.join(homeDir, '.config', 'fish', 'config.fish')
    case 'bash': {
      const bashrc = path.join(homeDir, '.bashrc')
      const bashProfile = path.join(homeDir, '.bash_profile')
      if (platform === 'darwin' && !fs.existsSync(bashrc) && fs.existsSync(bashProfile)) {
        return bashProfile
      }
      return bashrc
    }
    case 'zsh':
    default:
      return path.join(homeDir, '.zshrc')
  }
}

export function getShellHookSnippet(shell: SupportedShell): string {
  switch (shell) {
    case 'fish':
      return [
        HOOK_START_MARKER,
        'if status is-interactive; and test -z "$HAL_SHELL"; and type -q hal',
        '    exec hal',
        'end',
        HOOK_END_MARKER
      ].join('\n')
    case 'bash':
      return [
        HOOK_START_MARKER,
        'if [[ $- == *i* ]] && [[ -z "$HAL_SHELL" ]] && command -v hal &>/dev/null; then',
        '  exec hal',
        'fi',
        HOOK_END_MARKER
      ].join('\n')
    case 'zsh':
    default:
      return [
        HOOK_START_MARKER,
        'if [[ -o interactive ]] && [[ -z "$HAL_SHELL" ]] && command -v hal &>/dev/null; then',
        '  exec hal',
        'fi',
        HOOK_END_MARKER
      ].join('\n')
  }
}

export function hasExistingHook(content: string): boolean {
  if (content.includes(HOOK_START_MARKER)) return true
  return content.includes('HAL_SHELL') && content.includes('exec hal')
}

export function addHookToContent(
  content: string,
  hookSnippet: string,
  position: 'top' | 'bottom' = 'top'
): string {
  const trimmed = content.trim()
  if (!trimmed) {
    return `${hookSnippet}\n`
  }
  if (position === 'bottom') {
    return `${trimmed}\n\n${hookSnippet}\n`
  }
  if (trimmed.startsWith('#!')) {
    const firstLineEnd = trimmed.indexOf('\n')
    if (firstLineEnd !== -1) {
      const shebang = trimmed.slice(0, firstLineEnd)
      const rest = trimmed.slice(firstLineEnd).trim()
      return `${shebang}\n\n${hookSnippet}\n\n${rest}\n`
    }
  }
  return `${hookSnippet}\n\n${trimmed}\n`
}

export function removeHookFromContent(content: string): string {
  if (content.includes(HOOK_START_MARKER) && content.includes(HOOK_END_MARKER)) {
    const startIndex = content.indexOf(HOOK_START_MARKER)
    const endIndex = content.indexOf(HOOK_END_MARKER) + HOOK_END_MARKER.length
    const before = content.slice(0, startIndex)
    const after = content.slice(endIndex)
    const combined = (before + after).replace(/\n{3,}/g, '\n\n').trim()
    return combined ? `${combined}\n` : ''
  }

  const unmarkedZshRegex = /(?:^|\n+)#?[^\n]*\n?if\s+\[\[\s+-o\s+interactive\s+\]\]\s+&&\s+\[\[\s+-z\s+"\$HAL_SHELL"\s+\]\]\s+&&\s+command -v hal\s+&>\/dev\/null;\s+then\n\s*exec hal\nfi/g
  if (unmarkedZshRegex.test(content)) {
    const combined = content.replace(unmarkedZshRegex, '\n').replace(/\n{3,}/g, '\n\n').trim()
    return combined ? `${combined}\n` : ''
  }

  const unmarkedBashRegex = /(?:^|\n+)#?[^\n]*\n?if\s+\[\[\s+\$- == \*i\*\s+\]\]\s+&&\s+\[\[\s+-z\s+"\$HAL_SHELL"\s+\]\]\s+&&\s+command -v hal\s+&>\/dev\/null;\s+then\n\s*exec hal\nfi/g
  if (unmarkedBashRegex.test(content)) {
    const combined = content.replace(unmarkedBashRegex, '\n').replace(/\n{3,}/g, '\n\n').trim()
    return combined ? `${combined}\n` : ''
  }

  return content
}

export async function handleShellHook(
  options: ShellHookOptions = {},
  interaction: InteractionHandler = new ConsoleInteractionHandler()
): Promise<void> {
  const targetShell = detectShell(options.shell)
  const rcPath = options.rc ? path.resolve(options.rc) : getDefaultRcPath(targetShell)
  const exists = fs.existsSync(rcPath)
  const content = exists ? fs.readFileSync(rcPath, 'utf-8') : ''
  const isInstalled = hasExistingHook(content)

  try {
    if (options.remove) {
      if (!isInstalled) {
        console.log(chalk.yellow(`Hal shell hook is not installed in ${rcPath}.`))
        return
      }

      if (!options.yes) {
        const confirmed = await interaction.confirm(
          `Remove Hal shell hook from ${chalk.cyan(rcPath)}?`,
          true
        )
        if (!confirmed) {
          console.log(chalk.yellow('Aborted. No changes were made.'))
          return
        }
      }

      const updated = removeHookFromContent(content)
      fs.writeFileSync(rcPath, updated, 'utf-8')
      console.log(chalk.green(`✓ Successfully removed Hal shell hook from ${chalk.cyan(rcPath)}.`))
      return
    }

    if (isInstalled) {
      console.log(chalk.yellow(`Hal shell hook is already present in ${chalk.cyan(rcPath)}.`))
      return
    }

    const snippet = getShellHookSnippet(targetShell)
    const position = options.bottom ? 'bottom' : 'top'

    if (!options.yes) {
      console.log(`The following hook will be added to the ${position} of ${chalk.cyan(rcPath)}:\n`)
      console.log(chalk.gray(snippet))
      console.log('')
      const confirmed = await interaction.confirm(
        `Add Hal shell hook to ${chalk.cyan(rcPath)}?`,
        true
      )
      if (!confirmed) {
        console.log(chalk.yellow('Aborted. No changes were made.'))
        return
      }
    }

    const updated = addHookToContent(content, snippet, position)
    const dir = path.dirname(rcPath)
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true })
    }
    fs.writeFileSync(rcPath, updated, 'utf-8')
    console.log(chalk.green(`✓ Successfully added Hal shell hook to ${chalk.cyan(rcPath)}.`))
    console.log(chalk.gray(`Restart your terminal or run "source ${rcPath}" to activate.`))
  } finally {
    interaction.close?.()
  }
}
