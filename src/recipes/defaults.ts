import * as fs from 'fs'
import * as path from 'path'
import * as YAML from 'yaml'
import type { Recipe } from './index'

export type LinuxPackageManager = 'apt' | 'dnf' | 'pacman'

const RECIPES_HEADER_COMMENT = [
  '# Hal Recipes - reusable shell commands you can run by name or natural language.',
  '# Edit, remove, or add your own recipes below (or teach Hal in chat).',
  '# Use <param> placeholders for dynamic values (e.g. brew install <package>).',
  '# Set autoRun: true on any recipe to skip confirmation prompts.'
].join('\n')

export function detectLinuxPackageManager(): LinuxPackageManager {
  if (fs.existsSync('/usr/bin/dnf')) return 'dnf'
  if (fs.existsSync('/usr/bin/pacman')) return 'pacman'
  return 'apt'
}

export function getDefaultRecipes(
  platform: NodeJS.Platform = process.platform,
  linuxPkgMgr?: LinuxPackageManager
): Recipe[] {
  const isMac = platform === 'darwin'
  const pkgMgr = linuxPkgMgr || (isMac ? 'apt' : detectLinuxPackageManager())

  const updateSystemCommand = isMac
    ? 'softwareupdate -i -a'
    : pkgMgr === 'dnf'
      ? 'sudo dnf upgrade -y'
      : pkgMgr === 'pacman'
        ? 'sudo pacman -Syu --noconfirm'
        : 'sudo apt-get update && sudo apt-get upgrade -y'

  const installSystemCommand = isMac
    ? 'brew install <package>'
    : pkgMgr === 'dnf'
      ? 'sudo dnf install -y <package>'
      : pkgMgr === 'pacman'
        ? 'sudo pacman -S --noconfirm <package>'
        : 'sudo apt-get install -y <package>'

  const listeningPortsCommand = isMac
    ? 'lsof -i -P -n | grep LISTEN'
    : 'ss -tulnp'

  const recipes: Recipe[] = [
    {
      name: 'update-system-packages',
      description: isMac
        ? 'Install available macOS system updates'
        : 'Update and upgrade installed system packages',
      command: updateSystemCommand,
      autoRun: false
    },
    {
      name: 'install-system-package',
      description: 'Install a system package by name',
      command: installSystemCommand,
      params: ['package'],
      autoRun: false
    },
    {
      name: 'update-brew-packages',
      description: 'Update Homebrew and upgrade all installed brew packages',
      command: 'brew update && brew upgrade',
      autoRun: false
    },
    {
      name: 'install-brew-package',
      description: 'Install a Homebrew package by name',
      command: 'brew install <package>',
      params: ['package'],
      autoRun: false
    },
    {
      name: 'cleanup-brew',
      description: 'Clean up outdated Homebrew downloads and unused dependencies',
      command: 'brew cleanup && brew autoremove',
      autoRun: false
    },
    {
      name: 'check-listening-ports',
      description: 'List processes listening on local network ports',
      command: listeningPortsCommand,
      autoRun: false
    }
  ]

  return recipes
}

export function ensureDefaultRecipes(
  halDir: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  const recipesPath = path.join(halDir, 'recipes.yaml')
  if (fs.existsSync(recipesPath)) {
    return false
  }

  if (!fs.existsSync(halDir)) {
    fs.mkdirSync(halDir, { recursive: true })
  }

  const defaults = getDefaultRecipes(platform)
  const serialized = `${RECIPES_HEADER_COMMENT}\n\n${YAML.stringify({ recipes: defaults })}`
  fs.writeFileSync(recipesPath, serialized, 'utf8')
  return true
}
