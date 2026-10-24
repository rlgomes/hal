import YAML from 'yaml'
import { RoutineDefinition } from './types'

export function formatRoutineDefinition(routine: RoutineDefinition): string {
  const steps = routine.steps || routine.executionSteps || []
  const cadence = (routine.cadence || '').replace(/`/g, '').trim()
  const routineObj = {
    id: routine.id.trim(),
    title: routine.title.trim(),
    cadence,
    objective: routine.objective.trim(),
    steps
  }
  const yamlContent = YAML.stringify(routineObj)

  return `---\n${yamlContent}---\n`
}

export function isTemplatePlaceholder(text?: string): boolean {
  if (!text) return true
  return /<[a-zA-Z0-9_-]+>/.test(text.trim())
}

export function sanitizeYaml(yaml: string): string {
  return yaml
    .split('\n')
    .map(line => {
      const keyMatch = line.match(/^(\s*(?:id|title|cadence|objective)\s*:\s*)(.+)$/i)
      if (keyMatch) {
        const val = keyMatch[2].trim()
        if (!((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))) {
          const stripped = val.replace(/`/g, '')
          return keyMatch[1] + JSON.stringify(stripped)
        }
      }
      const stepMatch = line.match(/^(\s*-\s*)(.+)$/)
      if (stepMatch) {
        const val = stepMatch[2].trim()
        if (!((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))) {
          return stepMatch[1] + JSON.stringify(val)
        }
      }
      return line
    })
    .join('\n')
}

function safeYamlParse(text: string): Record<string, unknown> | null {
  try {
    const res = YAML.parse(text, { logLevel: 'silent' })
    if (res && typeof res === 'object' && !Array.isArray(res)) {
      return res as Record<string, unknown>
    }
  } catch {
    return null
  }
  return null
}

export function parseRoutineFallback(text: string): Record<string, unknown> | null {
  const idMatch = text.match(/(?:^|\n)\s*id:\s*["']?([a-zA-Z0-9_-]+)["']?/i)
  const titleMatch = text.match(/(?:^|\n)\s*title:\s*["']?([^\r\n"']+)["']?/i)
  const cadenceMatch = text.match(/(?:^|\n)\s*cadence:\s*["'`]?([^\r\n"'`]+)["'`]?/i)
  const objectiveMatch = text.match(/(?:^|\n)\s*objective:\s*["']?([^\r\n"']+)["']?/i)
  const stepsMatch = text.match(/(?:^|\n)\s*(?:steps|executionSteps):\s*\n((?:\s*-\s*[^\r\n]+\r?\n?)+)/i)
  const steps: string[] = []

  if (stepsMatch) {
    const stepLines = stepsMatch[1].split(/\r?\n/)
    for (const line of stepLines) {
      const itemMatch = line.match(/^\s*-\s*(.+)$/)
      if (itemMatch) {
        const cleaned = itemMatch[1].trim().replace(/^["']|["']$/g, '')
        if (cleaned) {
          steps.push(cleaned)
        }
      }
    }
  }

  if (titleMatch || idMatch || cadenceMatch || objectiveMatch) {
    return {
      id: idMatch?.[1]?.trim(),
      title: titleMatch?.[1]?.trim(),
      cadence: cadenceMatch?.[1]?.trim(),
      objective: objectiveMatch?.[1]?.trim(),
      steps
    }
  }
  return null
}

export function parseRoutineFrontmatter(content: string): RoutineDefinition | null {
  if (!content) return null
  const trimmed = content.trim()
  let yamlText = trimmed

  const fullFmMatch = trimmed.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  if (fullFmMatch) {
    yamlText = fullFmMatch[1]
  } else {
    const embeddedFmMatch = trimmed.match(/---\r?\n([\s\S]*?)\r?\n---/)
    if (embeddedFmMatch) {
      yamlText = embeddedFmMatch[1]
    } else if (trimmed.startsWith('---')) {
      yamlText = trimmed.replace(/^---\r?\n?/, '').replace(/\r?\n?---\s*$/, '')
    }
  }

  const parsed = safeYamlParse(yamlText) ||
    safeYamlParse(sanitizeYaml(yamlText)) ||
    safeYamlParse(trimmed) ||
    safeYamlParse(sanitizeYaml(trimmed)) ||
    parseRoutineFallback(yamlText) ||
    parseRoutineFallback(trimmed)

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null
  }

  const title = typeof parsed.title === 'string' ? parsed.title.trim() : ''
  if (!title || isTemplatePlaceholder(title)) {
    return null
  }

  const rawId = typeof parsed.id === 'string' || typeof parsed.id === 'number' ? String(parsed.id).trim() : ''
  const id = rawId || title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  if (!id || isTemplatePlaceholder(id)) {
    return null
  }

  const cadence = typeof parsed.cadence === 'string' || typeof parsed.cadence === 'number'
    ? String(parsed.cadence).trim()
    : ''
  if (!cadence || isTemplatePlaceholder(cadence)) {
    return null
  }

  const objective = typeof parsed.objective === 'string' ? parsed.objective.trim() : ''
  if (!objective || isTemplatePlaceholder(objective)) {
    return null
  }

  const rawSteps = parsed.steps || parsed.executionSteps || []
  let steps: string[] = []
  if (Array.isArray(rawSteps)) {
    steps = rawSteps
      .map(s => {
        if (typeof s === 'object' && s !== null) {
          return Object.entries(s)
            .map(([k, v]) => `${k}: ${v}`)
            .join(' ')
        }
        return String(s).trim()
      })
      .filter(s => s && s !== '...' && !isTemplatePlaceholder(s))
  } else if (typeof rawSteps === 'string' && rawSteps.trim()) {
    steps = [rawSteps.trim()]
  }

  return {
    id,
    title,
    cadence,
    objective,
    steps,
    executionSteps: steps,
    rawMarkdown: trimmed
  }
}

export const parseRoutineMarkdown = parseRoutineFrontmatter

export function extractRoutineDefinition(text: string): { id: string; content: string } | null {
  if (!text) return null
  const codeBlockMatches = text.matchAll(/```(?:markdown|md|yaml|yml)?\s*\r?\n([\s\S]*?)\r?\n```/gi)
  for (const match of codeBlockMatches) {
    const parsed = parseRoutineFrontmatter(match[1])
    if (parsed && parsed.id && !isTemplatePlaceholder(parsed.title)) {
      return { id: parsed.id, content: formatRoutineDefinition(parsed) }
    }
  }

  const frontmatterMatch = text.match(/---\r?\n([\s\S]*?)\r?\n---/)
  if (frontmatterMatch) {
    const parsed = parseRoutineFrontmatter(frontmatterMatch[0])
    if (parsed && parsed.id && !isTemplatePlaceholder(parsed.title)) {
      return { id: parsed.id, content: formatRoutineDefinition(parsed) }
    }
  }

  const openFmMatch = text.match(/(?:^|\n)(---\r?\n[\s\S]+)/)
  if (openFmMatch) {
    const parsed = parseRoutineFrontmatter(openFmMatch[1])
    if (parsed && parsed.id && parsed.title && !isTemplatePlaceholder(parsed.title)) {
      return { id: parsed.id, content: formatRoutineDefinition(parsed) }
    }
  }

  if (/^(?:id|title|cadence|objective)\s*:/m.test(text)) {
    const directParsed = parseRoutineFrontmatter(text)
    if (directParsed && directParsed.id && directParsed.title && !isTemplatePlaceholder(directParsed.title)) {
      return { id: directParsed.id, content: formatRoutineDefinition(directParsed) }
    }
  }

  return null
}
