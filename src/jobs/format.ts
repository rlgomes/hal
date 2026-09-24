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

export function parseRoutineFrontmatter(content: string): RoutineDefinition | null {
  const trimmed = content.trim()
  const match = trimmed.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  let parsed: Record<string, unknown>

  if (!match) return null

  try {
    parsed = YAML.parse(match[1])
  } catch {
    return null
  }

  if (!parsed || typeof parsed !== 'object') {
    return null
  }

  const title = typeof parsed.title === 'string' ? parsed.title.trim() : ''
  if (!title || isTemplatePlaceholder(title)) {
    return null
  }

  const rawId = typeof parsed.id === 'string' ? parsed.id.trim() : ''
  const id = rawId || title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  if (!id || isTemplatePlaceholder(id)) {
    return null
  }

  const cadence = typeof parsed.cadence === 'string' ? parsed.cadence.trim() : ''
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
    steps = rawSteps.map(s => String(s).trim()).filter(s => s && s !== '...' && !isTemplatePlaceholder(s))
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

  const directParsed = parseRoutineFrontmatter(text)
  if (directParsed && directParsed.id && directParsed.title && !isTemplatePlaceholder(directParsed.title)) {
    return { id: directParsed.id, content: formatRoutineDefinition(directParsed) }
  }

  return null
}
