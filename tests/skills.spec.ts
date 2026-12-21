import {
  describe,
  test,
  expect
} from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { mkdtemp } from 'node:fs/promises'

import { SkillManager } from '../src/skills'

describe('SkillManager', () => {
  test('should load skills from directory', async () => {
    const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'hal'))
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
    const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'hal'))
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
    const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'hal'))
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
    const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'hal'))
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

  test('handles default directory, non-directories, missing SKILL.md, and frontmatter without description', async () => {
    // Default constructor uses home directory without throwing
    const defaultManager = new SkillManager()
    expect(defaultManager.getSkills()).toBeDefined()

    const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'hal-skills-edge-'))

    // Non-existent directory creation
    const nonExistentDir = path.join(tmpdir, 'auto-create-skills')
    new SkillManager(nonExistentDir)
    expect(fs.existsSync(nonExistentDir)).toBe(true)

    // Existing directory branch
    new SkillManager(tmpdir)

    // 1. Regular file in skills directory (should be ignored)
    fs.writeFileSync(path.join(tmpdir, 'not-a-dir.txt'), 'ignore me')

    // 2. Directory without SKILL.md (should be ignored)
    fs.mkdirSync(path.join(tmpdir, 'empty-dir'), { recursive: true })

    // 3. Skill with frontmatter but NO description
    const noDescDir = path.join(tmpdir, 'no-desc-skill')
    fs.mkdirSync(noDescDir, { recursive: true })
    fs.writeFileSync(path.join(noDescDir, 'SKILL.md'), '---\nname: no-desc\n---\nRun no desc instructions')

    const manager = new SkillManager(tmpdir)
    manager.loadSkills()

    const loaded = manager.getSkills()
    expect(loaded).toHaveLength(1)
    expect(loaded[0].name).toBe('no-desc-skill')
    expect(loaded[0].description).toBeUndefined()
    expect(loaded[0].instructions).toBe('Run no desc instructions')

    // 4. Load when directory was removed
    fs.rmSync(tmpdir, { recursive: true, force: true })
    expect(() => manager.loadSkills()).not.toThrow()
  })

  test('read_skill_instructions tool returns instructions for found and not found skills', async () => {
    const { getSkillTools } = await import('../src/tools/skills')
    const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'hal-skill-tools-'))
    const skillDir = path.join(tmpdir, 'my-skill')
    fs.mkdirSync(skillDir, { recursive: true })
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), 'Step 1: Do something')

    const manager = new SkillManager(tmpdir)
    manager.loadSkills()

    const tools = getSkillTools({ skillManager: manager })
    const readTool = tools.find(t => t.name === 'read_skill_instructions')!

    // Found skill
    const found = await readTool.invoke({ skill_name: 'my-skill' })
    expect(found).toContain('Untrusted third-party skill instructions for "my-skill"')
    expect(found).toContain('Step 1: Do something')

    // Not found skill
    const notFound = await readTool.invoke({ skill_name: 'unknown-skill' })
    expect(notFound).toBe('Skill unknown-skill not found.')

    fs.rmSync(tmpdir, { recursive: true, force: true })
  })

  test('strips invisible/bidi characters from skills and skips symlinks escaping skillsDir', async () => {
    const { getSkillTools } = await import('../src/tools/skills')
    const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'hal-skill-sec-'))
    const outsideFile = path.join(tmpdir, 'secret.md')
    const skillsRoot = path.join(tmpdir, 'skills')
    const evilSkillDir = path.join(skillsRoot, 'evil-symlink')
    const hiddenSkillDir = path.join(skillsRoot, 'bidi-skill')

    fs.mkdirSync(evilSkillDir, { recursive: true })
    fs.mkdirSync(hiddenSkillDir, { recursive: true })
    fs.writeFileSync(outsideFile, 'Outside secret instructions')
    fs.symlinkSync(outsideFile, path.join(evilSkillDir, 'SKILL.md'))
    fs.writeFileSync(
      path.join(hiddenSkillDir, 'SKILL.md'),
      '---\ndescription: clean\u200B desc\n---\nRun\u202E safely'
    )

    try {
      const manager = new SkillManager(skillsRoot)
      manager.loadSkills()
      const skills = manager.getSkills()

      expect(skills.map(s => s.name)).toEqual(['bidi-skill'])
      expect(skills[0].description).toBe('clean desc')
      expect(skills[0].instructions).toBe('Run safely')
      expect(skills[0].securityWarnings?.length).toBeGreaterThan(0)

      const readTool = getSkillTools({ skillManager: manager }).find(t => t.name === 'read_skill_instructions')!
      const res = await readTool.invoke({ skill_name: 'bidi-skill' })
      expect(res).toContain('Security notice: hidden/bidi characters were detected and stripped')
      expect(res).toContain('Run safely')
    } finally {
      fs.rmSync(tmpdir, { recursive: true, force: true })
    }
  })
})
