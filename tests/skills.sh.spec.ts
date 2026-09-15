import { describe, test, expect } from 'vitest'
import { TEST_TIMEOUT } from './util'
import { getSkillTools } from '../src/tools/skills'

describe('skill.sh integration', () => {
  test('can find, install, list, update and read a skill directly using tools', async () => {
    // Pass a dummy SkillManager context since getSkillTools requires it
    const tools = getSkillTools({
      skillManager: {
        getSkills: () => [{ name: 'find-skills', instructions: 'dummy instructions' }]
      } as unknown as import('../src/skills').SkillManager
    })
    const searchTool = tools.find(t => t.name === 'search_skills')!
    const installTool = tools.find(t => t.name === 'install_skill')!
    const updateTool = tools.find(t => t.name === 'update_skills')!
    const removeTool = tools.find(t => t.name === 'remove_skill')!
    const listTool = tools.find(t => t.name === 'list_skills')!
    const readTool = tools.find(t => t.name === 'read_skill_instructions')!

    // 1. Find a skill
    const searchRes = await searchTool.invoke({ query: 'find-skills' })
    expect(searchRes.toLowerCase()).toMatch(/.*vercel-labs\/skills/i)

    // 2. Install a skill
    const installRes = await installTool.invoke({ skill: 'vercel-labs/skills@find-skills' })
    expect(installRes.toLowerCase()).toContain('installed')

    // 3. List skills
    const listRes = await listTool.invoke({})
    expect(listRes.toLowerCase()).toContain('find-skills')

    // 4. Update the skill
    const updateRes = await updateTool.invoke({ skill: 'vercel-labs/skills@find-skills' })
    expect(updateRes.toLowerCase()).toContain('update')

    // 5. Read skill instructions
    const readRes = await readTool.invoke({ skill_name: 'find-skills' })
    expect(readRes).toContain('dummy instructions')

    const readResNotFound = await readTool.invoke({ skill_name: 'non-existent' })
    expect(readResNotFound).toContain('not found')

    // 6. Remove the skill (cleanup)
    const removeRes = await removeTool.invoke({ skill: 'vercel-labs/skills@find-skills' })
    expect(removeRes.toLowerCase()).toContain('removed')
  }, TEST_TIMEOUT)
})
