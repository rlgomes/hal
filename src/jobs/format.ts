import { RoutineDefinition } from './types'

export function formatRoutineDefinition(routine: RoutineDefinition): string {
  const stepsList = (routine.steps || routine.executionSteps || [])
    .map((step, idx) => `  ${idx + 1}. ${step}`)
    .join('\n')

  let cadenceStr = (routine.cadence || '').trim()
  if (cadenceStr && !cadenceStr.includes('`')) {
    const parts = cadenceStr.split(/\s+/)
    if (parts.length >= 5 && parts.slice(0, 5).every(p => /^[\d*,\-/]+$/.test(p))) {
      const cronPart = parts.slice(0, 5).join(' ')
      const descPart = parts.slice(5).join(' ')
      cadenceStr = descPart ? `\`${cronPart}\` (${descPart.replace(/^\(|\)$/g, '')})` : `\`${cronPart}\``
    }
  }

  const lines = [
    `## Routine: ${routine.title.trim()}`,
    `- **ID:** \`${routine.id.trim()}\``,
    `- **Cadence:** ${cadenceStr}`,
    `- **Objective:** ${routine.objective.trim()}`,
    '- **Steps:**'
  ]

  if (stepsList) {
    lines.push(stepsList)
  }

  return lines.join('\n') + '\n'
}

export function parseRoutineMarkdown(markdown: string): RoutineDefinition | null {
  const trimmed = markdown.trim()
  if (!trimmed) return null

  const titleMatch = trimmed.match(/##?\s+Routine:\s*([^\r\n]+)/i) ||
    trimmed.match(/(?:^|\n)\s*(?:[-*]|\d+\.)?\s*\*\*Title(?::\*\*|\*\*:)[\s*]*([^\r\n]+)/i)
  if (!titleMatch) {
    return null
  }

  const title = titleMatch[1].trim()
  const idMatch = trimmed.match(/(?:^|\n)\s*(?:[-*]|\d+\.)?\s*\*\*ID(?::\*\*|\*\*:)[\s*`]*([a-zA-Z0-9_-]+)/i) ||
    trimmed.match(/\(id:\s*([a-zA-Z0-9_-]+)\)/i)
  const id = idMatch ? idMatch[1].trim() : title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

  const cadenceMatch = trimmed.match(/(?:^|\n)\s*(?:[-*]|\d+\.)?\s*\*\*Cadence(?::\*\*|\*\*:)[\s*]*([^\r\n]+)/i)
  const cadence = cadenceMatch ? cadenceMatch[1].trim() : ''

  const objectiveMatch = trimmed.match(/(?:^|\n)\s*(?:[-*]|\d+\.)?\s*\*\*Objective(?::\*\*|\*\*:)[\s*]*([^\r\n]+)/i)
  const objective = objectiveMatch ? objectiveMatch[1].trim() : ''

  const stepsMatch = trimmed.match(/(?:^|\n)\s*(?:[-*]|\d+\.)?\s*\*\*Steps(?::\*\*|\*\*:)[\s*]*\r?\n([\s\S]*?)(?=\r?\n\s*(?:[-*]|\d+\.)?\s*\*\*|\r?\n##|\r?\n#|$)/i)
  const steps: string[] = []
  if (stepsMatch) {
    const lines = stepsMatch[1].split(/\r?\n/)
    let currentStep = ''
    for (const line of lines) {
      const trimmedLine = line.trim()
      if (!trimmedLine) continue
      if (/^(\d+\.|\*|-)\s+/.test(trimmedLine)) {
        if (currentStep) steps.push(currentStep)
        currentStep = trimmedLine.replace(/^(\d+\.|\*|-)\s+/, '').trim()
      } else if (currentStep) {
        currentStep += ' ' + trimmedLine
      } else {
        currentStep = trimmedLine
      }
    }
    if (currentStep) steps.push(currentStep)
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

export function extractRoutineDefinition(text: string): { id: string; content: string } | null {
  const directParsed = parseRoutineMarkdown(text)
  if (directParsed && directParsed.id && directParsed.title && (directParsed.cadence || directParsed.objective)) {
    return { id: directParsed.id, content: formatRoutineDefinition(directParsed) }
  }

  const codeBlockMatches = text.matchAll(/```(?:markdown|md)?\s*\n([\s\S]*?)\n```/gi)
  for (const match of codeBlockMatches) {
    const parsed = parseRoutineMarkdown(match[1])
    if (parsed && parsed.id) {
      return { id: parsed.id, content: formatRoutineDefinition(parsed) }
    }
  }

  const routineSectionMatch = text.match(/(##?\s+Routine:[\s\S]*?)(?=(?:\n## [^R]|\n# [^A]|$))/i)
  if (routineSectionMatch) {
    const parsed = parseRoutineMarkdown(routineSectionMatch[1])
    if (parsed && parsed.id) {
      return { id: parsed.id, content: formatRoutineDefinition(parsed) }
    }
  }

  const jsonMatch = text.match(/```(?:json)?\s*\n(\{[\s\S]*?\})\s*\n```/) || text.match(/(\{[\s\S]*"id"\s*:\s*"[^"]+"[\s\S]*\})/)
  if (jsonMatch) {
    try {
      const parsedJson = JSON.parse(jsonMatch[1])
      if (parsedJson.id) {
        const routine: RoutineDefinition = {
          id: parsedJson.id,
          title: parsedJson.title || parsedJson.id,
          cadence: parsedJson.cadence || parsedJson.schedule?.cron || '0 8 * * 1-5',
          objective: parsedJson.objective || parsedJson.title || 'Execute scheduled routine.',
          steps: parsedJson.steps || parsedJson.executionSteps || ['Execute routine commands.']
        }
        return { id: routine.id, content: formatRoutineDefinition(routine) }
      }
    } catch {
      // not valid json
    }
  }

  return null
}
