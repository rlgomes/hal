import {
  describe,
  test,
  expect,
  vi
} from 'vitest'
import { getSkillTools } from '../src/tools/skills'

vi.mock('child_process', () => {
  return {
    exec: (cmd: string, options: unknown, callback: unknown) => {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
      const cb = (typeof options === 'function' ? options : callback) as Function
      const err = new Error('Simulated exec error') as Error & { stdout?: string }
      err.stdout = 'some stdout error output'
      cb(err, '', 'some stderr error output')
    }
  }
})

describe('skills tool errors', () => {
  test('returns formatted error messages on exec failures', async () => {
    const tools = getSkillTools({ skillManager: {} as unknown as import('../src/skills').SkillManager })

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
})
