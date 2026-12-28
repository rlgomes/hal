import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import { getMessagesConfig, loadConfig } from '../config'
import { clearHalMessages, readHalMessages } from '../shell/messages'
import type { ToolContext } from './index'

export interface ShellControlHandler {
  clearChat: () => void
  reloadHal: () => void
  exitHal: () => void
  getShortcutsText: () => string
  getHelpText: () => string
  runUpdate: (checkOnly: boolean, version?: string) => Promise<void>
  notify?: (message: string, options?: { color?: 'green' | 'orange' | 'yellow' | 'red', ttlMs?: number }) => void
  setStatusBarPosition?: (position?: 'top' | 'bottom') => 'top' | 'bottom'
}

export function getShellControlTools(context: ToolContext) {
  const clearChatTool = tool(
    async () => {
      if (!context.shellControl) {
        return 'Chat clearing is not available in this session.'
      }
      context.shellControl.clearChat()
      return 'Cleared the chat window and rotated conversation history.'
    },
    {
      name: 'clear_chat',
      description: 'Clear the Hal chat window and reset the current conversation history (equivalent to /clear).',
      schema: z.object({})
    }
  )

  const reloadHalTool = tool(
    async () => {
      if (!context.shellControl) {
        return 'Reloading Hal is not available in this session.'
      }
      context.shellControl.reloadHal()
      return 'Reloading Hal in place and restoring this session.'
    },
    {
      name: 'reload_hal',
      description: 'Restart Hal in place while restoring the current session and tabs (equivalent to /reload).',
      schema: z.object({})
    }
  )

  const exitHalTool = tool(
    async () => {
      if (!context.shellControl) {
        return 'Exiting Hal is not available in this session.'
      }
      context.shellControl.exitHal()
      return 'Exiting Hal and saving the current session.'
    },
    {
      name: 'exit_hal',
      description: 'Exit Hal and save the current session so it can be resumed with "hal -r" (equivalent to /exit).',
      schema: z.object({})
    }
  )

  const showShortcutsTool = tool(
    async () => {
      if (!context.shellControl) {
        return 'Shortcut information is not available in this session.'
      }
      return context.shellControl.getShortcutsText()
    },
    {
      name: 'show_shortcuts',
      description: 'Show the configured keyboard shortcuts for Hal chat, diagnostics, and tabs (equivalent to /shortcuts).',
      schema: z.object({})
    }
  )

  const showHelpTool = tool(
    async () => {
      if (!context.shellControl) {
        return 'Help text is not available in this session.'
      }
      return context.shellControl.getHelpText()
    },
    {
      name: 'show_help',
      description: 'Show available Hal slash commands and capabilities (equivalent to /help).',
      schema: z.object({})
    }
  )

  const updateHalTool = tool(
    async ({ checkOnly, version }: { checkOnly?: boolean; version?: string }) => {
      if (!context.shellControl) {
        return 'Hal update is not available in this session.'
      }
      if (version) {
        await context.shellControl.runUpdate(Boolean(checkOnly), version)
        return `Started Hal update to ${version}.`
      }
      await context.shellControl.runUpdate(Boolean(checkOnly))
      return checkOnly ? 'Checked for Hal updates.' : 'Started Hal update.'
    },
    {
      name: 'update_hal',
      description: 'Check for a new Hal release or install the latest (or a specific) Hal update (equivalent to /update, /update check, or hal update --version <tag>).',
      schema: z.object({
        checkOnly: z.boolean().optional().describe('Set to true to only check for updates without installing'),
        version: z.string().optional().describe('Optional release tag to install (e.g. v0.2.0)')
      })
    }
  )

  const notifyBannerTool = tool(
    async ({
      message,
      color,
      durationSeconds
    }: {
      message: string
      color?: 'green' | 'orange' | 'yellow' | 'red'
      durationSeconds?: number
    }) => {
      if (!context.shellControl?.notify) {
        return 'Status bar notifications are not available in this session.'
      }
      const trimmed = message.trim()
      const ttlMs = durationSeconds !== undefined ? Math.max(0, Math.round(durationSeconds * 1000)) : undefined
      context.shellControl.notify(trimmed, { color, ttlMs })
      return JSON.stringify({
        ok: true,
        cleared: trimmed.length === 0,
        message: trimmed,
        color: color ?? 'default',
        durationSeconds: durationSeconds ?? 8
      })
    },
    {
      name: 'notify_banner',
      description: 'Display or clear a temporary banner message in the Hal status bar (equivalent to hal notify).',
      schema: z.object({
        message: z.string().describe('Banner text to display, or empty string to clear the active banner'),
        color: z.enum(['green', 'orange', 'yellow', 'red']).optional().describe('Optional banner text color'),
        durationSeconds: z.number().nonnegative().optional().describe('Duration in seconds (default: 8, 0 to keep until replaced)')
      })
    }
  )

  const setStatusBarPositionTool = tool(
    async ({ position }: { position?: 'top' | 'bottom' }) => {
      if (!context.shellControl?.setStatusBarPosition) {
        return 'Live status bar positioning is not available in this session.'
      }
      const next = context.shellControl.setStatusBarPosition(position)
      return JSON.stringify({ ok: true, position: next })
    },
    {
      name: 'set_status_bar_position',
      description: 'Move the Hal status bar and tabs to the top or bottom of the terminal immediately (equivalent to /position [top|bottom]). If position is omitted, toggles between top and bottom.',
      schema: z.object({
        position: z.enum(['top', 'bottom']).optional().describe('Target placement: "top" or "bottom" (omit to toggle)')
      })
    }
  )

  const halMessagesTool = tool(
    async ({
      action = 'read',
      kind,
      limit = 50,
      olderThanHours
    }: {
      action?: 'read' | 'clear'
      kind?: 'message' | 'state' | 'alert'
      limit?: number
      olderThanHours?: number
    }) => {
      const retentionHours = getMessagesConfig(loadConfig(context.configPath)).retentionHours
      if (action === 'clear') {
        const res = clearHalMessages({ olderThanHours })
        return JSON.stringify({ ...res, retentionHours }, null, 2)
      }
      const entries = readHalMessages({ retentionHours, kind, limit })
      return JSON.stringify({ retentionHours, count: entries.length, entries }, null, 2)
    },
    {
      name: 'hal_messages',
      description: 'Read or clear logged Hal status-bar messages and state changes (equivalent to hal messages).',
      schema: z.object({
        action: z.enum(['read', 'clear']).optional().describe('Whether to read or clear logged messages (default: read)'),
        kind: z.enum(['message', 'state', 'alert']).optional().describe('Optional filter by entry kind'),
        limit: z.number().int().positive().optional().describe('Maximum number of entries to return (default: 50)'),
        olderThanHours: z.number().nonnegative().optional().describe('When action is "clear", only remove entries older than this many hours')
      })
    }
  )

  return [
    clearChatTool,
    reloadHalTool,
    exitHalTool,
    showShortcutsTool,
    showHelpTool,
    updateHalTool,
    notifyBannerTool,
    setStatusBarPositionTool,
    halMessagesTool
  ]
}
