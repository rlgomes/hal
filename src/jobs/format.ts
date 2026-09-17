import YAML, { Scalar } from 'yaml'
import { JobDefinition, JobFrontmatter, JobAlertingCriteria } from './types'

export function formatJobDefinition(job: JobDefinition): string {
  const cronScalar = new Scalar(job.frontmatter.schedule.cron)
  cronScalar.type = 'QUOTE_DOUBLE'

  const frontmatterObj: Record<string, unknown> = {
    id: job.frontmatter.id,
    title: job.frontmatter.title,
    enabled: job.frontmatter.enabled ?? true,
    schedule: {
      cron: cronScalar,
      timezone: job.frontmatter.schedule.timezone || 'America/Los_Angeles',
      catch_up: job.frontmatter.schedule.catch_up ?? false
    },
    execution: {
      concurrency: job.frontmatter.execution.concurrency || 'forbid',
      timeout: job.frontmatter.execution.timeout ?? 300,
      max_retries: job.frontmatter.execution.max_retries ?? 2
    },
    agent: {
      model: job.frontmatter.agent.model || 'default',
      tools: job.frontmatter.agent.tools || [],
      skills: job.frontmatter.agent.skills || []
    }
  }

  if (job.frontmatter.state) {
    frontmatterObj.state = {
      file: job.frontmatter.state.file || `.agent/state/${job.frontmatter.id}.json`,
      track_last_run: job.frontmatter.state.track_last_run ?? true
    }
  }

  const yamlStr = YAML.stringify(frontmatterObj, {
    indent: 2,
    lineWidth: 0
  }).trim()

  const stepsList = (job.executionSteps || [])
    .map((step, idx) => `${idx + 1}. ${step}`)
    .join('\n')

  let alertingSection = ''
  if (job.alertingAndExitCriteria) {
    const silent = job.alertingAndExitCriteria.silentExit || 'Update state file and terminate with exit code 0.'
    const alert = job.alertingAndExitCriteria.alert || 'Send notification on failure or threshold breach.'
    alertingSection = `## Alerting & Exit Criteria\n- **Silent Exit:** ${silent}\n- **Alert:** ${alert}`
  }

  const parts = [
    '---\n' + yamlStr + '\n---\n',
    '# Objective\n' + job.objective.trim() + '\n',
    stepsList ? '## Execution Steps\n' + stepsList + '\n' : '',
    alertingSection ? alertingSection + '\n' : ''
  ].filter(Boolean)

  return parts.join('\n').trim() + '\n'
}

export function parseJobMarkdown(markdown: string): JobDefinition | null {
  const trimmed = markdown.trim()
  const fmRegex = /^---\r?\n([\s\S]*?)\r?\n(?:---|```)\r?\n?([\s\S]*)$/
  const match = trimmed.match(fmRegex)

  if (!match) {
    return null
  }

  const yamlBlock = match[1].replace(/```[a-z]*$/i, '').trim()
  const bodyBlock = match[2].trim()

  let frontmatter: JobFrontmatter
  try {
    frontmatter = YAML.parse(yamlBlock) as JobFrontmatter
  } catch {
    return null
  }

  if (!frontmatter || typeof frontmatter !== 'object' || !frontmatter.id) {
    return null
  }

  const objectiveMatch = bodyBlock.match(/#\s+Objective\r?\n([\s\S]*?)(?=\r?\n##|\r?\n#|$)/i)
  const stepsMatch = bodyBlock.match(/(?:##|###)\s+Execution Steps:?\r?\n([\s\S]*?)(?=\r?\n(?:##|###)|\r?\n#|$)/i)
  const alertingMatch = bodyBlock.match(/(?:##|###)\s+Alerting & Exit Criteria:?\r?\n([\s\S]*?)(?=\r?\n(?:##|###)|\r?\n#|$)/i)

  const objective = objectiveMatch ? objectiveMatch[1].trim() : ''
  const rawSteps = stepsMatch ? stepsMatch[1].trim() : ''

  const executionSteps: string[] = []
  if (rawSteps) {
    const lines = rawSteps.split(/\r?\n/)
    let currentStep = ''
    for (const line of lines) {
      const trimmedLine = line.trim()
      if (!trimmedLine) continue
      if (/^(\d+\.|\*|-)\s+/.test(trimmedLine)) {
        if (currentStep) executionSteps.push(currentStep)
        currentStep = trimmedLine.replace(/^(\d+\.|\*|-)\s+/, '').trim()
      } else if (currentStep) {
        currentStep += ' ' + trimmedLine
      } else {
        currentStep = trimmedLine
      }
    }
    if (currentStep) executionSteps.push(currentStep)
  }

  let alertingAndExitCriteria: JobAlertingCriteria | undefined
  if (alertingMatch) {
    const rawAlerting = alertingMatch[1].trim()
    const silentMatch = rawAlerting.match(/(?:\*\*Silent Exit:\*\*|Silent exit:)\s*([^\n]+)/i)
    const alertConditionMatch = rawAlerting.match(/(?:\*\*Alert:\*\*|Alert:)\s*([^\n]+)/i)

    alertingAndExitCriteria = {
      silentExit: silentMatch ? silentMatch[1].trim() : undefined,
      alert: alertConditionMatch ? alertConditionMatch[1].trim() : undefined
    }
  }

  return {
    frontmatter,
    objective: objective || frontmatter.title || 'Execute scheduled job.',
    executionSteps: executionSteps.length > 0 ? executionSteps : ['Execute task commands via configured agent tools.'],
    alertingAndExitCriteria,
    rawMarkdown: trimmed
  }
}

export function extractJobDefinition(text: string): { id: string; content: string } | null {
  const directParsed = parseJobMarkdown(text)
  if (directParsed && directParsed.frontmatter && directParsed.frontmatter.id) {
    return { id: directParsed.frontmatter.id, content: formatJobDefinition(directParsed) }
  }

  // Check code block containing frontmatter
  const codeBlockMatch = text.match(/```(?:markdown|md|yaml)?\s*\n(---\r?\n[\s\S]*?)(?:\r?\n---|```)/i)
  if (codeBlockMatch) {
    const yamlRaw = codeBlockMatch[1]
      .replace(/^---\r?\n/, '')
      .replace(/```[a-z]*$/i, '')
      .trim()
    try {
      const frontmatter = YAML.parse(yamlRaw) as JobFrontmatter
      if (frontmatter && typeof frontmatter === 'object' && frontmatter.id) {
        const bodyCandidate = text.replace(codeBlockMatch[0], '')
        const parsed = parseJobMarkdown(`---\n${yamlRaw}\n---\n${bodyCandidate}`)
        if (parsed) {
          return { id: frontmatter.id, content: formatJobDefinition(parsed) }
        }
        const defaultJob: JobDefinition = {
          frontmatter,
          objective: frontmatter.title || 'Execute scheduled job.',
          executionSteps: ['Execute task commands via configured agent tools.'],
          alertingAndExitCriteria: {
            silentExit: 'Terminate with exit code 0 on success.',
            alert: 'Send alert notification on failure.'
          }
        }
        return { id: frontmatter.id, content: formatJobDefinition(defaultJob) }
      }
    } catch {
      // ignore
    }
  }

  const fmMatch = text.match(/---\r?\n([\s\S]*?)\r?\n(?:---|```)/)
  if (fmMatch) {
    try {
      const cleanedFm = fmMatch[1].replace(/```[a-z]*$/i, '').trim()
      const frontmatter = YAML.parse(cleanedFm) as JobFrontmatter
      if (frontmatter && typeof frontmatter === 'object' && frontmatter.id) {
        const bodyText = text.replace(fmMatch[0], '')
        const parsed = parseJobMarkdown(`---\n${cleanedFm}\n---\n${bodyText}`)
        if (parsed) {
          return { id: frontmatter.id, content: formatJobDefinition(parsed) }
        }
        const defaultJob: JobDefinition = {
          frontmatter,
          objective: frontmatter.title || 'Execute scheduled job.',
          executionSteps: ['Execute task commands via configured agent tools.'],
          alertingAndExitCriteria: {
            silentExit: 'Terminate with exit code 0 on success.',
            alert: 'Send alert notification on failure.'
          }
        }
        return { id: frontmatter.id, content: formatJobDefinition(defaultJob) }
      }
    } catch {
      // not valid yaml
    }
  }

  const jsonMatch = text.match(/```(?:json)?\s*\n(\{[\s\S]*?\})\s*\n```/) || text.match(/(\{[\s\S]*"id"\s*:\s*"[^"]+"[\s\S]*\})/)
  if (jsonMatch) {
    try {
      const parsedJson = JSON.parse(jsonMatch[1])
      if (parsedJson.id) {
        const defaultJob: JobDefinition = {
          frontmatter: {
            id: parsedJson.id,
            title: parsedJson.title || parsedJson.id,
            enabled: parsedJson.enabled ?? true,
            schedule: {
              cron: parsedJson.schedule?.cron || '0 8 * * 1-5',
              timezone: parsedJson.schedule?.timezone || 'UTC',
              catch_up: parsedJson.schedule?.catch_up ?? false
            },
            execution: {
              concurrency: parsedJson.execution?.concurrency || 'forbid',
              timeout: parsedJson.execution?.timeout ?? 300,
              max_retries: parsedJson.execution?.max_retries ?? 2
            },
            agent: {
              model: parsedJson.agent?.model || 'default',
              tools: parsedJson.agent?.tools || [],
              skills: parsedJson.agent?.skills || []
            },
            state: parsedJson.state
          },
          objective: parsedJson.objective || parsedJson.title || 'Execute scheduled job.',
          executionSteps: parsedJson.executionSteps || ['Execute task commands via configured agent tools.'],
          alertingAndExitCriteria: parsedJson.alertingAndExitCriteria || {
            silentExit: 'Terminate with exit code 0 on success.',
            alert: 'Send alert notification on failure.'
          }
        }
        return { id: parsedJson.id, content: formatJobDefinition(defaultJob) }
      }
    } catch {
      // not valid json
    }
  }

  return null
}
