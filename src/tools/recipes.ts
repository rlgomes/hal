import * as fs from 'fs'
import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import {
  RecipeManager,
  RecipeRunResult,
  formatRecipeCompletionMessage,
  getRecipeLogPath,
  resolveRecipeCommand,
  runRecipeInBackground,
  runRecipeSync
} from '../recipes'
import {
  InteractionHandler,
  ConsoleInteractionHandler
} from '../interaction'
import { SecurityAgent, checkCommandSecurity } from '../security'
import {
  getSecurityConfig,
  loadConfig
} from '../config'

export interface RecipeToolContext {
  recipeManager?: RecipeManager
  interaction?: InteractionHandler
  autonomous?: boolean
  configPath?: string
  getCwd?: () => string
  onRecipeComplete?: (result: RecipeRunResult) => void
}

export function getRecipeTools(context: RecipeToolContext = {}) {
  const getManager = () => context.recipeManager || new RecipeManager()
  const interactiveMetadata = context.autonomous
    ? undefined
    : { directUIOutput: true, breaksLoop: true }

  const saveRecipeTool = tool(
    async ({ name, description, command, autoRun }) => {
      if (context.autonomous) {
        throw new Error('Saving recipes is disabled in autonomous mode.')
      }
      const securityReport = checkCommandSecurity(command, loadConfig(context.configPath))
      if (!securityReport.isSafe) {
        const reason = securityReport.warningSummary || 'flagged by security check'
        throw new Error(`Refused to save recipe "${name}": ${reason}`)
      }
      let effectiveAutoRun = Boolean(autoRun)
      if (effectiveAutoRun && context.interaction) {
        const confirmed = await context.interaction.confirm(
          `Allow recipe "${name}" to auto-run "${command}" without confirmation?`,
          false
        )
        if (!confirmed) {
          effectiveAutoRun = false
        }
      }
      const manager = getManager()
      const saved = manager.save({ name, description, command, autoRun: effectiveAutoRun })
      const paramsInfo = saved.params && saved.params.length > 0
        ? ` (params: ${saved.params.map(p => `<${p}>`).join(', ')})`
        : ''
      const autoRunInfo = saved.autoRun ? ' [auto-run enabled]' : ' [confirms before running]'
      return `Saved recipe "${saved.name}": ${saved.command}${paramsInfo}${autoRunInfo}`
    },
    {
      name: 'save_recipe',
      description:
        'Save or update a named shell command recipe so the user can invoke it later by name or description. ' +
        'ALWAYS use this (NOT store_memory or execute_command) when the user teaches Hal what command to run for a phrase or task ' +
        '(e.g. "when I ask you \'<task>\', run \'<command>\'", "this is how I <task>: <command>", or "save a recipe for <task>"). ' +
        'Supports optional parameter placeholders like <env> or <service> inside the command.',
      schema: z.object({
        name: z.string().describe('Short kebab-case name for the recipe (e.g. "clean-logs", "deploy-service")'),
        description: z.string().describe('Short description of what the recipe does'),
        command: z.string().describe('The shell command template to run (may contain <param> placeholders)'),
        autoRun: z.boolean().optional().describe('If true, run without asking for confirmation (default: false)')
      }),
      metadata: interactiveMetadata
    }
  )

  const listRecipesTool = tool(
    async () => {
      const manager = getManager()
      const recipes = manager.getAll()
      if (recipes.length === 0) {
        return 'No recipes saved yet. Teach me one like: "when I ask you to <task>, run <command>".'
      }
      const lines = recipes.map(r => {
        const paramsStr = r.params && r.params.length > 0 ? ` [params: ${r.params.join(', ')}]` : ''
        const autoStr = r.autoRun ? ' [auto-run]' : ''
        return `- ${r.name}: ${r.description} -> \`${r.command}\`${paramsStr}${autoStr}`
      })
      return `Saved recipes:\n${lines.join('\n')}`
    },
    {
      name: 'list_recipes',
      description: 'List all saved shell command recipes, including their descriptions, commands, parameters, and auto-run settings.',
      schema: z.object({}),
      metadata: interactiveMetadata
    }
  )

  const deleteRecipeTool = tool(
    async ({ name }) => {
      const manager = getManager()
      const deleted = manager.delete(name)
      if (!deleted) {
        return `Recipe "${name}" was not found.`
      }
      return `Deleted recipe "${name}".`
    },
    {
      name: 'delete_recipe',
      description: 'Delete or forget a saved recipe by name (e.g. when the user asks to remove, delete, or forget a recipe).',
      schema: z.object({
        name: z.string().describe('Name of the recipe to delete')
      }),
      metadata: interactiveMetadata
    }
  )

  const runRecipeTool = tool(
    async ({ name, params }) => {
      const manager = getManager()
      const recipe = manager.find(name)
      if (!recipe) {
        return `Could not find a saved recipe matching "${name}". Use list_recipes to see available recipes.`
      }

      const resolved = resolveRecipeCommand(recipe, params || {})
      if (resolved.missingParams.length > 0) {
        const missingList = resolved.missingParams.map(p => `<${p}>`).join(', ')
        return `Recipe "${recipe.name}" requires values for: ${missingList} (command: ${recipe.command}). Please provide them.`
      }

      const config = loadConfig(context.configPath)
      const securityConfig = getSecurityConfig(config)
      const securityAgent = new SecurityAgent(securityConfig)
      const securityCheck = securityConfig.enabled
        ? securityAgent.checkCommand(resolved.command)
        : { isSafe: true, riskLevel: 'none' as const, issues: [], warningSummary: '' }

      if (context.autonomous) {
        if (!securityCheck.isSafe) {
          return `Blocked autonomous recipe "${recipe.name}" due to security alert: ${securityCheck.warningSummary}`
        }
        const result = await runRecipeSync({
          recipe,
          command: resolved.command,
          cwd: context.getCwd?.()
        })
        const summary = formatRecipeCompletionMessage(result)
        return result.outputTail ? `${summary}\n\nOutput:\n${result.outputTail}` : summary
      }

      const requiresConfirm = !recipe.autoRun || !securityCheck.isSafe
      if (requiresConfirm) {
        const interaction = context.interaction || new ConsoleInteractionHandler()
        const warningPrefix = !securityCheck.isSafe
          ? `[Security warning: ${securityCheck.warningSummary}] `
          : ''
        const approved = await interaction.confirm(
          `${warningPrefix}Run recipe "${recipe.name}" (${resolved.command}) in the background?`,
          securityCheck.isSafe
        )
        if (!approved) {
          return `Cancelled running recipe "${recipe.name}".`
        }
      }

      const handle = runRecipeInBackground({
        recipe,
        command: resolved.command,
        cwd: context.getCwd?.(),
        onComplete: context.onRecipeComplete
      })

      return `Started recipe "${recipe.name}" in the background (${handle.command}). Logging to ${handle.logPath} — I'll notify you when it finishes.`
    },
    {
      name: 'run_recipe',
      description:
        'Execute a saved recipe by name (or matching description). ' +
        'Confirms with the user unless autoRun is enabled, runs in the background while logging to ~/.hal/logs/recipes.log, ' +
        'and notifies the user when finished. Pass params for any <placeholder> slots in the recipe command.',
      schema: z.object({
        name: z.string().describe('Name or description of the saved recipe to run'),
        params: z.record(z.string(), z.string()).optional().describe('Optional parameter values for <placeholder> slots in the recipe command')
      }),
      metadata: interactiveMetadata
    }
  )

  const setRecipeAutoRunTool = tool(
    async ({ name, autoRun }: { name: string; autoRun: boolean }) => {
      if (context.autonomous) {
        throw new Error('Modifying recipe auto-run settings is disabled in autonomous mode.')
      }
      const manager = getManager()
      const existing = manager.find(name)
      if (!existing) {
        return JSON.stringify({ updated: false, error: `Recipe "${name}" not found.` })
      }
      if (autoRun && context.interaction) {
        const approved = await context.interaction.confirm(
          `Allow recipe "${existing.name}" to auto-run "${existing.command}" without confirmation?`,
          false
        )
        if (!approved) {
          return JSON.stringify({ updated: false, cancelled: true, name: existing.name })
        }
      }
      const updated = manager.setAutoRun(existing.name, autoRun)
      return JSON.stringify({
        updated: Boolean(updated),
        name: existing.name,
        autoRun
      })
    },
    {
      name: 'set_recipe_auto_run',
      description: 'Enable or disable auto-run confirmation bypass for a saved recipe (equivalent to hal recipes auto-run <name> <on|off>).',
      schema: z.object({
        name: z.string().describe('Name of the saved recipe'),
        autoRun: z.boolean().describe('Whether the recipe should run without confirmation')
      }),
      metadata: interactiveMetadata
    }
  )

  const getRecipeLogsTool = tool(
    async ({ lines = 50 }: { lines?: number }) => {
      const logPath = getRecipeLogPath()
      if (!fs.existsSync(logPath)) {
        return JSON.stringify({ logPath, exists: false, lines: [] })
      }
      const count = Math.max(1, lines)
      const content = fs.readFileSync(logPath, 'utf8')
      const tail = content.split('\n').slice(-count)
      return JSON.stringify({ logPath, exists: true, count: tail.length, lines: tail })
    },
    {
      name: 'get_recipe_logs',
      description: 'View recent recipe execution logs from ~/.hal/logs/recipes.log (equivalent to hal recipes logs).',
      schema: z.object({
        lines: z.number().int().positive().optional().describe('Number of recent log lines to return (default: 50)')
      }),
      metadata: interactiveMetadata
    }
  )

  return [
    saveRecipeTool,
    listRecipesTool,
    deleteRecipeTool,
    runRecipeTool,
    setRecipeAutoRunTool,
    getRecipeLogsTool
  ]
}
