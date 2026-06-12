import { describe, test, expect } from 'vitest'

import { getSkillTools } from '../src/tools/skills'

describe('skill.sh integration', () => {
  test('can find, install, and update a skill directly using tools', async () => {
    const tools = getSkillTools()
    const searchTool = tools.find(t => t.name === 'search_skills')!
    const installTool = tools.find(t => t.name === 'install_skill')!
    const updateTool = tools.find(t => t.name === 'update_skills')!
    const removeTool = tools.find(t => t.name === 'remove_skill')!

    // 1. Find a skill
    const searchRes = await searchTool.invoke({ query: 'web-design-guidelines' })
    expect(searchRes.toLowerCase()).toMatch(/.*vercel-labs\/agent-skills/i)

    // 2. Install a skill
    const installRes = await installTool.invoke({ skill: 'vercel-labs/agent-skills@web-design-guidelines' })
    expect(installRes.toLowerCase()).toContain('installed')

    // 3. Update the skill
    const updateRes = await updateTool.invoke({ skill: 'vercel-labs/agent-skills@web-design-guidelines' })
    expect(updateRes.toLowerCase()).toContain('update')

    // 4. Remove the skill (cleanup)
    const removeRes = await removeTool.invoke({ skill: 'vercel-labs/agent-skills@web-design-guidelines' })
    expect(removeRes.toLowerCase()).toContain('removed')
  }, 120000)
})
