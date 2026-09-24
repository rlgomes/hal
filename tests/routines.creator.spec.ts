import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { HumanMessage, AIMessage } from '@langchain/core/messages'
import { synthesizeRoutineFromConversation, runRoutineCreatorInteractive } from '../src/routines/creator'
import { loadRoutine, listRoutines } from '../src/routines/storage'
import { setHalDir } from '../src/config'
import { InteractionHandler } from '../src/interaction'
import { Brain } from '../src/brain'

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

describe('Routine Creator (src/routines/creator.ts)', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-routine-creator-test-'))
    setHalDir(tmpDir)
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  describe('synthesizeRoutineFromConversation', () => {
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
  })

  describe('runRoutineCreatorInteractive with real LLM', () => {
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
    }, 60000)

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
    }, 60000)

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
    }, 60000)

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
    }, 60000)
  })

  describe('Brain shell-to-LLM routine creation flow', () => {
    it('routes routine creation from Brain prompt to creator and saves routine', async () => {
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
    }, 60000)
  })
})
