import {
  describe,
  test,
  expect,
  vi
} from 'vitest'
import { getSkillTools } from '../../src/tools/skills'

const mockExecFileImpl = vi.hoisted(() => ({
  handler: (_file: string, _args: string[], options: unknown, callback: unknown) => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
    const cb = (typeof options === 'function' ? options : callback) as Function
    const err = new Error('Simulated exec error') as Error & { stdout?: string }
    err.stdout = 'some stdout error output'
    cb(err, '', 'some stderr error output')
  }
}))

vi.mock('child_process', () => {
  return {
    execFile: (file: string, args: string[], options: unknown, callback: unknown) =>
      mockExecFileImpl.handler(file, args, options, callback)
  }
})

describe('skills tool errors', () => {
  test('rejects shell injection and flag injection in skill identifiers and queries', async () => {
    const tools = getSkillTools({ skillManager: {} as unknown as import('../../src/skills').SkillManager })
    const searchTool = tools.find(t => t.name === 'search_skills')!
    const installTool = tools.find(t => t.name === 'install_skill')!
    const updateTool = tools.find(t => t.name === 'update_skills')!
    const removeTool = tools.find(t => t.name === 'remove_skill')!

    await expect(searchTool.invoke({ query: '--flag' })).rejects.toThrow(/Invalid skill search query/)
    await expect(installTool.invoke({ skill: 'owner/repo; rm -rf /' })).rejects.toThrow(/Invalid skill identifier/)
    await expect(installTool.invoke({ skill: '$(whoami)' })).rejects.toThrow(/Invalid skill identifier/)
    await expect(installTool.invoke({ skill: '-g' })).rejects.toThrow(/Invalid skill identifier/)
    await expect(updateTool.invoke({ skill: 'owner/../evil' })).rejects.toThrow(/Invalid skill identifier/)
    await expect(removeTool.invoke({ skill: 'foo`id`' })).rejects.toThrow(/Invalid skill identifier/)

    const autoTools = getSkillTools({
      skillManager: {} as unknown as import('../../src/skills').SkillManager,
      autonomous: true
    })
    await expect(autoTools.find(t => t.name === 'install_skill')!.invoke({ skill: 'owner/repo' })).rejects.toThrow(/autonomous mode/)
    await expect(autoTools.find(t => t.name === 'update_skills')!.invoke({})).rejects.toThrow(/autonomous mode/)

    const deniedTools = getSkillTools({
      skillManager: {} as unknown as import('../../src/skills').SkillManager,
      interaction: {
        ask: async () => null,
        confirm: async () => false,
        write: () => {},
        writeLine: () => {}
      }
    })
    expect(await deniedTools.find(t => t.name === 'install_skill')!.invoke({ skill: 'owner/repo' })).toContain('Cancelled')
    expect(await deniedTools.find(t => t.name === 'update_skills')!.invoke({})).toContain('Cancelled')

    const approvedTools = getSkillTools({
      skillManager: {} as unknown as import('../../src/skills').SkillManager,
      interaction: {
        ask: async () => 'y',
        confirm: async () => true,
        write: () => {},
        writeLine: () => {}
      }
    })
    expect(await approvedTools.find(t => t.name === 'install_skill')!.invoke({ skill: 'owner/repo' })).toContain('Error installing skill')
    expect(await approvedTools.find(t => t.name === 'update_skills')!.invoke({})).toContain('Error updating skills')
  })

  test('returns formatted error messages on exec failures', async () => {
    const tools = getSkillTools({ skillManager: {} as unknown as import('../../src/skills').SkillManager })

    const installTool = tools.find(t => t.name === 'install_skill')!
    const installRes = await installTool.invoke({ skill: 'fake' })
    expect(installRes).toContain('Error installing skill: Simulated exec error')

    const updateTool = tools.find(t => t.name === 'update_skills')!
    const updateRes = await updateTool.invoke({ skill: 'fake' })
    expect(updateRes).toContain('Error updating skills: Simulated exec error')

    const updateAllRes = await updateTool.invoke({})
    expect(updateAllRes).toContain('Error updating skills: Simulated exec error')

    const removeTool = tools.find(t => t.name === 'remove_skill')!
    const removeRes = await removeTool.invoke({ skill: 'fake' })
    expect(removeRes).toContain('Error removing skill: Simulated exec error')

    const listTool = tools.find(t => t.name === 'list_skills')!
    const listRes = await listTool.invoke({})
    expect(listRes).toContain('Error listing skills: Simulated exec error')
  })

  test('falls back to registry search when install_skill fails to clone a nonexistent repo', async () => {
    const prevHandler = mockExecFileImpl.handler
    const tools = getSkillTools({ skillManager: {} as unknown as import('../../src/skills').SkillManager })
    const installTool = tools.find(t => t.name === 'install_skill')!

    try {
      mockExecFileImpl.handler = (file: string, args: string[], options: unknown, callback: unknown) => {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
        const cb = (typeof options === 'function' ? options : callback) as Function
        if (file === 'npx' && args[0] === 'skills' && args[1] === 'add') {
          const err = new Error('Command failed: [SKILLS_GIT_AUTH_FAILED] Failed to clone repository') as Error & { stdout?: string }
          err.stdout = '███████╗ ASCII BANNER ◒ Cloning repository…'
          cb(err, err.stdout, '')
          return
        }
        if (file === 'npx' && args[0] === 'skills' && args[1] === 'find' && args[2] === 'weather') {
          cb(null, { stdout: 'Install with npx skills add <owner/repo@skill>\n\nopenclaw/openclaw@weather 6.5K installs\n', stderr: '' })
          return
        }
        cb(new Error(`Unexpected command: ${file} ${args.join(' ')}`), '', '')
      }

      const res = await installTool.invoke({ skill: 'openweather/weather' })
      expect(res).toContain('Could not find skill "openweather/weather"')
      expect(res).toContain('openclaw/openclaw@weather')
      expect(res).not.toContain('ASCII BANNER')
      expect(res).not.toContain('Cloning repository')
    } finally {
      mockExecFileImpl.handler = prevHandler
    }
  })
})
