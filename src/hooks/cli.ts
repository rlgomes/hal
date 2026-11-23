import { Command } from 'commander'
import {
  handleShellHook,
  ShellHookOptions
} from './shell'

export function registerHooksCommands(program: Command): Command {
  const hooksCmd = program
    .command('hooks')
    .alias('hook')
    .description('Manage shell hooks for Hal')

  hooksCmd
    .command('shell')
    .description('Install Hal startup hooks into your shell rc file')
    .option('-s, --shell <type>', 'Target shell (zsh, bash, fish)')
    .option('--rc <path>', 'Custom shell rc file path')
    .option('-y, --yes', 'Skip confirmation prompt and apply changes immediately')
    .option('-r, --remove', 'Remove Hal shell hook from your shell rc file')
    .option('--bottom', 'Append hook to the bottom of the rc file instead of the top')
    .action(async (options: ShellHookOptions) => {
      await handleShellHook(options)
    })

  return hooksCmd
}
