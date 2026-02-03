
import fs from 'fs'
import path from 'path'
import os from 'os'
import YAML from 'yaml'

export interface Skill {
  name: string;
  instructions: string;
  triggers?: string[];
}

export class SkillManager {
  private skills: Skill[] = []
  private skillsDir: string

  constructor(skillsDir?: string) {
    this.skillsDir = skillsDir || path.join(os.homedir(), '.jarvis', 'skills')
  }

  public loadSkills(): void {
    if (!fs.existsSync(this.skillsDir)) {
      try {
        fs.mkdirSync(this.skillsDir, { recursive: true })
        this.createDefaultSkills()
      } catch (error) {
        console.warn(`Failed to create skills directory at ${this.skillsDir}:`, error)
        return
      }
    }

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
      let triggers: string[] | undefined

      try {
        const parsed = YAML.parse(yamlContent)
        if (parsed.triggers && Array.isArray(parsed.triggers)) {
          triggers = parsed.triggers
        }
      } catch (e) {
        console.warn(`Failed to parse frontmatter for skill ${name}:`, e)
      }

      return { name, instructions, triggers }
    }

    return { name, instructions: content.trim() }
  }

  private createDefaultSkills(): void {
    const defaultSkillsDir = path.join(path.dirname(new URL(import.meta.url).pathname), 'default-skills')

    if (!fs.existsSync(defaultSkillsDir)) {
      console.warn(`Default skills directory not found at ${defaultSkillsDir}. Skipping default skills creation.`)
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
      if (!skill.triggers || skill.triggers.length === 0) {
        relevantSkills.push(skill)
      } else {
        const isTriggered = skill.triggers.some(trigger =>
          lowerQuery.includes(trigger.toLowerCase())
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
