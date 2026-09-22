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

export function isTemplatePlaceholder(text?: string): boolean {
  if (!text) return true
  const trimmed = text.trim()
  return (
    /<[a-zA-Z0-9_\-\s,.]+>/.test(trimmed) ||
    /\b(descriptive-title|kebab-case-id|cron-expression)\b/i.test(trimmed) ||
    /clear summary of what/i.test(trimmed) ||
    /a list of steps that the routine/i.test(trimmed)
  )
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
  if (isTemplatePlaceholder(title)) {
    return null
  }

  const idMatch = trimmed.match(/(?:^|\n)\s*(?:[-*]|\d+\.)?\s*\*\*ID(?::\*\*|\*\*:)[\s*`]*([a-zA-Z0-9_-]+)/i) ||
    trimmed.match(/\(id:\s*([a-zA-Z0-9_-]+)\)/i)
  const id = idMatch ? idMatch[1].trim() : title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  if (isTemplatePlaceholder(id)) {
    return null
  }

  const cadenceMatch = trimmed.match(/(?:^|\n)\s*(?:[-*]|\d+\.)?\s*\*\*Cadence(?::\*\*|\*\*:)[\s*]*([^\r\n]+)/i)
  const cadence = cadenceMatch ? cadenceMatch[1].trim() : ''
  if (isTemplatePlaceholder(cadence)) {
    return null
  }

  const objectiveMatch = trimmed.match(/(?:^|\n)\s*(?:[-*]|\d+\.)?\s*\*\*Objective(?::\*\*|\*\*:)[\s*]*([^\r\n]+)/i)
  const objective = objectiveMatch ? objectiveMatch[1].trim() : ''
  if (isTemplatePlaceholder(objective)) {
    return null
  }

  const stepsMatch = trimmed.match(/(?:^|\n)\s*(?:[-*]|\d+\.)?\s*\*\*Steps(?::\*\*|\*\*:)[\s*]*\r?\n([\s\S]*?)(?=\r?\n\s*(?:[-*]|\d+\.)?\s*\*\*|\r?\n##|\r?\n#|$)/i)
  const steps: string[] = []
  if (stepsMatch) {
    const lines = stepsMatch[1].split(/\r?\n/)
    let currentStep = ''
    for (const line of lines) {
      const trimmedLine = line.trim()
      if (!trimmedLine || trimmedLine === '...' || isTemplatePlaceholder(trimmedLine)) continue
      if (/^(\d+\.|\*|-)\s+/.test(trimmedLine)) {
        if (currentStep) steps.push(currentStep)
        currentStep = trimmedLine.replace(/^(\d+\.|\*|-)\s+/, '').trim()
      } else if (currentStep) {
        currentStep += ' ' + trimmedLine
      } else {
        currentStep = trimmedLine
      }
    }
    if (currentStep && currentStep !== '...' && !isTemplatePlaceholder(currentStep)) {
      steps.push(currentStep)
    }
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

export function parseStructuredFields(text: string): RoutineDefinition | null {
  const cadenceMatch = text.match(/(?:^|\n)\s*(?:\d+\.|\*|-)?\s*\*\*Cadence(?::\*\*|\*\*:)[\s*`]*([^\r\n]+)/i)
  const objectiveMatch = text.match(/(?:^|\n)\s*(?:\d+\.|\*|-)?\s*\*\*Objective(?::\*\*|\*\*:)[\s*`]*([^\r\n]+)/i)
  const stepsMatch = text.match(/(?:^|\n)\s*(?:\d+\.|\*|-)?\s*\*\*Steps(?::\*\*|\*\*:)[\s*`]*([^\r\n]+)/i)

  if (!cadenceMatch && !objectiveMatch) {
    return null
  }

  const rawCadence = cadenceMatch ? cadenceMatch[1].trim() : ''
  const rawObjective = objectiveMatch ? objectiveMatch[1].trim() : ''
  const rawSteps = stepsMatch ? stepsMatch[1].trim() : ''

  if (isTemplatePlaceholder(rawCadence) || isTemplatePlaceholder(rawObjective)) {
    return null
  }

  const cronMatch = rawCadence.match(/([\d*,\-/]+(?:\s+[\d*,\-/]+){4})/)
  const cadence = cronMatch ? `\`${cronMatch[1]}\`` : rawCadence

  const objective = rawObjective.replace(/^The task is to\s+/i, 'To ').trim() || 'Execute scheduled routine.'
  const steps: string[] = []

  if (rawSteps) {
    const codeMatch = rawSteps.match(/`([^`]+)`/) || rawSteps.match(/'([^']+)'/) || rawSteps.match(/"([^"]+)"/)
    if (codeMatch) {
      steps.push(codeMatch[1])
    } else {
      steps.push(rawSteps.replace(/^The task will execute the\s+/i, '').trim())
    }
  } else if (rawObjective) {
    const codeMatch = rawObjective.match(/`([^`]+)`/) || rawObjective.match(/'([^']+)'/) || rawObjective.match(/"([^"]+)"/)
    if (codeMatch) {
      steps.push(codeMatch[1])
    }
  }

  let title = ''
  if (steps.length > 0 && /^echo\s+/i.test(steps[0])) {
    title = 'Echo Output'
  } else if (objective) {
    title = objective.replace(/^To\s+/i, '').slice(0, 40).trim()
    title = title.charAt(0).toUpperCase() + title.slice(1)
  } else {
    title = 'Scheduled Routine'
  }

  const id = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

  return {
    id,
    title,
    cadence,
    objective,
    steps: steps.length > 0 ? steps : ['Execute scheduled routine.'],
    executionSteps: steps.length > 0 ? steps : ['Execute scheduled routine.']
  }
}

export function extractRoutineDefinition(text: string): { id: string; content: string } | null {
  const codeBlockMatches = text.matchAll(/```(?:markdown|md)?\s*\r?\n([\s\S]*?)\r?\n```/gi)
  for (const match of codeBlockMatches) {
    const parsed = parseRoutineMarkdown(match[1])
    if (parsed && parsed.id && !isTemplatePlaceholder(parsed.title)) {
      return { id: parsed.id, content: formatRoutineDefinition(parsed) }
    }
  }

  const routineSectionMatch = text.match(/(##?\s+Routine:[\s\S]*?)(?=(?:\r?\n## [^R]|\r?\n# [^A]|$))/i)
  if (routineSectionMatch) {
    const parsed = parseRoutineMarkdown(routineSectionMatch[1])
    if (parsed && parsed.id && !isTemplatePlaceholder(parsed.title)) {
      return { id: parsed.id, content: formatRoutineDefinition(parsed) }
    }
  }

  const jsonMatch = text.match(/```(?:json)?\s*\r?\n(\{[\s\S]*?\})\s*\r?\n```/) || text.match(/(\{[\s\S]*"id"\s*:\s*"[^"]+"[\s\S]*\})/)
  if (jsonMatch) {
    try {
      const parsedJson = JSON.parse(jsonMatch[1])
      if (parsedJson.id && !isTemplatePlaceholder(parsedJson.id)) {
        const routine: RoutineDefinition = {
          id: parsedJson.id,
          title: parsedJson.title || parsedJson.id,
          cadence: parsedJson.cadence || parsedJson.schedule?.cron || '0 8 * * 1-5',
          objective: parsedJson.objective || parsedJson.title || 'Execute scheduled routine.',
          steps: parsedJson.steps || parsedJson.executionSteps || ['Execute routine commands.']
        }
        if (!isTemplatePlaceholder(routine.title) && !isTemplatePlaceholder(routine.objective)) {
          return { id: routine.id, content: formatRoutineDefinition(routine) }
        }
      }
    } catch {
      // not valid json
    }
  }

  const directParsed = parseRoutineMarkdown(text)
  if (directParsed && directParsed.id && directParsed.title && !isTemplatePlaceholder(directParsed.title) && (directParsed.cadence || directParsed.objective)) {
    return { id: directParsed.id, content: formatRoutineDefinition(directParsed) }
  }

  const structuredParsed = parseStructuredFields(text)
  if (structuredParsed && structuredParsed.id && !isTemplatePlaceholder(structuredParsed.title)) {
    return { id: structuredParsed.id, content: formatRoutineDefinition(structuredParsed) }
  }

  return null
}
