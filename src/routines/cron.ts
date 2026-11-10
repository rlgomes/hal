import { Cron } from 'croner'
import cronstrue from 'cronstrue'

const ALIAS_MAP: Record<string, string> = {
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
  '@monthly': '0 0 1 * *',
  '@weekly': '0 0 * * 0',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@hourly': '0 * * * *'
}

export function isValidCron(expr: string): boolean {
  if (!expr || typeof expr !== 'string') return false
  const trimmed = expr.trim()
  if (ALIAS_MAP[trimmed.toLowerCase()]) return true
  const parts = trimmed.split(/\s+/)
  if (parts.length !== 5 && !trimmed.startsWith('@')) {
    return false
  }
  try {
    new Cron(trimmed)
    return true
  } catch {
    return false
  }
}

export function describeCron(expr: string): string {
  if (!expr || typeof expr !== 'string') return ''
  const trimmed = expr.trim()
  const resolved = ALIAS_MAP[trimmed.toLowerCase()] || trimmed
  try {
    return cronstrue.toString(resolved)
  } catch {
    return ''
  }
}

export function extractCron(text: string): string | null {
  if (!text || typeof text !== 'string') return null

  const cronPrefixMatch = text.match(/cron\s*[:=]?\s*["'`]?([^"'`\r\n,;)]+)["'`]?/i)
  if (cronPrefixMatch) {
    const candidate = cronPrefixMatch[1].trim()
    if (isValidCron(candidate)) {
      return ALIAS_MAP[candidate.toLowerCase()] || candidate
    }
  }

  for (const match of text.matchAll(/`([^`]+)`/g)) {
    const candidate = match[1].trim()
    if (isValidCron(candidate)) {
      return ALIAS_MAP[candidate.toLowerCase()] || candidate
    }
  }

  for (const match of text.matchAll(/["']([^"']+)["']/g)) {
    const candidate = match[1].trim()
    if (isValidCron(candidate)) {
      return ALIAS_MAP[candidate.toLowerCase()] || candidate
    }
  }

  const aliasMatch = text.match(/@(yearly|annually|monthly|weekly|daily|midnight|hourly)\b/i)
  if (aliasMatch) {
    const candidate = aliasMatch[0].trim()
    if (isValidCron(candidate)) {
      return ALIAS_MAP[candidate.toLowerCase()] || candidate
    }
  }

  for (const match of text.matchAll(/(?:^|\s)([\d*,\-/A-Za-z]+(?:\s+[\d*,\-/A-Za-z]+){4})(?=\s|$|[.,;)])/g)) {
    const candidate = match[1].trim()
    if (isValidCron(candidate)) {
      return candidate
    }
  }

  return null
}

export function extractCronFromCadence(cadence: string): string | null {
  if (!cadence || typeof cadence !== 'string') return null
  const trimmed = cadence.trim()

  if (ALIAS_MAP[trimmed.toLowerCase()]) {
    return ALIAS_MAP[trimmed.toLowerCase()]
  }

  const codeMatch = trimmed.match(/`([^`]+)`/)
  if (codeMatch) {
    const candidate = codeMatch[1].trim()
    if (isValidCron(candidate)) {
      return candidate
    }
    return null
  }

  const cronMatch = trimmed.match(/([0-9*,/-]+(?:\s+[0-9*,/-]+){4})/)
  if (cronMatch) {
    const candidate = cronMatch[1].trim()
    if (isValidCron(candidate)) {
      return candidate
    }
  }

  return null
}

export function matchesCron(cronExpr: string, date: Date = new Date()): boolean {
  if (!cronExpr || typeof cronExpr !== 'string') return false
  const trimmed = cronExpr.trim()
  const resolved = ALIAS_MAP[trimmed.toLowerCase()] || trimmed
  try {
    const minuteDate = new Date(date.getTime())
    minuteDate.setSeconds(0, 0)
    return new Cron(resolved).match(minuteDate)
  } catch {
    return false
  }
}

export function normalizeCadence(cadence: string, referenceText?: string): string {
  const textToAnalyze = `${referenceText || ''} ${cadence || ''}`

  const hourMatch = textToAnalyze.match(/every\s+(\d+)\s+hours?/i)
  const minMatch = textToAnalyze.match(/every\s+(\d+)\s+minutes?/i)
  const explicitUserCron = referenceText ? extractCron(referenceText) : null

  const cron = explicitUserCron || extractCronFromCadence(cadence) || extractCron(cadence)

  if (hourMatch) {
    const h = hourMatch[1]
    const isColumnMistake = !cron ||
      cron === `${h} * * * *` ||
      cron === `*/${h} * * * *` ||
      cron === `* */${h} * * *` ||
      cron === `0 ${h} * * *` ||
      cron.startsWith(`${h} `) ||
      cron.startsWith(`*/${h} `)

    if (isColumnMistake || (!explicitUserCron && cron !== `0 */${h} * * *`)) {
      return `\`0 */${h} * * *\` (Every ${h} hours)`
    }
  }

  if (minMatch) {
    const m = minMatch[1]
    const isColumnMistake = !cron ||
      cron === `0 */${m} * * *` ||
      cron === `${m} * * * *` ||
      cron === `0 ${m} * * *`

    if (isColumnMistake || (!explicitUserCron && cron !== `*/${m} * * * *`)) {
      return `\`*/${m} * * * *\` (Every ${m} minutes)`
    }
  }

  if (cron) {
    const desc = describeCron(cron)
    return desc ? `\`${cron}\` (${desc})` : `\`${cron}\``
  }

  if (/daily|every\s+day/i.test(textToAnalyze)) {
    return '`0 8 * * *` (Daily at 08:00)'
  }

  if (/hourly|every\s+hour/i.test(textToAnalyze)) {
    return '`0 * * * *` (Every hour)'
  }

  return '`0 8 * * 1-5` (Monday through Friday at 08:00)'
}
