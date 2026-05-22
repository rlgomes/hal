import { describe, test, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { mkdtemp } from 'node:fs/promises'

import { SkillManager } from '../src/skills'

describe('SkillManager', () => {
  test('should load skills from directory', async () => {
    const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'jarvis'))
    const skillDir = path.join(tmpdir, 'test-skill')
    fs.mkdirSync(skillDir, { recursive: true })
    const skillPath = path.join(skillDir, 'SKILL.md')
    fs.writeFileSync(skillPath, 'Some instructions')

    const manager = new SkillManager(tmpdir)
    manager.loadSkills()

    const skills = manager.getSkills()
    expect(skills).toHaveLength(1)
    expect(skills[0].name).toBe('test-skill')
    expect(skills[0].instructions).toBe('Some instructions')
  })

  test('should parse frontmatter', async () => {
    const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'jarvis'))
    const skillDir = path.join(tmpdir, 'git')
    fs.mkdirSync(skillDir, { recursive: true })
    const skillPath = path.join(skillDir, 'SKILL.md')
    const content = `---
name: git-commit
description: commit pending changes in git
---
Use git commit -m`
    fs.writeFileSync(skillPath, content)

    const manager = new SkillManager(tmpdir)
    manager.loadSkills()

    const skills = manager.getSkills()
    expect(skills).toHaveLength(1)
    expect(skills[0].keywords).toEqual(['commit', 'pending', 'changes', 'in', 'git'])
    expect(skills[0].instructions).toBe('Use git commit -m')
  })

  test('getRelevantSkills should return skills without triggers', async () => {
    const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'jarvis'))
    const skillDir = path.join(tmpdir, 'always-on')
    fs.mkdirSync(skillDir, { recursive: true })
    const skillPath = path.join(skillDir, 'SKILL.md')
    fs.writeFileSync(skillPath, 'Always on')

    const manager = new SkillManager(tmpdir)
    manager.loadSkills()

    const relevant = manager.getRelevantSkills('any query')
    expect(relevant).toHaveLength(1)
    expect(relevant[0].name).toBe('always-on')
  })

  test('getRelevantSkills should return triggered skills', async () => {
    const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'jarvis'))
    const skillDir = path.join(tmpdir, 'git')
    fs.mkdirSync(skillDir, { recursive: true })
    const skillPath = path.join(skillDir, 'SKILL.md')
    const content = `---
name: git-stuff
description: git stuff
---
Git stuff`
    fs.writeFileSync(skillPath, content)

    const manager = new SkillManager(tmpdir)
    manager.loadSkills()

    const relevant = manager.getRelevantSkills('how do I use git?')
    expect(relevant).toHaveLength(1)

    const notRelevant = manager.getRelevantSkills('how do I list files?')
    expect(notRelevant).toHaveLength(0)
  })
})

describe('Skills CLI Integration', () => {
  test('search_skills tool end-to-end', async () => {
    const { jarvis } = await import('./util')
    // We pass the prompt to jarvis and let the LLM use the tool
    const { output, exitCode } = await jarvis({
      args: ['find me a skill to handle some git operations']
    })

    expect(exitCode).toBe(0)
    // The LLM or the tool output itself should contain evidence that it searched
    expect(output).toMatch(/skills\.sh/i)
    // Expect it to find some git-related skill (the exact name may vary but 'git' will be there)
    expect(output.toLowerCase()).toContain('git')
  }, 60000)
})
