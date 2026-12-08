import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import { ToolContext } from './index'

export interface TabInfo {
  index: number
  label: string
  cwd: string
  program?: string
  active: boolean
  status: string
}

export interface TabCloseResult {
  closed: TabInfo[]
  remaining: TabInfo[]
}

export interface TabController {
  listTabs: () => TabInfo[]
  openTab: (options?: { cwd?: string, switchTo?: boolean, count?: number }) => Promise<TabInfo[]>
  switchTab: (target: { index?: number, direction?: 'next' | 'previous', label?: string }) => TabInfo | null
  closeTab: (target?: { index?: number, label?: string }) => TabCloseResult
  closeOtherTabs: (keep?: { index?: number, label?: string }) => TabCloseResult
}

function formatTabList(tabs: TabInfo[]): string {
  if (tabs.length === 0) {
    return 'No open tabs.'
  }
  return tabs.map(tab => {
    const activeMark = tab.active ? ' (active)' : ''
    const progPart = tab.program ? `, running: ${tab.program}` : ''
    return `${tab.index}: ${tab.label}${activeMark} [status: ${tab.status}, cwd: ${tab.cwd}${progPart}]`
  }).join('\n')
}

export type DirectTabIntent =
  | { type: 'list' }
  | { type: 'open', count: number, switchTo: boolean }
  | { type: 'switch_index', index: number }
  | { type: 'switch_direction', direction: 'next' | 'previous' }
  | { type: 'close_current' }
  | { type: 'close_index', index: number }
  | { type: 'close_others', index?: number }

const COMPLEX_TAB_MODIFIER_PATTERN = /\b(run|exec|execute|running|start|launch|in\s+(?:dir|folder|directory|path|[~/]))\b/i

export function matchDirectTabIntent(input: string): DirectTabIntent | null {
  const trimmed = input.trim()
  if (!trimmed || !/\btabs?\b/i.test(trimmed)) {
    return null
  }
  if (COMPLEX_TAB_MODIFIER_PATTERN.test(trimmed)) {
    return null
  }

  // Close all other tabs (e.g. "remove all tabs but this one", "close all other tabs", "close every tab except tab 2")
  if (/\b(close|remove|kill|delete)\b/i.test(trimmed) && (
    /\bother\s+tabs?\b/i.test(trimmed) ||
    /\b(all|every)\b.*\btabs?\b.*\b(but|except)\b/i.test(trimmed)
  )) {
    const keepMatch = trimmed.match(/\b(?:but|except)\s+(?:tab\s*#?)(\d+)\b/i)
    return {
      type: 'close_others',
      ...(keepMatch ? { index: parseInt(keepMatch[1], 10) } : {})
    }
  }

  // Close specific tab by index (e.g. "close tab 2", "remove tab #3")
  const closeIdxMatch = trimmed.match(/\b(?:close|remove|kill|delete)\b.*\btab\s*#?(\d+)\b/i)
  if (closeIdxMatch) {
    return { type: 'close_index', index: parseInt(closeIdxMatch[1], 10) }
  }

  // Close current tab (e.g. "close this tab", "remove current tab", "close tab")
  if (/\b(?:close|remove|kill|delete)\b(?:\s+(?:this|the|current|active))?\s+tab\b/i.test(trimmed)) {
    return { type: 'close_current' }
  }

  // Open / add / create new tab(s) (e.g. "add another tab", "add another tab and switch to it", "open 2 new tabs")
  const openMatch = trimmed.match(/\b(?:add|open|create|make|new)\b(?:\s+(a|an|another|one|\d+))?(?:\s+new)?\s+tabs?\b/i)
  if (openMatch) {
    const countToken = openMatch[1]
    const parsedCount = countToken && /^\d+$/.test(countToken) ? parseInt(countToken, 10) : 1
    const count = Math.max(1, Math.min(9, parsedCount))
    const switchTo = !/\b(background|without\s+switching|don'?t\s+switch|do\s+not\s+switch|stay\s+here)\b/i.test(trimmed)
    return { type: 'open', count, switchTo }
  }

  // Switch to next / previous tab
  if (/\bnext\s+tab\b/i.test(trimmed)) {
    return { type: 'switch_direction', direction: 'next' }
  }
  if (/\b(?:prev|previous)\s+tab\b/i.test(trimmed)) {
    return { type: 'switch_direction', direction: 'previous' }
  }

  // Switch to tab N (also handles common typo "swith to tab 2")
  const switchIdxMatch = trimmed.match(/\b(?:switch|swith|go|jump|move|focus|select)\b.*\btab\s*#?(\d+)\b/i) ||
    trimmed.match(/^tab\s*#?(\d+)$/i)
  if (switchIdxMatch) {
    return { type: 'switch_index', index: parseInt(switchIdxMatch[1], 10) }
  }

  // List tabs
  if (/\b(?:list|show|what)\b.*\btabs?\b/i.test(trimmed)) {
    return { type: 'list' }
  }

  return null
}

export async function executeDirectTabIntent(
  input: string,
  controller: TabController
): Promise<string | null> {
  const intent = matchDirectTabIntent(input)
  if (!intent) return null

  if (intent.type === 'list') {
    return formatTabList(controller.listTabs())
  }

  if (intent.type === 'open') {
    const created = await controller.openTab({
      count: intent.count,
      switchTo: intent.switchTo
    })
    if (created.length === 0) {
      return 'Failed to open a new tab.'
    }
    const summary = created.map(t => `tab ${t.index} (${t.label})`).join(', ')
    return intent.switchTo ? `Opened ${summary} and switched to it.` : `Opened ${summary} in the background.`
  }

  if (intent.type === 'switch_direction') {
    const target = controller.switchTab({ direction: intent.direction })
    return target ? `Switched to tab ${target.index} (${target.label}).` : 'No other tabs to switch to.'
  }

  if (intent.type === 'switch_index') {
    const target = controller.switchTab({ index: intent.index })
    if (!target) {
      return `Tab ${intent.index} not found. Open tabs:\n${formatTabList(controller.listTabs())}`
    }
    return `Switched to tab ${target.index} (${target.label}).`
  }

  if (intent.type === 'close_current') {
    const result = controller.closeTab()
    if (result.closed.length === 0) return 'No tabs were closed.'
    const closed = result.closed.map(t => `tab ${t.index} (${t.label})`).join(', ')
    return `Closed ${closed}.`
  }

  if (intent.type === 'close_index') {
    const result = controller.closeTab({ index: intent.index })
    if (result.closed.length === 0) {
      return `Tab ${intent.index} not found. Open tabs:\n${formatTabList(result.remaining)}`
    }
    const closed = result.closed.map(t => `tab ${t.index} (${t.label})`).join(', ')
    return `Closed ${closed}.`
  }

  const result = controller.closeOtherTabs(intent.index !== undefined ? { index: intent.index } : undefined)
  if (result.closed.length === 0) {
    return 'No other tabs to close.'
  }
  const closed = result.closed.map(t => `tab ${t.index} (${t.label})`).join(', ')
  return `Closed ${closed}.`
}

export function getTabTools(context: ToolContext) {
  if (!context.tabController) {
    return []
  }

  const controller = context.tabController

  const listTabsTool = tool(
    async () => {
      const tabs = controller.listTabs()
      return formatTabList(tabs)
    },
    {
      name: 'list_tabs',
      description: 'List all open Hal session tabs with their 1-based index, label, current working directory, active state, and status.',
      schema: z.object({})
    }
  )

  const openTabTool = tool(
    async ({ count, cwd, switchTo }) => {
      const created = await controller.openTab({
        count: count ?? 1,
        cwd,
        switchTo: switchTo ?? true
      })
      if (created.length === 0) {
        return 'Failed to open a new tab.'
      }
      const summary = created.map(t => `tab ${t.index} (${t.label})`).join(', ')
      const switchedMsg = (switchTo ?? true) ? ' and switched to it' : ' in the background'
      return `Opened ${summary}${switchedMsg}.`
    },
    {
      name: 'open_tab',
      description: 'Immediately open one or more new Hal session tabs without asking for confirmation. Defaults to opening 1 tab and switching to it.',
      metadata: { breaksLoop: true, directUIOutput: true },
      schema: z.object({
        count: z.number().int().min(1).max(9).optional().describe('Number of new tabs to open (default 1)'),
        cwd: z.string().optional().describe('Optional starting directory for the new tab(s)'),
        switchTo: z.boolean().optional().describe('Whether to switch to the new tab (default true)')
      })
    }
  )

  const switchTabTool = tool(
    async ({ index, direction, label }) => {
      const target = controller.switchTab({ index, direction, label })
      if (!target) {
        const tabs = controller.listTabs()
        return `Could not find matching tab. Open tabs:\n${formatTabList(tabs)}`
      }
      return `Switched to tab ${target.index} (${target.label}).`
    },
    {
      name: 'switch_tab',
      description: 'Immediately switch to another Hal session tab without asking for confirmation, by 1-based index (e.g. 2), direction ("next" or "previous"), or tab label.',
      metadata: { breaksLoop: true, directUIOutput: true },
      schema: z.object({
        index: z.number().int().min(1).optional().describe('1-based tab number to switch to (e.g. 1, 2, 3)'),
        direction: z.enum(['next', 'previous']).optional().describe('Relative direction to switch tabs'),
        label: z.string().optional().describe('Tab name/label to match (case-insensitive)')
      })
    }
  )

  const closeTabsTool = tool(
    async ({ mode, index, label }) => {
      let result: TabCloseResult

      if (mode === 'others') {
        result = controller.closeOtherTabs({ index, label })
      } else if (mode === 'by_index') {
        result = controller.closeTab({ index })
      } else if (mode === 'by_label') {
        result = controller.closeTab({ label })
      } else {
        result = controller.closeTab()
      }

      if (result.closed.length === 0) {
        return `No tabs were closed. Open tabs:\n${formatTabList(result.remaining)}`
      }

      const closedSummary = result.closed.map(t => `tab ${t.index} (${t.label})`).join(', ')
      return `Closed ${closedSummary}. Remaining tabs (${result.remaining.length}):\n${formatTabList(result.remaining)}`
    },
    {
      name: 'close_tabs',
      description: 'Immediately close one or more Hal session tabs without asking for confirmation. Use mode="current" to close the active tab, mode="by_index" to close a specific 1-based tab, mode="by_label" to close a tab by name, or mode="others" to close all tabs except the active one (or except the specified index/label).',
      metadata: { breaksLoop: true, directUIOutput: true },
      schema: z.object({
        mode: z.enum(['current', 'by_index', 'by_label', 'others']).describe('Which tab(s) to close'),
        index: z.number().int().min(1).optional().describe('1-based tab number (to close for by_index, or to keep for others)'),
        label: z.string().optional().describe('Tab label (to close for by_label, or to keep for others)')
      })
    }
  )

  return [
    listTabsTool,
    openTabTool,
    switchTabTool,
    closeTabsTool
  ]
}
