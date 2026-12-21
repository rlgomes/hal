
import fs from 'fs'
import path from 'path'
import YAML from 'yaml'
import { Measure } from './perf'
import * as os from 'os'
import { detectInvisibleAndBidi } from './security'

export interface Skill {
  name: string
  instructions: string
  keywords?: string[]
  description?: string
  securityWarnings?: string[]
}

// eslint-disable-next-line no-misleading-character-class
const INVISIBLE_OR_BIDI_REGEX = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD\u034F\u061C\u180E]/g

function sanitizeSkillText(text: string): { sanitized: string; warnings: string[] } {
  const issues = detectInvisibleAndBidi(text)
  const sanitized = text.replace(INVISIBLE_OR_BIDI_REGEX, '')
  return {
    sanitized,
    warnings: issues.map(i => i.message)
  }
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

    const realSkillsDir = fs.realpathSync(this.skillsDir)
    const entries = fs.readdirSync(this.skillsDir, { withFileTypes: true })
    this.skills = []

    for (const entry of entries) {
      if (!entry.isDirectory()) continue

      const skillFilePath = path.join(this.skillsDir, entry.name, 'SKILL.md')
      if (!fs.existsSync(skillFilePath)) continue

      let realSkillFile: string
      try {
        realSkillFile = fs.realpathSync(skillFilePath)
      } catch {
        continue
      }
      if (!realSkillFile.startsWith(realSkillsDir + path.sep)) {
        continue
      }

      const content = fs.readFileSync(realSkillFile, 'utf-8')
      const skill = this.parseSkill(entry.name, content)
      this.skills.push(skill)
    }
  }

  private parseSkill(filename: string, content: string): Skill {
    const cleanName = sanitizeSkillText(path.basename(filename, '.md'))
    const name = cleanName.sanitized
    // Simple frontmatter parser
    const fmRegex = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/
    const match = content.match(fmRegex)

    if (match) {
      const yamlContent = match[1]
      const cleanInstructions = sanitizeSkillText(match[2].trim())
      let keywords: string[] | undefined
      let description: string | undefined
      const warnings = [...cleanName.warnings, ...cleanInstructions.warnings]

      try {
        const parsed = YAML.parse(yamlContent) as { description?: unknown } | null
        if (parsed && typeof parsed.description === 'string') {
          const cleanDesc = sanitizeSkillText(parsed.description)
          description = cleanDesc.sanitized
          keywords = description.split(' ')
          warnings.push(...cleanDesc.warnings)
        }
      } catch {
        warnings.push('Failed to parse skill YAML frontmatter.')
      }

      return {
        name,
        instructions: cleanInstructions.sanitized,
        keywords,
        description,
        ...(warnings.length > 0 ? { securityWarnings: Array.from(new Set(warnings)) } : {})
      }
    }

    const cleanBody = sanitizeSkillText(content.trim())
    const warnings = [...cleanName.warnings, ...cleanBody.warnings]
    return {
      name,
      instructions: cleanBody.sanitized,
      description: 'No description provided.',
      ...(warnings.length > 0 ? { securityWarnings: Array.from(new Set(warnings)) } : {})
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
