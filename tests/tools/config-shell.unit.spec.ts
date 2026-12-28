import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach
} from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {
  getConfigValue,
  setConfigValue
} from '../../src/config'
import { getConfigTools } from '../../src/tools/config'
import { getShellControlTools } from '../../src/tools/shell'
import { selectToolsForInput } from '../../src/tools/router'
import { getTools, ToolContext } from '../../src/tools/index'

describe('config and shell control tools', () => {
  let tmpDir: string
  let configPath: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-config-tools-'))
    configPath = path.join(tmpDir, 'config.yaml')
    fs.writeFileSync(configPath, 'shortcut: ctrl+space\nstatus_bar_position: top\n', 'utf-8')
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('reads, sets, and unsets config values while preserving YAML structure', () => {
    expect(getConfigValue('status_bar_position', configPath)).toBe('top')
    expect(getConfigValue('nonexistent.key', configPath)).toBeUndefined()

    const setRes = setConfigValue('status_bar_position', 'bottom', configPath)
    expect(setRes.success).toBe(true)
    expect(setRes.value).toBe('bottom')
    expect(getConfigValue('status_bar_position', configPath)).toBe('bottom')

    setConfigValue('security.enabled', 'false', configPath)
    expect(getConfigValue('security.enabled', configPath)).toBe(false)

    setConfigValue('routines.log_retention_days', '14', configPath)
    expect(getConfigValue('routines.logRetentionDays', configPath)).toBe(14)

    setConfigValue('hide_for_apps', '["vim","htop"]', configPath)
    expect(getConfigValue('hide_for_apps', configPath)).toEqual(['vim', 'htop'])

    const unsetRes = setConfigValue('status_bar_position', 'unset', configPath)
    expect(unsetRes.success).toBe(true)
    expect(unsetRes.value).toBeUndefined()

    expect(() => getConfigValue('__proto__.polluted', configPath)).toThrow('Invalid config key path')
    expect(() => setConfigValue('', 'foo', configPath)).toThrow('Invalid config key path')
  })

  it('exposes get_config and set_config tools and routes config prompts', async () => {
    const tools = getConfigTools({ configPath } as unknown as ToolContext)
    const getTool = tools.find(t => t.name === 'get_config')!
    const setTool = tools.find(t => t.name === 'set_config')!

    const single = JSON.parse(await getTool.invoke({ key: 'status_bar_position' })) as { found: boolean; value: unknown }
    expect(single).toEqual({ key: 'status_bar_position', found: true, value: 'top' })

    const missing = JSON.parse(await getTool.invoke({ key: 'missing.key' })) as { found: boolean; value: unknown }
    expect(missing).toEqual({ key: 'missing.key', found: false, value: null })

    const full = JSON.parse(await getTool.invoke({})) as Record<string, unknown>
    expect(full.status_bar_position).toBe('top')

    const updated = JSON.parse(await setTool.invoke({ key: 'scroll_mode', value: 'native' })) as { success: boolean; value: unknown }
    expect(updated.success).toBe(true)
    expect(updated.value).toBe('native')

    const selected = selectToolsForInput(tools, { input: 'change status_bar_position setting to bottom' })
    expect(selected.map(t => t.name)).toEqual(['get_config', 'set_config', 'sync_config', 'list_remotes'])

    const notSelected = selectToolsForInput(tools, { input: 'list files in this directory' })
    expect(notSelected).toEqual([])

    const autoSet = getConfigTools({ configPath, autonomous: true } as unknown as ToolContext).find(t => t.name === 'set_config')!
    await expect(autoSet.invoke({ key: 'security.enabled', value: 'false' })).rejects.toThrow(/autonomous mode/)

    await expect(setTool.invoke({ key: 'security.enabled', value: 'false' })).rejects.toThrow(/confirmation is unavailable/)

    const deniedSet = getConfigTools({
      configPath,
      interaction: {
        ask: async () => null,
        confirm: async () => false,
        write: () => {},
        writeLine: () => {}
      }
    } as unknown as ToolContext).find(t => t.name === 'set_config')!
    const deniedRes = JSON.parse(await deniedSet.invoke({ key: 'security.enabled', value: 'false' })) as { success: boolean; cancelled?: boolean }
    expect(deniedRes.success).toBe(false)
    expect(deniedRes.cancelled).toBe(true)

    const approvedSet = getConfigTools({
      configPath,
      interaction: {
        ask: async () => 'y',
        confirm: async () => true,
        write: () => {},
        writeLine: () => {}
      }
    } as unknown as ToolContext).find(t => t.name === 'set_config')!
    const approvedRes = JSON.parse(await approvedSet.invoke({ key: 'security.enabled', value: 'true' })) as { success: boolean; value: unknown }
    expect(approvedRes.success).toBe(true)
    expect(approvedRes.value).toBe(true)
  })

  it('exposes shell control tools for all slash commands and routes prompts to them', async () => {
    const clearChat = vi.fn()
    const reloadHal = vi.fn()
    const exitHal = vi.fn()
    const runUpdate = vi.fn().mockResolvedValue(undefined)
    const notify = vi.fn()
    let currentPos: 'top' | 'bottom' = 'bottom'
    const setStatusBarPosition = vi.fn((pos?: 'top' | 'bottom') => {
      currentPos = pos ?? (currentPos === 'top' ? 'bottom' : 'top')
      return currentPos
    })
    const tools = getShellControlTools({
      shellControl: {
        clearChat,
        reloadHal,
        exitHal,
        getShortcutsText: () => 'Shortcuts: ctrl+space',
        getHelpText: () => 'Help: /clear, /reload, /exit',
        runUpdate,
        notify,
        setStatusBarPosition
      }
    } as unknown as ToolContext)

    await tools.find(t => t.name === 'clear_chat')!.invoke({})
    expect(clearChat).toHaveBeenCalledOnce()

    await tools.find(t => t.name === 'reload_hal')!.invoke({})
    expect(reloadHal).toHaveBeenCalledOnce()

    await tools.find(t => t.name === 'exit_hal')!.invoke({})
    expect(exitHal).toHaveBeenCalledOnce()

    expect(await tools.find(t => t.name === 'show_shortcuts')!.invoke({})).toBe('Shortcuts: ctrl+space')
    expect(await tools.find(t => t.name === 'show_help')!.invoke({})).toBe('Help: /clear, /reload, /exit')

    await tools.find(t => t.name === 'update_hal')!.invoke({ checkOnly: true })
    expect(runUpdate).toHaveBeenCalledWith(true)

    await tools.find(t => t.name === 'update_hal')!.invoke({ version: 'v0.2.0' })
    expect(runUpdate).toHaveBeenCalledWith(false, 'v0.2.0')

    const notifyRes = JSON.parse(await tools.find(t => t.name === 'notify_banner')!.invoke({
      message: 'Deploy done',
      color: 'green',
      durationSeconds: 5
    }))
    expect(notify).toHaveBeenCalledWith('Deploy done', { color: 'green', ttlMs: 5000 })
    expect(notifyRes).toMatchObject({ ok: true, cleared: false, message: 'Deploy done', color: 'green', durationSeconds: 5 })

    const posRes = JSON.parse(await tools.find(t => t.name === 'set_status_bar_position')!.invoke({ position: 'top' }))
    expect(setStatusBarPosition).toHaveBeenCalledWith('top')
    expect(posRes).toEqual({ ok: true, position: 'top' })
    const toggleRes = JSON.parse(await tools.find(t => t.name === 'set_status_bar_position')!.invoke({}))
    expect(toggleRes).toEqual({ ok: true, position: 'bottom' })
    expect(selectToolsForInput(tools, { input: 'move the tabs to the top' }).map(t => t.name)).toContain('set_status_bar_position')

    const unavailableTools = getShellControlTools({} as unknown as ToolContext)
    expect(await unavailableTools.find(t => t.name === 'set_status_bar_position')!.invoke({ position: 'top' })).toContain('not available')
    expect(await unavailableTools.find(t => t.name === 'clear_chat')!.invoke({})).toContain('not available')
    expect(await unavailableTools.find(t => t.name === 'reload_hal')!.invoke({})).toContain('not available')
    expect(await unavailableTools.find(t => t.name === 'exit_hal')!.invoke({})).toContain('not available')
    expect(await unavailableTools.find(t => t.name === 'show_shortcuts')!.invoke({})).toContain('not available')
    expect(await unavailableTools.find(t => t.name === 'show_help')!.invoke({})).toContain('not available')
    expect(await unavailableTools.find(t => t.name === 'update_hal')!.invoke({})).toContain('not available')
    expect(await unavailableTools.find(t => t.name === 'notify_banner')!.invoke({ message: 'hi' })).toContain('not available')

    expect(selectToolsForInput(tools, { input: 'clear the chat history' }).map(t => t.name)).toContain('clear_chat')
    expect(selectToolsForInput(tools, { input: 'reload hal' }).map(t => t.name)).toContain('reload_hal')
    expect(selectToolsForInput(tools, { input: 'what are my keyboard shortcuts' }).map(t => t.name)).toContain('show_shortcuts')
    expect(selectToolsForInput(tools, { input: 'show a banner saying build finished' }).map(t => t.name)).toContain('notify_banner')
    expect(selectToolsForInput(tools, { input: 'list files in this directory' })).toEqual([])

    const allToolNames = getTools({ configPath } as unknown as ToolContext).map(t => t.name)
    expect(allToolNames).toContain('get_config')
    expect(allToolNames).toContain('set_config')
    expect(allToolNames).toContain('clear_chat')
    expect(allToolNames).toContain('reload_hal')
    expect(allToolNames).toContain('exit_hal')
    expect(allToolNames).toContain('show_shortcuts')
    expect(allToolNames).toContain('show_help')
    expect(allToolNames).toContain('update_hal')
    expect(allToolNames).toContain('notify_banner')
  })
})
