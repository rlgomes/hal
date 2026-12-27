import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import {
  addAllowedCommand,
  removeAllowedCommand,
  listAllowedCommands,
  addBlockedCommand,
  removeBlockedCommand,
  listBlockedCommands,
  loadConfig
} from '../config'
import { checkCommandSecurity } from '../security'
import type { InteractionHandler } from '../interaction'
import { promptAndSignSecurityState } from '../signing'

export interface PermissionToolContext {
  configPath?: string
  autonomous?: boolean
  interaction?: InteractionHandler
}

async function requirePermissionApproval(
  context: PermissionToolContext,
  action: string,
  command: string
): Promise<boolean> {
  if (context.autonomous) {
    throw new Error(`Refused to ${action} "${command}" in autonomous mode.`)
  }
  if (!context.interaction) {
    throw new Error(`Refused to ${action} "${command}": interactive confirmation is unavailable.`)
  }
  return context.interaction.confirm(`Allow Hal to ${action} "${command}"?`, false)
}

export function getPermissionTools(context: PermissionToolContext = {}) {
  const addAllowedCommandTool = tool(
    async ({ command }) => {
      const securityReport = checkCommandSecurity(command, loadConfig(context.configPath))
      if (!securityReport.isSafe) {
        const reason = securityReport.warningSummary || 'flagged by security check'
        throw new Error(`Refused to allow "${command}": ${reason}`)
      }
      if (!await requirePermissionApproval(context, 'add allowed command', command)) {
        return `Cancelled: did not add "${command}" to allowed commands.`
      }
      const result = addAllowedCommand(command, context.configPath)
      if (result.success) {
        await promptAndSignSecurityState(context.interaction, { configPath: context.configPath })
      }
      return result.message
    },
    {
      name: 'add_allowed_command',
      description: 'Add a command or executable name to the allowed auto-run commands list in settings so Hal executes it automatically without asking for confirmation. Use when the user asks to allow, auto-run, permit, whitelist, or remember a command as safe.',
      schema: z.object({
        command: z.string().describe('The command or executable name to allow auto-running (e.g. "git status", "npm test")')
      })
    }
  )

  const removeAllowedCommandTool = tool(
    async ({ command }) => {
      if (!await requirePermissionApproval(context, 'remove allowed command', command)) {
        return `Cancelled: did not remove "${command}" from allowed commands.`
      }
      const result = removeAllowedCommand(command, context.configPath)
      if (result.success) {
        await promptAndSignSecurityState(context.interaction, { configPath: context.configPath })
      }
      return result.message
    },
    {
      name: 'remove_allowed_command',
      description: 'Remove a command or executable name from the allowed auto-run commands list in settings so Hal asks before running it. Use when the user asks to unallow, revoke, or remove auto-run permissions for a command.',
      schema: z.object({
        command: z.string().describe('The command or executable name to remove from allowed auto-running')
      })
    }
  )

  const listAllowedCommandsTool = tool(
    async () => {
      const { configured, defaults } = listAllowedCommands(context.configPath)
      const lines: string[] = []
      if (configured.length === 0) {
        lines.push('No custom auto-run commands configured in settings.')
      } else {
        lines.push('Configured auto-run commands:')
        configured.forEach(cmd => lines.push(`  - ${cmd}`))
      }
      lines.push('\nDefault read-only commands (always auto-run):')
      defaults.sort().forEach(cmd => lines.push(`  - ${cmd}`))
      return lines.join('\n')
    },
    {
      name: 'list_allowed_commands',
      description: 'List all commands currently configured to auto-run without prompting, as well as default read-only commands. Use when the user asks what commands are allowed, permitted, or safe to run.',
      schema: z.object({})
    }
  )

  const addBlockedCommandTool = tool(
    async ({ command }) => {
      if (!await requirePermissionApproval(context, 'add blocked command', command)) {
        return `Cancelled: did not add "${command}" to blocked commands.`
      }
      const result = addBlockedCommand(command, context.configPath)
      if (result.success) {
        await promptAndSignSecurityState(context.interaction, { configPath: context.configPath })
      }
      return result.message
    },
    {
      name: 'add_blocked_command',
      description: 'Add a command or executable name to the blocked commands list in settings so Hal will refuse to execute it. Use when the user asks to block, disallow, forbid, blacklist, prevent, or stop running a command.',
      schema: z.object({
        command: z.string().describe('The command pattern or executable name to block (e.g. "rm -rf /", "curl")')
      })
    }
  )

  const removeBlockedCommandTool = tool(
    async ({ command }) => {
      if (!await requirePermissionApproval(context, 'remove blocked command', command)) {
        return `Cancelled: did not remove "${command}" from blocked commands.`
      }
      const result = removeBlockedCommand(command, context.configPath)
      if (result.success) {
        await promptAndSignSecurityState(context.interaction, { configPath: context.configPath })
      }
      return result.message
    },
    {
      name: 'remove_blocked_command',
      description: 'Remove a command or pattern from the blocked commands list in settings so it is no longer blocked. Use when the user asks to unblock or allow a previously blocked command.',
      schema: z.object({
        command: z.string().describe('The command pattern or executable name to remove from the blocked list')
      })
    }
  )

  const listBlockedCommandsTool = tool(
    async () => {
      const blocked = listBlockedCommands(context.configPath)
      if (blocked.length === 0) {
        return 'No blocked commands configured in settings.'
      }
      const lines = ['Blocked commands:']
      blocked.forEach(cmd => lines.push(`  - ${cmd}`))
      return lines.join('\n')
    },
    {
      name: 'list_blocked_commands',
      description: 'List all blocked commands configured in settings. Use when the user asks what commands are blocked, disallowed, or forbidden.',
      schema: z.object({})
    }
  )

  return [
    addAllowedCommandTool,
    removeAllowedCommandTool,
    listAllowedCommandsTool,
    addBlockedCommandTool,
    removeBlockedCommandTool,
    listBlockedCommandsTool
  ]
}
