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
