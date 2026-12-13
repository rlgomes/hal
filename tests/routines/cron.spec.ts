import {
  describe,
  it,
  expect
} from 'vitest'
import {
  isValidCron,
  describeCron,
  extractCron,
  extractCronFromCadence,
  matchesCron,
  normalizeCadence
} from '../../src/routines/cron'

describe('isValidCron', () => {
  it('validates standard 5-part cron expressions', () => {
    expect(isValidCron('0 8 * * 1-5')).toBe(true)
    expect(isValidCron('*/15 * * * *')).toBe(true)
    expect(isValidCron('0 0 1 1 *')).toBe(true)
    expect(isValidCron('30 7 * * 0')).toBe(true)
    expect(isValidCron('30 7 * * 7')).toBe(true)
  })

  it('validates supported aliases', () => {
    expect(isValidCron('@daily')).toBe(true)
    expect(isValidCron('@hourly')).toBe(true)
    expect(isValidCron('@weekly')).toBe(true)
    expect(isValidCron('@monthly')).toBe(true)
    expect(isValidCron('@yearly')).toBe(true)
    expect(isValidCron('@annually')).toBe(true)
    expect(isValidCron('@midnight')).toBe(true)
  })

  it('rejects invalid cron expressions', () => {
    expect(isValidCron('')).toBe(false)
    expect(isValidCron('invalid')).toBe(false)
    expect(isValidCron('0 * *')).toBe(false)
    expect(isValidCron('99 99 99 99 99')).toBe(false)
    expect(isValidCron('*/0 7 * * *')).toBe(false)
    expect(isValidCron('*/invalid 7 * * *')).toBe(false)
  })
})

describe('describeCron', () => {
  it('describes standard cron expressions in plain English', () => {
    expect(describeCron('*/15 * * * *')).toBe('Every 15 minutes')
    expect(describeCron('0 8 * * 1-5')).toBe('At 08:00 AM, Monday through Friday')
    expect(describeCron('0 8 * * *')).toBe('At 08:00 AM')
  })

  it('describes aliases', () => {
    expect(describeCron('@daily')).toBe('At 12:00 AM')
    expect(describeCron('@hourly')).toBe('Every hour')
  })

  it('returns empty string for invalid expressions', () => {
    expect(describeCron('invalid cron')).toBe('')
    expect(describeCron('')).toBe('')
  })
})

describe('extractCron', () => {
  it('extracts cron from explicit cron prefix or arguments', () => {
    expect(extractCron('run cleanup cron "0 0 * * 0"')).toBe('0 0 * * 0')
    expect(extractCron('Schedule is cron "0 8 * * 1-5", tools are bash')).toBe('0 8 * * 1-5')
    expect(extractCron('echo "hello" cron: `0 9 * * 1-5`')).toBe('0 9 * * 1-5')
  })

  it('extracts cron from backticks', () => {
    expect(extractCron('cadence is `0 7 * * *` everyday')).toBe('0 7 * * *')
  })

  it('extracts cron from quotes and quoted aliases', () => {
    expect(extractCron('run task on "0 12 * * *" daily')).toBe('0 12 * * *')
    expect(extractCron("run task on '@hourly' every hour")).toBe('0 * * * *')
  })

  it('extracts aliases and unquoted 5-part cron expressions from text', () => {
    expect(extractCron('run this @daily')).toBe('0 0 * * *')
    expect(extractCron('run this @hourly')).toBe('0 * * * *')
    expect(extractCron('0 8 * * 1-5')).toBe('0 8 * * 1-5')
  })

  it('returns null when no valid cron is found', () => {
    expect(extractCron('hello world')).toBeNull()
    expect(extractCron('cron 99 99 99 99 99')).toBeNull()
    expect(extractCron('')).toBeNull()
  })
})

describe('extractCronFromCadence', () => {
  it('extracts cron expressions from various cadence formats', () => {
    expect(extractCronFromCadence('`0 7 * * *` (Daily at 07:00 local time)')).toBe('0 7 * * *')
    expect(extractCronFromCadence('0 8 * * 1-5 (Mon-Fri 8am)')).toBe('0 8 * * 1-5')
    expect(extractCronFromCadence('*/15 * * * * (Every 15 minutes)')).toBe('*/15 * * * *')
    expect(extractCronFromCadence('@yearly')).toBe('0 0 1 1 *')
    expect(extractCronFromCadence('@annually')).toBe('0 0 1 1 *')
    expect(extractCronFromCadence('@monthly')).toBe('0 0 1 * *')
    expect(extractCronFromCadence('@weekly')).toBe('0 0 * * 0')
    expect(extractCronFromCadence('@daily')).toBe('0 0 * * *')
    expect(extractCronFromCadence('@midnight')).toBe('0 0 * * *')
    expect(extractCronFromCadence('@hourly')).toBe('0 * * * *')
    expect(extractCronFromCadence('`0 * *` (Invalid code block)')).toBeNull()
    expect(extractCronFromCadence('Invalid cadence without cron')).toBeNull()
    expect(extractCronFromCadence('')).toBeNull()
  })
})

describe('matchesCron', () => {
  it('matches dates accurately', () => {
    const dateSunday7am = new Date(2026, 8, 20, 7, 0, 0)
    const dateMonday8am = new Date(2026, 8, 21, 8, 0, 0)
    const dateMonday815 = new Date(2026, 8, 21, 8, 15, 0)

    expect(matchesCron('0 7 * * *', dateSunday7am)).toBe(true)
    expect(matchesCron('0 7 * * *', dateMonday8am)).toBe(false)
    expect(matchesCron('0 8 * * 1-5', dateMonday8am)).toBe(true)
    expect(matchesCron('0 8 * * 1-5', dateSunday7am)).toBe(false)
    expect(matchesCron('*/15 * * * *', dateMonday815)).toBe(true)
    expect(matchesCron('*/10 * * * *', dateMonday815)).toBe(false)
  })

  it('handles aliases in matchesCron', () => {
    const dateMidnight = new Date(2026, 8, 20, 0, 0, 0)
    const dateNoon = new Date(2026, 8, 20, 12, 0, 0)
    expect(matchesCron('@daily', dateMidnight)).toBe(true)
    expect(matchesCron('@daily', dateNoon)).toBe(false)
  })

  it('returns false for invalid cron expressions', () => {
    expect(matchesCron('', new Date())).toBe(false)
    expect(matchesCron('invalid cron', new Date())).toBe(false)
    expect(matchesCron('*/0 7 * * *', new Date())).toBe(false)
  })
})

describe('normalizeCadence', () => {
  it('corrects minute-column hallucination when user requested every N hours', () => {
    const fromMinuteMistake = normalizeCadence('4 * * * *', 'lets create a routine to run "brew update && brew upgrade -y" every 4 hours')
    expect(fromMinuteMistake).toBe('`0 */4 * * *` (Every 4 hours)')

    const fromStepMistake = normalizeCadence('*/4 * * * *', 'every 4 hours')
    expect(fromStepMistake).toBe('`0 */4 * * *` (Every 4 hours)')

    const fromEveryMinuteOfHour = normalizeCadence('* */4 * * *', 'every 4 hours')
    expect(fromEveryMinuteOfHour).toBe('`0 */4 * * *` (Every 4 hours)')
  })

  it('corrects hour-column hallucination when user requested every N minutes', () => {
    const fromHourMistake = normalizeCadence('0 */15 * * *', 'every 15 minutes')
    expect(fromHourMistake).toBe('`*/15 * * * *` (Every 15 minutes)')
  })

  it('preserves valid explicit cron and adds description', () => {
    const cronExplicit = normalizeCadence('0 0 * * 0', 'run cleanup cron "0 0 * * 0"')
    expect(cronExplicit).toBe('`0 0 * * 0` (At 12:00 AM, only on Sunday)')
  })

  it('handles natural language daily and hourly', () => {
    expect(normalizeCadence('', 'check backup daily')).toBe('`0 8 * * *` (Daily at 08:00)')
    expect(normalizeCadence('', 'check health every hour')).toBe('`0 * * * *` (Every hour)')
  })
})
