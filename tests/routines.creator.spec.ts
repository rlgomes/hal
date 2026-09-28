import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { HumanMessage, AIMessage } from '@langchain/core/messages'
import {
  synthesizeRoutineFromConversation,
  runRoutineCreatorInteractive,
  extractSaveTag
} from '../src/routines/creator'
import { loadRoutine, listRoutines } from '../src/routines/storage'
import { setHalDir } from '../src/config'
import { InteractionHandler } from '../src/interaction'
import { Brain } from '../src/brain'
import { LLM } from '../src/llm'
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

describe('Routine Creator (src/routines/creator.ts)', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-routine-creator-test-'))
    setHalDir(tmpDir)
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
    vi.restoreAllMocks()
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
  })

  describe('extractSaveTag', () => {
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
  })

  describe('runRoutineCreatorInteractive with tool calls and save tags', () => {
    it('saves routine immediately when LLM responds with save_routine tool call', async () => {
      const interaction = new TestInteractionHandler([])
      const mockModel = {
        invoke: vi.fn().mockResolvedValue({
          content: '',
          tool_calls: [
            {
              name: 'save_routine',
              args: { id: 'tool-call-routine', content: '# Tool Call Routine\n' }
            }
          ]
        })
      }
      const mockDelegate = {
        bindTools: vi.fn().mockReturnValue(mockModel)
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(LLM.prototype, 'getDelegate').mockReturnValue(mockDelegate as any)

      const result = await runRoutineCreatorInteractive('create routine', {
        interaction,
        baseDir: tmpDir
      })

      expect(result).toBe(true)
      const routine = loadRoutine('tool-call-routine', tmpDir)
      expect(routine).toContain('# Tool Call Routine')
    })

    it('saves routine immediately when LLM responds with save tag', async () => {
      const interaction = new TestInteractionHandler([])
      const mockModel = {
        invoke: vi.fn().mockResolvedValue({
          content: '<<<SAVE_ROUTINE>>>\n{"id": "tag-routine", "content": "# Tag Routine\\n"}\n<<<END_SAVE_ROUTINE>>>'
        })
      }
      const mockDelegate = {
        bindTools: vi.fn().mockReturnValue(mockModel)
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(LLM.prototype, 'getDelegate').mockReturnValue(mockDelegate as any)

      const result = await runRoutineCreatorInteractive('create routine', {
        interaction,
        baseDir: tmpDir
      })

      expect(result).toBe(true)
      const routine = loadRoutine('tag-routine', tmpDir)
      expect(routine).toContain('# Tag Routine')
    })

    it('handles array response content from LLM', async () => {
      const interaction = new TestInteractionHandler(['cancel'])
      const mockModel = {
        invoke: vi.fn().mockResolvedValue({
          content: [{ text: 'Here is what ' }, { text: 'I understand.' }]
        })
      }
      const mockDelegate = {
        bindTools: vi.fn().mockReturnValue(mockModel)
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(LLM.prototype, 'getDelegate').mockReturnValue(mockDelegate as any)

      const result = await runRoutineCreatorInteractive('test array content', {
        interaction,
        baseDir: tmpDir
      })

      expect(result).toBe(false)
      expect(interaction.written.some(w => w.includes('Here is what I understand.'))).toBe(true)
    })

    it('saves routine when user confirms in turn 1 and draft is emitted in turn 2', async () => {
      const interaction = new TestInteractionHandler(['yes please'])
      let turn = 0
      const draftMarkdown = `---
id: deferred-draft
title: Deferred Draft
cadence: "\`0 8 * * *\` (Daily at 08:00)"
objective: Test deferred save
steps:
  - echo deferred
---
`
      const mockModel = {
        invoke: vi.fn().mockImplementation(() => {
          turn++
          if (turn === 1) {
            return Promise.resolve({
              content: '```markdown\n' + draftMarkdown + '\n```'
            })
          }
          return Promise.resolve({
            content: 'Saved.'
          })
        })
      }
      const mockDelegate = {
        bindTools: vi.fn().mockReturnValue(mockModel)
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(LLM.prototype, 'getDelegate').mockReturnValue(mockDelegate as any)

      const result = await runRoutineCreatorInteractive('create task for daily check', {
        interaction,
        baseDir: tmpDir
      })

      expect(result).toBe(true)
      expect(loadRoutine('deferred-draft', tmpDir)).not.toBeNull()
    })

    it('correctly saves agreed routine with unquoted cron cadence across multiple turns', async () => {
      const interaction = new TestInteractionHandler([
        'no brew upgrade step please',
        'yes, save it'
      ])
      let turn = 0
      const mockModel = {
        invoke: vi.fn().mockImplementation(() => {
          turn++
          if (turn === 1) {
            return Promise.resolve({
              content: '```markdown\n---\nid: update_brew\ntitle: Update Brew Packages\ncadence: */5 * * * *\nobjective: Update and upgrade brew packages.\nsteps:\n  - brew update\n  - brew upgrade\n```\nWould you like to save this routine?'
            })
          }
          if (turn === 2) {
            return Promise.resolve({
              content: 'Understood. The final draft ROUTINE.md is:\n\n```markdown\n---\nid: update_brew\ntitle: Update Brew Packages\ncadence: */5 * * * *\nobjective: Update brew packages every 5 minutes.\nsteps:\n  - brew update\n```\n\nWould you like to save this routine?'
            })
          }
          return Promise.resolve({ content: 'Done' })
        })
      }
      const mockDelegate = {
        bindTools: vi.fn().mockReturnValue(mockModel)
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(LLM.prototype, 'getDelegate').mockReturnValue(mockDelegate as any)

      const result = await runRoutineCreatorInteractive('create a task to run brew update every 5 minutes', {
        interaction,
        baseDir: tmpDir
      })

      expect(result).toBe(true)
      const saved = loadRoutine('update_brew', tmpDir)
      expect(saved).not.toBeNull()
      expect(saved).toContain('id: update_brew')
      expect(saved).toContain('title: Update Brew Packages')
      expect(saved).toContain('*/5 * * * *')
      expect(saved).toContain('brew update')
      expect(saved).not.toContain('brew upgrade')
      expect(saved).not.toContain('recurring-routine')
      expect(saved).not.toContain('Execute scheduled routine command.')
    })

    it('synthesizes fallback routine when user confirms without assistant draft', async () => {
      const interaction = new TestInteractionHandler(['yes please'])
      const mockModel = {
        invoke: vi.fn().mockResolvedValue({
          content: 'I will help you create a routine.'
        })
      }
      const mockDelegate = {
        bindTools: vi.fn().mockReturnValue(mockModel)
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(LLM.prototype, 'getDelegate').mockReturnValue(mockDelegate as any)

      const result = await runRoutineCreatorInteractive('echo "hello" (id: explicit-routine-id) cron "0 9 * * 1-5"', {
        interaction,
        baseDir: tmpDir
      })

      expect(result).toBe(true)
      const routine = loadRoutine('explicit-routine-id', tmpDir)
      expect(routine).not.toBeNull()
      expect(routine).toContain('0 9 * * 1-5')
    })

    it('closes local interaction handler when interaction option is omitted', async () => {
      const mockModel = {
        invoke: vi.fn().mockResolvedValue({
          content: '',
          tool_calls: [
            {
              name: 'save_routine',
              args: { id: 'local-close-routine', content: '# Local Routine\n' }
            }
          ]
        })
      }
      const mockDelegate = {
        bindTools: vi.fn().mockReturnValue(mockModel)
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(LLM.prototype, 'getDelegate').mockReturnValue(mockDelegate as any)

      const result = await runRoutineCreatorInteractive('create local routine', {
        baseDir: tmpDir
      })

      expect(result).toBe(true)
      expect(loadRoutine('local-close-routine', tmpDir)).not.toBeNull()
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
    }, TEST_TIMEOUT)
  })
})
