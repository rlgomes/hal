import * as fs from 'fs'
import { Command } from 'commander'
import chalk from 'chalk'
import {
  RecipeManager,
  formatRecipeCompletionMessage,
  getRecipeLogPath,
  resolveRecipeCommand,
  runRecipeSync
} from './index'
import { ConsoleInteractionHandler } from '../interaction'

export function parseParamPairs(pairs: string[] = []): Record<string, string> {
  const params: Record<string, string> = {}
  for (const pair of pairs) {
    const eqIndex = pair.indexOf('=')
    if (eqIndex > 0) {
      const key = pair.slice(0, eqIndex).trim()
      const value = pair.slice(eqIndex + 1).trim()
      if (key) {
        params[key] = value
      }
    }
  }
  return params
}

function printRecipesList(): void {
  const manager = new RecipeManager()
  const recipes = manager.getAll()
  if (recipes.length === 0) {
    console.log(chalk.yellow('No recipes saved yet.'))
    console.log(chalk.gray('Add one with: hal recipes add upgrade-brew "brew update && brew upgrade -y"'))
    return
  }

  console.log(chalk.green('Saved recipes:'))
  for (const recipe of recipes) {
    const autoBadge = recipe.autoRun ? chalk.green(' [auto-run]') : ''
    const paramsBadge = recipe.params && recipe.params.length > 0
      ? chalk.magenta(` [params: ${recipe.params.join(', ')}]`)
      : ''
    console.log(`  - ${chalk.cyan(recipe.name)}${autoBadge}${paramsBadge}: ${recipe.description}`)
    console.log(`    ${chalk.gray(recipe.command)}`)
  }
}

export function registerRecipesCommands(program: Command): void {
  const recipesCmd = program
    .command('recipes')
    .alias('recipe')
    .description('Manage saved command recipes')
    .action(() => {
      printRecipesList()
    })

  recipesCmd
    .command('list')
    .alias('ls')
    .description('List all saved recipes')
    .action(() => {
      printRecipesList()
    })

  recipesCmd
    .command('add <name> <command>')
    .description('Add or update a recipe')
    .option('-d, --description <description>', 'Description of what the recipe does')
    .option('--auto-run', 'Run without confirmation prompt', false)
    .action((name: string, command: string, cmdOptions: { description?: string; autoRun?: boolean }) => {
      const manager = new RecipeManager()
      const saved = manager.save({
        name,
        description: cmdOptions.description,
        command,
        autoRun: Boolean(cmdOptions.autoRun)
      })
      console.log(chalk.green(`Saved recipe "${saved.name}": ${saved.command}`))
    })

  recipesCmd
    .command('remove <name>')
    .alias('rm')
    .description('Delete a saved recipe')
    .action((name: string) => {
      const manager = new RecipeManager()
      const removed = manager.delete(name)
      if (removed) {
        console.log(chalk.green(`Deleted recipe "${name}".`))
      } else {
        console.log(chalk.yellow(`Recipe "${name}" not found.`))
      }
    })

  recipesCmd
    .command('auto-run <name> <state>')
    .description('Enable or disable auto-run confirmation bypass for a recipe (on|off)')
    .action((name: string, state: string) => {
      const normalized = state.trim().toLowerCase()
      const enable = normalized === 'on' || normalized === 'true' || normalized === 'yes'
      const disable = normalized === 'off' || normalized === 'false' || normalized === 'no'
      if (!enable && !disable) {
        console.error(chalk.red('State must be "on" or "off".'))
        process.exit(1)
      }
      const manager = new RecipeManager()
      const updated = manager.setAutoRun(name, enable)
      if (!updated) {
        console.error(chalk.red(`Recipe "${name}" not found.`))
        process.exit(1)
      }
      console.log(chalk.green(`Recipe "${updated.name}" auto-run is now ${enable ? 'enabled' : 'disabled'}.`))
    })

  recipesCmd
    .command('run <name> [params...]')
    .description('Run a saved recipe (pass parameters as key=value)')
    .option('-y, --yes', 'Skip confirmation prompt', false)
    .action(async (name: string, paramPairs: string[], cmdOptions: { yes?: boolean }) => {
      const manager = new RecipeManager()
      const recipe = manager.find(name)
      if (!recipe) {
        console.error(chalk.red(`Recipe "${name}" not found.`))
        process.exit(1)
      }

      const params = parseParamPairs(paramPairs)
      const resolved = resolveRecipeCommand(recipe, params)
      if (resolved.missingParams.length > 0) {
        console.error(chalk.red(`Missing required parameters: ${resolved.missingParams.join(', ')}`))
        process.exit(1)
      }

      if (!recipe.autoRun && !cmdOptions.yes) {
        const interaction = new ConsoleInteractionHandler()
        try {
          const approved = await interaction.confirm(`Run recipe "${recipe.name}" (${resolved.command})?`, true)
          if (!approved) {
            console.log(chalk.yellow(`Cancelled running recipe "${recipe.name}".`))
            return
          }
        } finally {
          interaction.close()
        }
      }

      const result = await runRecipeSync({
        recipe,
        command: resolved.command,
        cwd: process.cwd()
      })
      const message = formatRecipeCompletionMessage(result)
      if (result.success) {
        console.log(chalk.green(message))
      } else {
        console.error(chalk.red(message))
        process.exit(result.exitCode || 1)
      }
    })

  recipesCmd
    .command('logs')
    .description('Show recent recipe execution logs')
    .option('-n, --lines <count>', 'Number of tail lines to display', '50')
    .action((cmdOptions: { lines?: string }) => {
      const logPath = getRecipeLogPath()
      if (!fs.existsSync(logPath)) {
        console.log(chalk.yellow(`No recipe logs yet (${logPath}).`))
        return
      }
      const lineCount = Math.max(1, parseInt(String(cmdOptions.lines || '50'), 10) || 50)
      const content = fs.readFileSync(logPath, 'utf8')
      const lines = content.split('\n').slice(-lineCount).join('\n')
      console.log(chalk.gray(`Log file: ${logPath}\n`))
      console.log(lines)
    })
}
