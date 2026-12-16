import { describe, expect, it, vi } from 'vitest'
import {
  executeDirectTabIntent,
  getTabTools,
  matchDirectTabIntent,
  TabController,
  TabInfo
} from '../../src/tools/tabs'

function createMockController(overrides: Partial<TabController> = {}): TabController {
  const tabs: TabInfo[] = [
    { index: 1, id: 'tab-1', label: 'main', active: true, cwd: '/tmp', status: 'idle' },
    { index: 2, id: 'tab-2', label: 'server', active: false, cwd: '/tmp/app', status: 'running', runningCommand: 'npm start' }
  ]
  return {
    listTabs: vi.fn(() => tabs),
    openTab: vi.fn(() => [{ index: 3, id: 'tab-3', label: 'new', active: true, cwd: '/tmp', status: 'idle' }]),
    switchTab: vi.fn((target) => {
      if (target.direction === 'next') return tabs[1]
      if (target.direction === 'previous') return tabs[0]
      if (target.index) return tabs.find(t => t.index === target.index) || null
      if (target.label) return tabs.find(t => t.label === target.label) || null
      return null
    }),
    moveTab: vi.fn(() => ({ moved: tabs[0], fromIndex: 1, toIndex: 2, tabs })),
    renameTab: vi.fn(() => tabs[0]),
    closeTab: vi.fn((target) => {
      if (!target) return { closed: [tabs[0]], remaining: [tabs[1]] }
      if (target.others) return { closed: [tabs[1]], remaining: [tabs[0]] }
      if (target.index) {
        const found = tabs.find(t => t.index === target.index)
        return found
          ? { closed: [found], remaining: tabs.filter(t => t.index !== target.index) }
          : { closed: [], remaining: tabs }
      }
      if (target.label) {
        const found = tabs.find(t => t.label === target.label)
        return found
          ? { closed: [found], remaining: tabs.filter(t => t.label !== target.label) }
          : { closed: [], remaining: tabs }
      }
      return { closed: [], remaining: tabs }
    }),
    closeOtherTabs: vi.fn(() => ({ closed: [tabs[1]], remaining: [tabs[0]] })),
    ...overrides
  }
}

describe('tab tools and direct intents', () => {
  it('matches direct tab intents for list, switch, close, and returns null for unrelated prompts', () => {
    expect(matchDirectTabIntent('list tabs')).toEqual({ type: 'list' })
    expect(matchDirectTabIntent('show all tabs')).toEqual({ type: 'list' })
    expect(matchDirectTabIntent('next tab')).toEqual({ type: 'switch_direction', direction: 'next' })
    expect(matchDirectTabIntent('previous tab')).toEqual({ type: 'switch_direction', direction: 'previous' })
    expect(matchDirectTabIntent('close tab 2')).toEqual({ type: 'close_index', index: 2 })
    expect(matchDirectTabIntent('close this tab')).toEqual({ type: 'close_current' })
    expect(matchDirectTabIntent('what is the weather today')).toBeNull()
    expect(matchDirectTabIntent('')).toBeNull()
  })

  it('executes direct tab intents including empty/failure branches', async () => {
    const controller = createMockController()

    expect(await executeDirectTabIntent('list tabs', controller)).toContain('1: main')
    expect(await executeDirectTabIntent('next tab', controller)).toBe('Switched to tab 2 (server).')
    expect(await executeDirectTabIntent('previous tab', controller)).toBe('Switched to tab 1 (main).')
    expect(await executeDirectTabIntent('switch to tab 9', controller)).toContain('Tab 9 not found.')
    expect(await executeDirectTabIntent('close this tab', controller)).toBe('Closed tab 1 (main).')
    expect(await executeDirectTabIntent('close tab 2', controller)).toBe('Closed tab 2 (server).')
    expect(await executeDirectTabIntent('close tab 9', controller)).toContain('Tab 9 not found.')
    expect(await executeDirectTabIntent('unrelated prompt', controller)).toBeNull()

    const emptyController = createMockController({
      listTabs: vi.fn(() => []),
      openTab: vi.fn(() => []),
      switchTab: vi.fn(() => null),
      closeTab: vi.fn(() => ({ closed: [], remaining: [] })),
      closeOtherTabs: vi.fn(() => ({ closed: [], remaining: [] }))
    })
    expect(await executeDirectTabIntent('list tabs', emptyController)).toBe('No open tabs.')
    expect(await executeDirectTabIntent('open a new tab', emptyController)).toBe('Failed to open a new tab.')
    expect(await executeDirectTabIntent('next tab', emptyController)).toBe('No other tabs to switch to.')
    expect(await executeDirectTabIntent('close this tab', emptyController)).toBe('No tabs were closed.')
    expect(await executeDirectTabIntent('close all other tabs', emptyController)).toBe('No other tabs to close.')
  })

  it('handles tool invocations for open, switch, and close failure/index/label paths', async () => {
    const controller = createMockController({
      openTab: vi.fn(() => []),
      switchTab: vi.fn(() => null)
    })
    const tools = getTabTools({ tabController: controller } as Parameters<typeof getTabTools>[0])
    const openTool = tools.find(t => t.name === 'open_tab')!
    const switchTool = tools.find(t => t.name === 'switch_tab')!
    const closeTool = tools.find(t => t.name === 'close_tabs')!

    expect(await openTool.invoke({})).toBe('Failed to open a new tab.')
    expect(await switchTool.invoke({ index: 99 })).toContain('Could not find matching tab.')
    expect(await closeTool.invoke({ mode: 'by_index', index: 2 })).toContain('Closed tab 2 (server).')
    expect(await closeTool.invoke({ mode: 'by_label', label: 'server' })).toContain('Closed tab 2 (server).')
    expect(await closeTool.invoke({ mode: 'by_index', index: 99 })).toContain('No tabs were closed.')
  })
})
