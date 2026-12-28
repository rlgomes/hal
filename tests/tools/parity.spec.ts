import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach
} from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { getConfigTools } from '../../src/tools/config'
import { getRecipeTools } from '../../src/tools/recipes'
import { getSecurityTools } from '../../src/tools/security'
import type { ToolContext } from '../../src/tools/index'
import { RecipeManager } from '../../src/recipes'
import { ignoreCveId } from '../../src/cve'

describe('CLI/prompt parity tools', () => {
  let tmpDir: string
  let configPath: string
  let prevHalConfig: string | undefined

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-parity-tools-'))
    configPath = path.join(tmpDir, 'config.yaml')
    fs.writeFileSync(
      configPath,
      'shortcut: ctrl+space\nremotes:\n  staging:\n    host: deploy@staging.local\n',
      'utf-8'
    )
    prevHalConfig = process.env.HAL_CONFIG
    process.env.HAL_CONFIG = tmpDir
  })

  afterEach(() => {
    if (prevHalConfig === undefined) {
      delete process.env.HAL_CONFIG
    } else {
      process.env.HAL_CONFIG = prevHalConfig
    }
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('syncs config and lists remotes via config tools', async () => {
    const tools = getConfigTools({ configPath } as unknown as ToolContext)
    const syncTool = tools.find((t) => t.name === 'sync_config')!
    const remotesTool = tools.find((t) => t.name === 'list_remotes')!

    const syncRes = JSON.parse(await syncTool.invoke({})) as { updated: boolean; targetPath: string }
    expect(syncRes.updated).toBe(true)
    expect(syncRes.targetPath).toBe(configPath)

    const remotesRes = JSON.parse(await remotesTool.invoke({})) as {
      count: number
      remotes: Array<{ name: string; host: string; halBin: string }>
    }
    expect(remotesRes.count).toBe(1)
    expect(remotesRes.remotes[0]).toMatchObject({ name: 'staging', host: 'deploy@staging.local', halBin: 'hal' })
  })

  it('toggles recipe auto-run and reads recipe logs', async () => {
    const manager = new RecipeManager(path.join(tmpDir, 'recipes.json'))
    manager.save({ name: 'build', command: 'npm run build', description: 'Build project' })

    const tools = getRecipeTools({
      recipeManager: manager,
      configPath,
      interaction: {
        ask: async () => 'y',
        confirm: async () => true,
        write: () => {},
        writeLine: () => {}
      }
    })
    const autoRunTool = tools.find((t) => t.name === 'set_recipe_auto_run')!
    const logsTool = tools.find((t) => t.name === 'get_recipe_logs')!

    const res = JSON.parse(await autoRunTool.invoke({ name: 'build', autoRun: true })) as {
      updated: boolean
      autoRun: boolean
    }
    expect(res).toEqual({ updated: true, name: 'build', autoRun: true })

    const logsRes = JSON.parse(await logsTool.invoke({ lines: 10 })) as { exists: boolean; lines: string[] }
    expect(logsRes.exists).toBe(false)
    expect(logsRes.lines).toEqual([])

    fs.mkdirSync(path.join(tmpDir, 'logs'), { recursive: true })
    fs.writeFileSync(path.join(tmpDir, 'logs', 'recipes.log'), 'line1\nline2\n', 'utf-8')
    const logsExisting = JSON.parse(await logsTool.invoke({ lines: 5 })) as { exists: boolean; count: number; lines: string[] }
    expect(logsExisting.exists).toBe(true)
    expect(logsExisting.lines).toContain('line1')

    const autoModeTools = getRecipeTools({ recipeManager: manager, configPath, autonomous: true })
    await expect(autoModeTools.find((t) => t.name === 'set_recipe_auto_run')!.invoke({ name: 'build', autoRun: true }))
      .rejects.toThrow(/autonomous mode/)

    const deniedTools = getRecipeTools({
      recipeManager: manager,
      configPath,
      interaction: {
        ask: async () => 'n',
        confirm: async () => false,
        write: () => {},
        writeLine: () => {}
      }
    })
    const deniedRes = JSON.parse(await deniedTools.find((t) => t.name === 'set_recipe_auto_run')!.invoke({ name: 'build', autoRun: true })) as { cancelled?: boolean }
    expect(deniedRes.cancelled).toBe(true)
  })

  it('unignores CVEs and verifies security signing state', async () => {
    ignoreCveId('CVE-2026-9999', 'test ignore')
    const tools = getSecurityTools({
      configPath,
      interaction: {
        ask: async () => 'y',
        confirm: async () => true,
        write: () => {},
        writeLine: () => {}
      }
    })
    const unignoreTool = tools.find((t) => t.name === 'unignore_cve')!
    const signTool = tools.find((t) => t.name === 'security_sign')!

    const unignoreRes = JSON.parse(await unignoreTool.invoke({ id: 'CVE-2026-9999' })) as {
      id: string
      removed: boolean
    }
    expect(unignoreRes).toEqual({ id: 'CVE-2026-9999', removed: true })

    const signRes = JSON.parse(await signTool.invoke({ action: 'verify' })) as {
      enabled: boolean
      allValid: boolean
    }
    expect(signRes.enabled).toBe(false)
    expect(signRes.allValid).toBe(true)

    const signActionRes = JSON.parse(await signTool.invoke({ action: 'sign' })) as { signed: boolean }
    expect(signActionRes.signed).toBe(false)

    const autoConfigTools = getConfigTools({ configPath, autonomous: true } as unknown as ToolContext)
    await expect(autoConfigTools.find((t) => t.name === 'sync_config')!.invoke({}))
      .rejects.toThrow(/autonomous mode/)

    const deniedSecTools = getSecurityTools({
      configPath,
      interaction: {
        ask: async () => 'n',
        confirm: async () => false,
        write: () => {},
        writeLine: () => {}
      }
    })
    const deniedUnignore = JSON.parse(await deniedSecTools.find((t) => t.name === 'unignore_cve')!.invoke({ id: 'CVE-2026-9999' })) as { cancelled?: boolean }
    expect(deniedUnignore.cancelled).toBe(true)
    const deniedSign = JSON.parse(await deniedSecTools.find((t) => t.name === 'security_sign')!.invoke({ action: 'sign' })) as { cancelled?: boolean }
    expect(deniedSign.cancelled).toBe(true)
  })
})
