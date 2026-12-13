import {
  describe,
  test,
  expect,
  vi
} from 'vitest'
import { getSkillTools } from '../../src/tools/skills'

const mockExecImpl = vi.hoisted(() => ({
  handler: (cmd: string, options: unknown, callback: unknown) => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
    const cb = (typeof options === 'function' ? options : callback) as Function
    const err = new Error('Simulated exec error') as Error & { stdout?: string }
    err.stdout = 'some stdout error output'
    cb(err, '', 'some stderr error output')
  }
}))

vi.mock('child_process', () => {
  return {
    exec: (cmd: string, options: unknown, callback: unknown) => mockExecImpl.handler(cmd, options, callback)
  }
})

describe('skills tool errors', () => {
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
    const prevHandler = mockExecImpl.handler
    const tools = getSkillTools({ skillManager: {} as unknown as import('../../src/skills').SkillManager })
    const installTool = tools.find(t => t.name === 'install_skill')!

    try {
      mockExecImpl.handler = (cmd: string, options: unknown, callback: unknown) => {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
        const cb = (typeof options === 'function' ? options : callback) as Function
        if (cmd.startsWith('npx skills add')) {
          const err = new Error('Command failed: [SKILLS_GIT_AUTH_FAILED] Failed to clone repository') as Error & { stdout?: string }
          err.stdout = '███████╗ ASCII BANNER ◒ Cloning repository…'
          cb(err, err.stdout, '')
          return
        }
        if (cmd === 'npx skills find "weather"') {
          cb(null, { stdout: 'Install with npx skills add <owner/repo@skill>\n\nopenclaw/openclaw@weather 6.5K installs\n', stderr: '' })
          return
        }
        cb(new Error(`Unexpected command: ${cmd}`), '', '')
      }

      const res = await installTool.invoke({ skill: 'openweather/weather' })
      expect(res).toContain('Could not find skill "openweather/weather"')
      expect(res).toContain('openclaw/openclaw@weather')
      expect(res).not.toContain('ASCII BANNER')
      expect(res).not.toContain('Cloning repository')
    } finally {
      mockExecImpl.handler = prevHandler
    }
  })
})
