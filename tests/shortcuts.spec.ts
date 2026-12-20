import { describe, expect, it } from 'vitest'

import {
  decodeKeyInput,
  expandShortcutBindings,
  formatShortcutsMenu,
  getShortcutModifiers,
  getTabsConfig,
  matchesShortcutInput
} from '../src/config'
import { parseTabShortcut } from '../src/shell/tabs'

describe('alternative shortcut modifiers', () => {
  it('resolves global shortcut_modifiers with ctrl default', () => {
    expect(getShortcutModifiers(undefined)).toEqual(['ctrl'])
    expect(getShortcutModifiers({ shortcut_modifiers: ['ctrl', 'alt', 'ctrl'] })).toEqual(['ctrl', 'alt'])
    expect(getShortcutModifiers({ shortcutModifiers: ['control', 'option', 'super', 'meta'] }))
      .toEqual(['ctrl', 'alt', 'cmd', 'meta'])
    expect(getShortcutModifiers({ shortcut_modifiers: 'none' })).toEqual([])
  })

  it('inherits shortcut_modifiers in tabs config unless explicitly overridden', () => {
    const inherited = getTabsConfig({ shortcut_modifiers: ['ctrl', 'alt'] })
    const overridden = getTabsConfig({
      shortcut_modifiers: ['ctrl', 'alt'],
      tabs: { modifier: 'meta' }
    })
    const arrayShortcut = getTabsConfig({
      tabs: {
        modifier: 'ctrl',
        shortcuts: {
          new: ['ctrl+t', 'alt+t'],
          close: 'none'
        }
      }
    })

    expect(inherited.modifiers).toEqual(['ctrl', 'alt'])
    expect(inherited.shortcuts.new).toEqual({ modifiers: ['ctrl', 'alt'], key: 't' })
    expect(overridden.modifiers).toEqual(['meta'])
    expect(arrayShortcut.shortcuts.new).toEqual({ modifiers: ['ctrl', 'alt'], key: 't' })
    expect(arrayShortcut.shortcuts.close).toBeNull()
  })

  it('expands ctrl-based shortcuts to all configured alternative modifiers', () => {
    expect(expandShortcutBindings('ctrl+space', ['ctrl', 'alt'])).toEqual(['ctrl+space', 'alt+space'])
    expect(expandShortcutBindings('ctrl+@', ['ctrl', 'cmd'])).toEqual(['ctrl+space', 'cmd+space'])
    expect(expandShortcutBindings(['ctrl+space', 'meta+k'], ['ctrl', 'alt'])).toEqual(['ctrl+space', 'meta+k'])
    expect(expandShortcutBindings('none', ['ctrl', 'alt'])).toEqual([])
    expect(expandShortcutBindings(undefined, ['ctrl', 'alt'])).toEqual([])
  })

  it('decodes legacy, kitty, and modifyOtherKeys inputs and matches alternatives', () => {
    const bindings = expandShortcutBindings('ctrl+space', ['ctrl', 'alt', 'cmd', 'meta'])

    expect(decodeKeyInput('\x00')).toEqual({ modifier: 'ctrl', key: ' ' })
    expect(decodeKeyInput('\x14')).toEqual({ modifier: 'ctrl', key: 't' })
    expect(decodeKeyInput('\x1bt')).toEqual({ modifier: 'alt', key: 't' })
    expect(decodeKeyInput('\x1b[32;3u')).toEqual({ modifier: 'alt', key: ' ' })
    expect(decodeKeyInput('\x1b[32;9u')).toEqual({ modifier: 'cmd', key: ' ' })
    expect(decodeKeyInput('\x1b[32;33u')).toEqual({ modifier: 'meta', key: ' ' })
    expect(decodeKeyInput('\x1b[32;3:3u')).toBeNull()
    expect(decodeKeyInput('\x1b[27;5;32~')).toEqual({ modifier: 'ctrl', key: ' ' })

    expect(matchesShortcutInput('\x00', bindings)).toBe(true)
    expect(matchesShortcutInput('\x1b ', bindings)).toBe(true)
    expect(matchesShortcutInput('\x1b[32;9u', bindings)).toBe(true)
    expect(matchesShortcutInput('\x1b[32;33u', bindings)).toBe(true)
    expect(matchesShortcutInput('a', bindings)).toBe(false)
    expect(matchesShortcutInput('\x00', [])).toBe(false)
  })

  it('matches tab shortcuts with inherited alternative modifiers', () => {
    const tabsConfig = getTabsConfig({ shortcut_modifiers: ['ctrl', 'alt'] })

    expect(parseTabShortcut('\x14', tabsConfig)).toEqual({ type: 'new' })
    expect(parseTabShortcut('\x1bt', tabsConfig)).toEqual({ type: 'new' })
    expect(parseTabShortcut('\x1b1', tabsConfig)).toEqual({ type: 'switch', index: 0 })
    expect(parseTabShortcut('\x1b[49;5u', tabsConfig)).toEqual({ type: 'switch', index: 0 })
  })

  it('formats /shortcuts menu with expanded alternative bindings', () => {
    const menu = formatShortcutsMenu({
      shortcut: 'ctrl+space',
      diagnosticsShortcut: 'ctrl+d',
      shortcutModifiers: ['ctrl', 'alt'],
      tabsConfig: getTabsConfig({ shortcut_modifiers: ['ctrl', 'alt'] }),
      configPath: '/tmp/config.yaml'
    })

    expect(menu).toContain('Ctrl+Space / Alt+Space - Open/close Hal chat')
    expect(menu).toContain('Ctrl+D / Alt+D - Diagnose last failed command')
    expect(menu).toContain('Tabs (modifier: ctrl, alt):')
    expect(menu).toContain('Ctrl+T / Alt+T - New tab')
  })
})
