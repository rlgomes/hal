import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { HumanMessage, AIMessage } from '@langchain/core/messages'
import {
  synthesizeRoutineFromConversation,
  runRoutineCreatorInteractive,
  extractSaveTag,
  extractCancelTag,
  isConfirmationInput,
  isExitInput
} from '../src/routines/creator'
import { loadRoutine, listRoutines } from '../src/routines/storage'
import { setHalDir } from '../src/config'
import { InteractionHandler } from '../src/interaction'
import { Brain } from '../src/brain'
import { TEST_TIMEOUT } from './util'

class TestInteractionHandler implements InteractionHandler {
  public written: string[] = []
  private responses: string[]

  constructor(responses: string[] = []) {
    this.responses = [...responses]
  }

  async ask(promptText: string): Promise<string | null> {
    this.written.push(promptText)
    const next = this.responses.shift()
    return next !== undefined ? next : null
  }

  async confirm(promptText: string, defaultYes = true): Promise<boolean> {
    this.written.push(promptText)
    const next = this.responses.shift()
    if (next === undefined) return defaultYes
    return next.toLowerCase().startsWith('y')
  }

  write(text: string): void {
    this.written.push(text)
  }

  writeLine(text: string): void {
    this.written.push(text + '\n')
  }

  startProgress(): void {}
  stopProgress(): void {}
  close(): void {}
}

let tmpDir: string

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-routine-creator-test-'))
  setHalDir(tmpDir)
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('routines', () => {
  it('synthesizes routine from explicit details and messages', () => {
    const messages = [
      new HumanMessage('**Title:** API Health Monitor\n**ID:** api-health-monitor\n**Objective:** Check API endpoint\nrun `curl -s https://example.com/health` every 10 minutes'),
      new AIMessage('Here is the plan for API Health Monitor')
    ]
    const synthesized = synthesizeRoutineFromConversation(messages)
    expect(synthesized).not.toBeNull()
    expect(synthesized?.id).toBe('api-health-monitor')
    expect(synthesized?.title).toBe('API Health Monitor')
    expect(synthesized?.cadence).toContain('*/10 * * * *')
    expect(synthesized?.objective).toBe('Check API endpoint')
    expect(synthesized?.steps).toContain('curl -s https://example.com/health')
  })

  it('synthesizes routine with hourly, daily, and explicit cron cadences', () => {
    const hourly = synthesizeRoutineFromConversation([], 'run backup every 2 hours')
    expect(hourly?.cadence).toContain('0 */2 * * *')

    const daily = synthesizeRoutineFromConversation([], 'check system updates daily')
    expect(daily?.cadence).toContain('0 8 * * *')

    const cronExplicit = synthesizeRoutineFromConversation([], 'run cleanup cron "0 0 * * 0"')
    expect(cronExplicit?.cadence).toContain('0 0 * * 0')
  })

  it('synthesizes echo command and fallback title/id', () => {
    const echoRoutine = synthesizeRoutineFromConversation([], 'echo "hello world" every 5 minutes')
    expect(echoRoutine?.id).toBe('echo-hello-world')
    expect(echoRoutine?.title).toBe('Echo Hello World')
    expect(echoRoutine?.steps).toContain('echo "hello world"')
  })

  it('synthesizes weekday cadence fallback when no interval or daily matches', () => {
    const routine = synthesizeRoutineFromConversation([], 'run weekly backup')
    expect(routine?.cadence).toBe('`0 8 * * 1-5` (Monday through Friday at 08:00)')
  })

  it('synthesizes tools fallback steps and title from objective', () => {
    const routine = synthesizeRoutineFromConversation([], 'tools are curl, jq. Objective is Check server status.')
    expect(routine?.steps).toContain('Execute routine tasks using curl, jq.')
    expect(routine?.title).toBe('Check server status')
  })

  it('synthesizes unquoted command from initial prompt when fallback is needed', () => {
    const routine = synthesizeRoutineFromConversation([], 'create a task to run brew update every 5 minutes')
    expect(routine?.id).toBe('brew-update')
    expect(routine?.title).toBe('Brew Update')
    expect(routine?.steps).toEqual(['brew update'])
    expect(routine?.cadence).toContain('*/5 * * * *')
  })

  it('extracts id and content from valid <<<SAVE_ROUTINE>>> block', () => {
    const text = 'Here is the routine:\n<<<SAVE_ROUTINE>>>\n{"id": "disk-alert", "content": "# Disk Alert"}\n<<<END_SAVE_ROUTINE>>>\nDone.'
    const result = extractSaveTag(text)
    expect(result).toEqual({ id: 'disk-alert', content: '# Disk Alert' })
  })

  it('returns null on invalid JSON or missing fields', () => {
    expect(extractSaveTag('<<<SAVE_ROUTINE>>>\n{invalid json}\n<<<END_SAVE_ROUTINE>>>')).toBeNull()
    expect(extractSaveTag('<<<SAVE_ROUTINE>>>\n{"id": "only-id"}\n<<<END_SAVE_ROUTINE>>>')).toBeNull()
    expect(extractSaveTag('plain text without save tag')).toBeNull()
  })

  it('detects standard confirmation words and phrases', () => {
    expect(isConfirmationInput('yes')).toBe(true)
    expect(isConfirmationInput('y')).toBe(true)
    expect(isConfirmationInput('save it')).toBe(true)
    expect(isConfirmationInput('looks good')).toBe(true)
    expect(isConfirmationInput('no, change the schedule')).toBe(false)
  })

  it('detects standard exit words', () => {
    expect(isExitInput('exit')).toBe(true)
    expect(isExitInput('quit')).toBe(true)
    expect(isExitInput('cancel')).toBe(true)
    expect(isExitInput('q')).toBe(true)
    expect(isExitInput('proceed')).toBe(false)
  })

  it('detects <<<CANCEL_ROUTINE>>> tag in responses', () => {
    expect(extractCancelTag('Cancelled by user: <<<CANCEL_ROUTINE>>>')).toBe(true)
    expect(extractCancelTag('Please proceed')).toBe(false)
  })


  it('synthesizes routine from frontmatter steps and default objective when steps are empty', () => {
    const fmSteps = synthesizeRoutineFromConversation([], 'Title: My Steps\nsteps:\n  - git status\n  - git pull\n  - "..."')
    expect(fmSteps?.steps).toEqual(['git status', 'git pull'])

    const emptySteps = synthesizeRoutineFromConversation([], 'Title: Empty Task Routine')
    expect(emptySteps?.objective).toContain('Execute scheduled routine command.')
  })

  it('interactively updates routine with user feedback before saving using the real LLM', async () => {
    const interaction = new TestInteractionHandler([
      'no brew upgrade step please',
      'yes, save it'
    ])

    const result = await runRoutineCreatorInteractive(
      'create a task to run brew update and brew upgrade every 5 minutes',
      {
        interaction,
        baseDir: tmpDir
      }
    )

    expect(result).toBe(true)
    const routines = listRoutines(tmpDir)
    expect(routines.length).toBeGreaterThan(0)
    const routine = loadRoutine(routines[0], tmpDir)
    expect(routine).not.toBeNull()
    expect(routine).toContain('brew update')
  }, TEST_TIMEOUT)

  it('interactively creates and saves a routine using the real LLM and user confirmation', async () => {
    const interaction = new TestInteractionHandler([
      'yes, save it'
    ])

    const result = await runRoutineCreatorInteractive(
      'create a task to run echo "hello world" every 5 minutes',
      {
        interaction,
        baseDir: tmpDir
      }
    )

    expect(result).toBe(true)
    const routines = listRoutines(tmpDir)
    expect(routines.length).toBeGreaterThan(0)
    const rawContent = loadRoutine(routines[0], tmpDir)
    expect(rawContent).not.toBeNull()
    expect(rawContent).toContain('echo')
  }, TEST_TIMEOUT)

  it('handles multi-turn conversation starting with empty prompt and prompts for details', async () => {
    const interaction = new TestInteractionHandler([
      'Synthetic Endpoint Health Monitor (id: job-daily-health-check). Schedule is cron "0 8 * * 1-5", tools are bash, curl, slack_notifier. Objective is verify production synthetic endpoint uptime.',
      'yes, save it'
    ])

    const result = await runRoutineCreatorInteractive('', {
      interaction,
      baseDir: tmpDir
    })

    expect(result).toBe(true)
    const routineContent = loadRoutine('job-daily-health-check', tmpDir)
    expect(routineContent).not.toBeNull()
    expect(routineContent).toContain('0 8 * * 1-5')
  }, TEST_TIMEOUT)

  it('handles user cancellation gracefully', async () => {
    const interaction = new TestInteractionHandler([
      'cancel'
    ])

    const result = await runRoutineCreatorInteractive(
      'create a task for morning news check',
      {
        interaction,
        baseDir: tmpDir
      }
    )

    expect(result).toBe(false)
    const output = interaction.written.join('')
    expect(output).toContain('cancelled')
  }, TEST_TIMEOUT)

  it('handles session abort when interaction returns null', async () => {
    const interaction = new TestInteractionHandler([])

    const result = await runRoutineCreatorInteractive(
      'create a task to backup files',
      {
        interaction,
        baseDir: tmpDir
      }
    )

    expect(result).toBe(false)
    const output = interaction.written.join('')
    expect(output).toContain('Session closed')
  }, TEST_TIMEOUT)

  it('routes creation from brain prompt to creator and saves routine', async () => {
    const interaction = new TestInteractionHandler([
      'yes, save it'
    ])
    const brain = new Brain({ interaction })

    const chunks: Array<{ type: string; value?: string }> = []
    for await (const chunk of brain.think('create a task to run echo "ping" every 15 minutes')) {
      chunks.push(chunk as { type: string; value?: string })
    }

    brain.close()

    const routines = listRoutines(tmpDir)
    expect(routines.length).toBeGreaterThan(0)
    const routine = loadRoutine(routines[0], tmpDir)
    expect(routine).not.toBeNull()
  }, TEST_TIMEOUT)
})
