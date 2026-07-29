
import fs from 'fs'
import path from 'path'
import YAML from 'yaml'
import { getJarvisDir } from './config'
import { Measure } from './perf'
import * as os from 'os'
import { extractKeywords } from './utils'

export interface Skill {
  name: string;
  instructions: string;
  keywords?: string[];
  description?: string;
}

export class SkillManager {
  private skills: Skill[] = []
  private skillsDir: string

  constructor(skillsDir?: string) {
    this.skillsDir = skillsDir || path.join(os.homedir(), '.agents', 'skills')
    if (!fs.existsSync(this.skillsDir)) {
      fs.mkdirSync(this.skillsDir, { recursive: true })
    }
  }

  @Measure()
  public loadSkills(): void {
    if (!fs.existsSync(this.skillsDir)) return
    
    const entries = fs.readdirSync(this.skillsDir, { withFileTypes: true })
    this.skills = []

    for (const entry of entries) {
      if (!entry.isDirectory()) continue

      const skillFilePath = path.join(this.skillsDir, entry.name, 'SKILL.md')
      if (!fs.existsSync(skillFilePath)) continue

      const content = fs.readFileSync(skillFilePath, 'utf-8')
      const skill = this.parseSkill(entry.name, content)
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
      let description: string | undefined

      const parsed = YAML.parse(yamlContent)
      if (parsed.description) {
        keywords = extractKeywords(parsed.description)
        description = parsed.description
      }

      return { name, instructions, keywords, description }
    }

    return { name, instructions: content.trim(), description: 'No description provided.' }
  }

  public getRelevantSkills(query: string): Skill[] {
    const relevantSkills: Skill[] = []
    const queryWords = extractKeywords(query)

    for (const skill of this.skills) {
      if (!skill.keywords || skill.keywords.length === 0) {
        relevantSkills.push(skill)
      } else {
        const isTriggered = skill.keywords.some(keyword =>
          queryWords.includes(keyword)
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
