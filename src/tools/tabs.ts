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

interface TabMoveTarget {
  index?: number
  label?: string
  position?: number
  direction?: 'left' | 'right'
  steps?: number
}

export interface TabMoveResult {
  tab: TabInfo
  fromIndex: number
  toIndex: number
  moved: boolean
}

interface TabRenameTarget {
  index?: number
  label?: string
  name: string
}

export interface TabRenameResult {
  tab: TabInfo
  previousLabel: string
  newLabel: string
}

export type SplitDirection = 'horizontal' | 'vertical'

export interface TabSplitResult {
  direction: SplitDirection
  firstTab: TabInfo
  secondTab: TabInfo
  focusedTab?: TabInfo
}

export interface TabController {
  listTabs: () => TabInfo[]
  openTab: (options?: { cwd?: string, switchTo?: boolean, count?: number }) => Promise<TabInfo[]>
  switchTab: (target: { index?: number, direction?: 'next' | 'previous', label?: string }) => TabInfo | null
  moveTab: (target: TabMoveTarget) => TabMoveResult | null
  renameTab: (target: TabRenameTarget) => TabRenameResult | null
  closeTab: (target?: { index?: number, label?: string }) => TabCloseResult
  closeOtherTabs: (keep?: { index?: number, label?: string }) => TabCloseResult
  splitTabs?: (options?: { firstIndex?: number, secondIndex?: number, direction?: SplitDirection }) => { ok: boolean, message: string, result?: TabSplitResult }
  switchSplitPane?: () => TabInfo | null
  unsplitTabs?: () => TabInfo | null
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
  | { type: 'move_position', position: number | 'last', index?: number }
  | { type: 'move_direction', direction: 'left' | 'right', steps: number, index?: number }
  | { type: 'rename', name: string, index?: number }
  | { type: 'close_current' }
  | { type: 'close_index', index: number }
  | { type: 'close_others', index?: number }
  | { type: 'split', direction: SplitDirection, firstIndex?: number, secondIndex?: number }
  | { type: 'split_switch' }
  | { type: 'unsplit' }

const COMPLEX_TAB_MODIFIER_PATTERN = /\b(run|exec|execute|running|launch|in\s+(?:dir|folder|directory|path|[~/]))\b|(?<!\b(?:the|to|at)\s+)\bstart\b/i
const TAB_NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
  sixth: 6,
  seventh: 7,
  eighth: 8,
  ninth: 9
}

function parseTabNumberToken(token?: string): number | null {
  if (!token) return null
  const normalized = token.trim().toLowerCase()
  const numericOrOrdinal = normalized.match(/^(\d+)(?:st|nd|rd|th)?$/)
  if (numericOrOrdinal) {
    const parsed = parseInt(numericOrOrdinal[1], 10)
    return parsed >= 1 ? parsed : null
  }
  return TAB_NUMBER_WORDS[normalized] ?? null
}

function stripSurroundingQuotes(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length >= 2) {
    const first = trimmed[0]
    const last = trimmed[trimmed.length - 1]
    if ((first === '\'' && last === '\'') || (first === '"' && last === '"') || (first === '`' && last === '`')) {
      return trimmed.slice(1, -1).trim()
    }
  }
  return trimmed
}

function formatRenameResult(result: TabRenameResult | null, controller: TabController, requestedName: string): string {
  if (!result) {
    return `Could not rename tab. Open tabs:\n${formatTabList(controller.listTabs())}`
  }
  if (!requestedName.trim()) {
    return `Reset tab ${result.tab.index} name to '${result.newLabel}'.`
  }
  return `Renamed tab ${result.tab.index} from '${result.previousLabel}' to '${result.newLabel}'.`
}

function formatMoveResult(result: TabMoveResult | null, controller: TabController): string {
  if (!result) {
    return `Could not move tab. Open tabs:\n${formatTabList(controller.listTabs())}`
  }
  if (!result.moved) {
    return `Tab ${result.tab.index} (${result.tab.label}) is already at position ${result.toIndex}.`
  }
  return `Moved tab (${result.tab.label}) from position ${result.fromIndex} to position ${result.toIndex}.`
}

export function matchDirectTabIntent(input: string): DirectTabIntent | null {
  const trimmed = input.trim()
  if (!trimmed) {
    return null
  }

  // Rename tab (supports "tab" or "prompt", e.g. "rename the current prompt to 'blah blah'", "rename the 3rd tab to \"something else\"", "rename tab 2 to logs")
  const renameMatch = trimmed.match(
    /^(?:(?:please|can\s+you|could\s+you)\s+)*(?:rename|renmae|renam|name|label)\s+(?:(?:the\s+)?(?:(\d+(?:st|nd|rd|th)?|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)\s+)?(?:this|the|current|active)?\s*(?:tab|prompt)(?:\s*#?(\d+))?)\s+(?:to|as)\s+(.+)$/i
  )
  if (renameMatch) {
    const indexToken = renameMatch[1] ?? renameMatch[2]
    const index = parseTabNumberToken(indexToken)
    const name = stripSurroundingQuotes(renameMatch[3])
    if (name) {
      return {
        type: 'rename',
        name,
        ...(index !== null ? { index } : {})
      }
    }
  }

  const resetNameMatch = trimmed.match(
    /^(?:please\s+)?(?:reset|clear)\s+(?:the\s+)?(?:(\d+(?:st|nd|rd|th)?|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)\s+)?(?:(?:this|the|current|active)\s+)?(?:tab|prompt)(?:\s*#?(\d+))?(?:'s)?\s+(?:name|title|label)$/i
  )
  if (resetNameMatch) {
    const indexToken = resetNameMatch[1] ?? resetNameMatch[2]
    const index = parseTabNumberToken(indexToken)
    return {
      type: 'rename',
      name: '',
      ...(index !== null ? { index } : {})
    }
  }

  if (/\bunsplit\b|\b(?:close|exit|end|stop)\s+(?:the\s+)?split\b/i.test(trimmed)) {
    return { type: 'unsplit' }
  }

  if (/\b(?:switch|toggle|swap)\s+(?:the\s+)?(?:split|pane)\b|\bswitch\s+to\s+(?:the\s+)?other\s+(?:split|pane)\b/i.test(trimmed)) {
    return { type: 'split_switch' }
  }

  const isVerticalSplit = /\bvsplit\b|\bvertical(?:ly)?\s+split\b|\bover\s+each\s+other\b|\bstack(?:ed)?\b.*\btabs?\b|\btabs?\b.*\bstack(?:ed)?\b|\btop\s+(?:and|&)\s+bottom\b/i.test(trimmed)
  const isHorizontalSplit = !isVerticalSplit && /\bsplit\b|\bside\s+by\s+side\b/i.test(trimmed)
  if ((isVerticalSplit || isHorizontalSplit) && !COMPLEX_TAB_MODIFIER_PATTERN.test(trimmed)) {
    const nums = Array.from(trimmed.matchAll(/\b([1-9])\b/g)).map(m => parseInt(m[1], 10) - 1)
    return {
      type: 'split',
      direction: isVerticalSplit ? 'vertical' : 'horizontal',
      ...(nums.length >= 2 ? { firstIndex: nums[0], secondIndex: nums[1] } : {})
    }
  }

  if (!/\btabs?\b/i.test(trimmed)) {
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

  // Move tab left / right (e.g. "move this tab left by 1", "move tab 3 right", "move this tab 2 positions left")
  const moveDirAfterMatch = trimmed.match(
    /\b(?:move|shift|reorder|put)\b\s+(?:(?:this|the|current|active)\s+tab|tab(?:\s*#?(\d+))?)\s+(?:to\s+the\s+)?(left|right|rigth)(?:\s+(?:by\s+)?(\d+|one|two|three|four|five|six|seven|eight|nine)\b)?/i
  )
  if (moveDirAfterMatch) {
    const sourceIndex = moveDirAfterMatch[1] ? parseInt(moveDirAfterMatch[1], 10) : undefined
    const direction = moveDirAfterMatch[2].toLowerCase() === 'left' ? 'left' : 'right'
    const steps = parseTabNumberToken(moveDirAfterMatch[3]) ?? 1
    return {
      type: 'move_direction',
      direction,
      steps,
      ...(sourceIndex !== undefined ? { index: sourceIndex } : {})
    }
  }

  const moveDirBeforeMatch = trimmed.match(
    /\b(?:move|shift|reorder|put)\b\s+(?:(?:this|the|current|active)\s+tab|tab(?:\s*#?(\d+))?)\s+(\d+|one|two|three|four|five|six|seven|eight|nine)\s+(?:(?:positions?|places?|spots?|spaces?|slots?|tabs?)\s+)?(?:to\s+the\s+)?(left|right|rigth)\b/i
  )
  if (moveDirBeforeMatch) {
    const sourceIndex = moveDirBeforeMatch[1] ? parseInt(moveDirBeforeMatch[1], 10) : undefined
    const steps = parseTabNumberToken(moveDirBeforeMatch[2]) ?? 1
    const direction = moveDirBeforeMatch[3].toLowerCase() === 'left' ? 'left' : 'right'
    return {
      type: 'move_direction',
      direction,
      steps,
      ...(sourceIndex !== undefined ? { index: sourceIndex } : {})
    }
  }

  // Move tab to absolute position (e.g. "move this tab to position 1", "move tab 3 to 1", "move this tab to the first position")
  const movePosMatch = trimmed.match(
    /\b(?:move|shift|reorder|put)\b\s+(?:(?:this|the|current|active)\s+tab|tab(?:\s*#?(\d+))?)\s+(?:to|at|into)\s+(?:the\s+)?(?:(?:position|pos|slot|index|spot|place)\s*#?(\d+|one|two|three|four|five|six|seven|eight|nine|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)|#?(\d+|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)(?:\s+(?:position|pos|slot|spot|place))?)\b/i
  )
  if (movePosMatch) {
    const sourceIndex = movePosMatch[1] ? parseInt(movePosMatch[1], 10) : undefined
    const position = parseTabNumberToken(movePosMatch[2] ?? movePosMatch[3])
    if (position !== null) {
      return {
        type: 'move_position',
        position,
        ...(sourceIndex !== undefined ? { index: sourceIndex } : {})
      }
    }
  }

  const moveStartMatch = trimmed.match(
    /\b(?:move|shift|reorder|put)\b\s+(?:(?:this|the|current|active)\s+tab|tab(?:\s*#?(\d+))?)\s+(?:to|at)\s+(?:the\s+)?(?:start|beginning|front)\b/i
  )
  if (moveStartMatch) {
    const sourceIndex = moveStartMatch[1] ? parseInt(moveStartMatch[1], 10) : undefined
    return {
      type: 'move_position',
      position: 1,
      ...(sourceIndex !== undefined ? { index: sourceIndex } : {})
    }
  }

  const moveEndMatch = trimmed.match(
    /\b(?:move|shift|reorder|put)\b\s+(?:(?:this|the|current|active)\s+tab|tab(?:\s*#?(\d+))?)\s+(?:to|at)\s+(?:the\s+)?(?:end|last(?:\s+(?:position|pos|slot|spot|place))?)\b/i
  )
  if (moveEndMatch) {
    const sourceIndex = moveEndMatch[1] ? parseInt(moveEndMatch[1], 10) : undefined
    return {
      type: 'move_position',
      position: 'last',
      ...(sourceIndex !== undefined ? { index: sourceIndex } : {})
    }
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

  if (intent.type === 'split') {
    if (!controller.splitTabs) {
      return 'Splitting tabs is not available in this session.'
    }
    const res = controller.splitTabs({
      firstIndex: intent.firstIndex,
      secondIndex: intent.secondIndex,
      direction: intent.direction
    })
    return res.message
  }

  if (intent.type === 'split_switch') {
    if (!controller.switchSplitPane) {
      return 'Split pane switching is not available in this session.'
    }
    const focused = controller.switchSplitPane()
    return focused ? `Switched split focus to tab ${focused.index} (${focused.label}).` : 'No active split view.'
  }

  if (intent.type === 'unsplit') {
    if (!controller.unsplitTabs) {
      return 'Unsplitting tabs is not available in this session.'
    }
    const focused = controller.unsplitTabs()
    return focused ? `Unsplit view; restored tab ${focused.index} (${focused.label}).` : 'No active split view.'
  }

  if (intent.type === 'move_position') {
    const targetPosition = intent.position === 'last'
      ? Math.max(1, controller.listTabs().length)
      : intent.position
    const result = controller.moveTab({
      index: intent.index,
      position: targetPosition
    })
    return formatMoveResult(result, controller)
  }

  if (intent.type === 'move_direction') {
    const result = controller.moveTab({
      index: intent.index,
      direction: intent.direction,
      steps: intent.steps
    })
    return formatMoveResult(result, controller)
  }

  if (intent.type === 'rename') {
    const result = controller.renameTab({
      index: intent.index,
      name: intent.name
    })
    return formatRenameResult(result, controller, intent.name)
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

  const moveTabTool = tool(
    async ({ index, label, position, direction, steps }) => {
      const result = controller.moveTab({
        index,
        label,
        position,
        direction,
        steps
      })
      return formatMoveResult(result, controller)
    },
    {
      name: 'move_tab',
      description: 'Immediately move or reorder a Hal session tab without asking for confirmation, either to a 1-based position (e.g. position=1) or left/right by a number of steps (e.g. direction="left", steps=1). Defaults to moving the active tab.',
      metadata: { breaksLoop: true, directUIOutput: true },
      schema: z.object({
        index: z.number().int().min(1).optional().describe('1-based tab number to move (defaults to active tab)'),
        label: z.string().optional().describe('Tab name/label to move (case-insensitive)'),
        position: z.number().int().min(1).optional().describe('1-based destination position to move the tab to (e.g. 1 for first)'),
        direction: z.enum(['left', 'right']).optional().describe('Relative direction to move the tab'),
        steps: z.number().int().min(1).optional().describe('Number of positions to move left or right (default 1)')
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

  const renameTabTool = tool(
    async ({ index, label, name }) => {
      const result = controller.renameTab({ index, label, name })
      return formatRenameResult(result, controller, name)
    },
    {
      name: 'rename_tab',
      description: 'Immediately rename a Hal session tab without asking for confirmation. Defaults to renaming the active tab. Pass an empty string for name to reset the tab back to its automatic directory/program label.',
      metadata: { breaksLoop: true, directUIOutput: true },
      schema: z.object({
        index: z.number().int().min(1).optional().describe('1-based tab number to rename (defaults to active tab)'),
        label: z.string().optional().describe('Current tab name/label to match (case-insensitive)'),
        name: z.string().describe('New custom name for the tab (or empty string to reset to automatic label)')
      })
    }
  )

  const splitTabsTool = tool(
    async ({ firstTab, secondTab, direction }) => {
      if (!controller.splitTabs) {
        return 'Splitting tabs is not available in this session.'
      }
      const res = controller.splitTabs({
        firstIndex: firstTab !== undefined ? firstTab - 1 : undefined,
        secondIndex: secondTab !== undefined ? secondTab - 1 : undefined,
        direction: direction ?? 'horizontal'
      })
      return res.message
    },
    {
      name: 'split_tabs',
      description: 'Split two Hal session tabs side by side (horizontal) or stacked over each other (vertical), ordered left-to-right or top-to-bottom by tab number.',
      metadata: { breaksLoop: true, directUIOutput: true },
      schema: z.object({
        firstTab: z.number().int().min(1).optional().describe('1-based tab number for the first pane'),
        secondTab: z.number().int().min(1).optional().describe('1-based tab number for the second pane'),
        direction: z.enum(['horizontal', 'vertical']).optional().describe('"horizontal" for side-by-side (split), "vertical" for over-each-other (vsplit)')
      })
    }
  )

  const switchSplitPaneTool = tool(
    async () => {
      if (!controller.switchSplitPane) {
        return 'Split pane switching is not available in this session.'
      }
      const focused = controller.switchSplitPane()
      return focused ? `Switched split focus to tab ${focused.index} (${focused.label}).` : 'No active split view.'
    },
    {
      name: 'switch_split_pane',
      description: 'Switch active keyboard and cursor focus between the two panes in a split tab view.',
      metadata: { breaksLoop: true, directUIOutput: true },
      schema: z.object({})
    }
  )

  const unsplitTabsTool = tool(
    async () => {
      if (!controller.unsplitTabs) {
        return 'Unsplitting tabs is not available in this session.'
      }
      const focused = controller.unsplitTabs()
      return focused ? `Unsplit view; restored tab ${focused.index} (${focused.label}).` : 'No active split view.'
    },
    {
      name: 'unsplit_tabs',
      description: 'Exit split tab view and restore the focused tab to full screen.',
      metadata: { breaksLoop: true, directUIOutput: true },
      schema: z.object({})
    }
  )

  return [
    listTabsTool,
    openTabTool,
    switchTabTool,
    moveTabTool,
    renameTabTool,
    closeTabsTool,
    splitTabsTool,
    switchSplitPaneTool,
    unsplitTabsTool
  ]
}
