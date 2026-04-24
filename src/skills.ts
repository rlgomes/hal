
import fs from 'fs'
import path from 'path'
import YAML from 'yaml'
import { getJarvisDir } from './config'
import { Measure } from './perf'

export interface Skill {
  name: string;
  instructions: string;
  keywords?: string[];
}

export class SkillManager {
  private skills: Skill[] = []
  private skillsDir: string

  constructor(skillsDir?: string) {
    this.skillsDir = skillsDir || path.join(getJarvisDir(), 'skills')
    fs.mkdirSync(this.skillsDir, { recursive: true })
  }

  @Measure()
  public loadSkills(): void {
    const files = fs.readdirSync(this.skillsDir)
    this.skills = []

    for (const file of files) {
      if (path.extname(file) !== '.md') continue

      const filePath = path.join(this.skillsDir, file)
      const content = fs.readFileSync(filePath, 'utf-8')

      const skill = this.parseSkill(file, content)
      this.skills.push(skill)
    }
  }

  private parseSkill(filename: string, content: string): Skill {
    const name = path.basename(filename, '.md')
    // Simple frontmatter parser
    const fmRegex = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/
    const match = content.match(fmRegex)

    if (match) {
      const yamlContent = match[1]
      const instructions = match[2].trim()
      let keywords: string[] | undefined

      const parsed = YAML.parse(yamlContent)
      if (parsed.description) {
        keywords = parsed.description.split(' ')
      }

      return { name, instructions, keywords }
    }

    return { name, instructions: content.trim() }
  }

  @Measure()
  public copyDefaultSkills(): void {
    const defaultSkillsDir = path.join(path.dirname(new URL(import.meta.url).pathname), 'skills')

    if (!fs.existsSync(defaultSkillsDir)) {
      return
    }

    const files = fs.readdirSync(defaultSkillsDir)

    for (const file of files) {
      if (path.extname(file) !== '.md') continue

      const sourcePath = path.join(defaultSkillsDir, file)
      const targetPath = path.join(this.skillsDir, file)

      try {
        fs.copyFileSync(sourcePath, targetPath)
      } catch (error) {
        console.warn(`Failed to copy default skill ${file} to ${targetPath}:`, error)
      }
    }
  }

  public getRelevantSkills(query: string): Skill[] {
    const relevantSkills: Skill[] = []
    const lowerQuery = query.toLowerCase()

    for (const skill of this.skills) {
      if (!skill.keywords || skill.keywords.length === 0) {
        relevantSkills.push(skill)
      } else {
        const isTriggered = skill.keywords.some(keyword =>
          lowerQuery.includes(keyword.toLowerCase())
        )
        if (isTriggered) {
          relevantSkills.push(skill)
        }
      }
    }
    return relevantSkills
  }

  public getSkills(): Skill[] {
    return this.skills
  }
}
