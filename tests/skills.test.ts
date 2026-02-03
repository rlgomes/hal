
import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { SkillManager } from '../src/skills.js'

const TEST_DIR = path.join(os.tmpdir(), 'jarvis_test_skills')

describe('SkillManager', () => {
  beforeEach(() => {
    if (fs.existsSync(TEST_DIR)) {
      fs.rmSync(TEST_DIR, { recursive: true, force: true })
    }
    fs.mkdirSync(TEST_DIR)
  })

  afterEach(() => {
    if (fs.existsSync(TEST_DIR)) {
      fs.rmSync(TEST_DIR, { recursive: true, force: true })
    }
  })

  test('should create directory and example skill if not exists', () => {
    // Ensure cleanup first
    if (fs.existsSync(TEST_DIR)) {
      fs.rmSync(TEST_DIR, { recursive: true, force: true })
    }

    const manager = new SkillManager(TEST_DIR)
    manager.loadSkills()

    expect(fs.existsSync(TEST_DIR)).toBe(true)
    const examplePath = path.join(TEST_DIR, 'git-wip.md')
    expect(fs.existsSync(examplePath)).toBe(true)

    const skills = manager.getSkills()
    expect(skills).toHaveLength(1)
    expect(skills[0].name).toBe('git-wip')
  })

  test('should load skills from directory', () => {
    const skillPath = path.join(TEST_DIR, 'test-skill.md')
    fs.writeFileSync(skillPath, 'Some instructions')

    const manager = new SkillManager(TEST_DIR)
    manager.loadSkills()

    const skills = manager.getSkills()
    expect(skills).toHaveLength(1)
    expect(skills[0].name).toBe('test-skill')
    expect(skills[0].instructions).toBe('Some instructions')
  })

  test('should parse frontmatter', () => {
    const skillPath = path.join(TEST_DIR, 'git.md')
    const content = `---
triggers: ["git", "commit"]
---
Use git commit -m`
    fs.writeFileSync(skillPath, content)

    const manager = new SkillManager(TEST_DIR)
    manager.loadSkills()

    const skills = manager.getSkills()
    expect(skills).toHaveLength(1)
    expect(skills[0].triggers).toEqual(['git', 'commit'])
    expect(skills[0].instructions).toBe('Use git commit -m')
  })

  test('getRelevantSkills should return skills without triggers', () => {
    const skillPath = path.join(TEST_DIR, 'always-on.md')
    fs.writeFileSync(skillPath, 'Always on')

    const manager = new SkillManager(TEST_DIR)
    manager.loadSkills()

    const relevant = manager.getRelevantSkills('any query')
    expect(relevant).toHaveLength(1)
    expect(relevant[0].name).toBe('always-on')
  })

  test('getRelevantSkills should return triggered skills', () => {
    const skillPath = path.join(TEST_DIR, 'git.md')
    const content = `---
triggers: ["git"]
---
Git stuff`
    fs.writeFileSync(skillPath, content)

    const manager = new SkillManager(TEST_DIR)
    manager.loadSkills()

    const relevant = manager.getRelevantSkills('how do I use git?')
    expect(relevant).toHaveLength(1)

    const notRelevant = manager.getRelevantSkills('how do I list files?')
    expect(notRelevant).toHaveLength(0)
  })
})
