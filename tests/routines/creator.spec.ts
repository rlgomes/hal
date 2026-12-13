import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  vi
} from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {
  HumanMessage,
  AIMessage
} from '@langchain/core/messages'
import {
  synthesizeRoutineFromConversation,
  runRoutineCreatorInteractive,
  extractSaveTag,
  extractCancelTag,
  isConfirmationInput,
  isExitInput
} from '../../src/routines/creator'
import {
  loadRoutine,
  listRoutines
} from '../../src/routines/storage'
import { setHalDir } from '../../src/config'
import {
  InteractionHandler,
  ConsoleInteractionHandler
} from '../../src/interaction'
import { Brain } from '../../src/brain'
import { LLM } from '../../src/llm'
import { TEST_TIMEOUT } from '../util'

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

    const multiStepEcho = synthesizeRoutineFromConversation([], 'run `curl http://example.com` and echo "done" every 5 minutes')
    expect(multiStepEcho?.steps).toEqual(['curl http://example.com', 'echo "done"'])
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
    expect(isConfirmationInput('')).toBe(false)
    expect(isConfirmationInput('yes')).toBe(true)
    expect(isConfirmationInput('y')).toBe(true)
    expect(isConfirmationInput('save it')).toBe(true)
    expect(isConfirmationInput('looks good')).toBe(true)
    expect(isConfirmationInput('yes, save it')).toBe(true)
    expect(isConfirmationInput('looks good, save it')).toBe(true)
    expect(isConfirmationInput('please save')).toBe(true)
    expect(isConfirmationInput('ok')).toBe(true)
    expect(isConfirmationInput('sure')).toBe(true)
    expect(isConfirmationInput('no, change the schedule')).toBe(false)
    expect(isConfirmationInput("don't save it")).toBe(false)
    expect(isConfirmationInput('brew update && brew upgrade -y')).toBe(false)
    expect(isConfirmationInput('brew upgrade -y')).toBe(false)
    expect(isConfirmationInput('save output to file.txt')).toBe(false)
  })

  it('synthesizes routine from interactive user steps and AI details', () => {
    const messages = [
      new HumanMessage('lets create a routine to brew update and brew upgrade every 4 hours'),
      new AIMessage('Sure, I will help you create a recurring routine for updating and upgrading your system. Let\'s start by defining the routine details:\n\n- **ID**: `routine-brew-update-upgrade`\n- **Objective**: "Update and upgrade the system"'),
      new HumanMessage('brew update && brew upgrade -y')
    ]
    const synthesized = synthesizeRoutineFromConversation(messages, 'lets create a routine to brew update and brew upgrade every 4 hours')
    expect(synthesized).not.toBeNull()
    expect(synthesized?.id).toBe('routine-brew-update-upgrade')
    expect(synthesized?.objective).toBe('Update and upgrade the system')
    expect(synthesized?.cadence).toContain('0 */4 * * *')
    expect(synthesized?.steps).toEqual(['brew update', 'brew upgrade -y'])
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

  it('does not treat commands with flags like -y as confirmation and saves routine with provided steps', async () => {
    const interaction = new TestInteractionHandler([
      'brew update && brew upgrade -y',
      'yes, save it'
    ])

    const result = await runRoutineCreatorInteractive(
      'lets create a routine to brew update and brew upgrade every 4 hours',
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
    expect(routine).not.toContain('Execute scheduled routine command.')
  }, TEST_TIMEOUT)

  it('corrects drafted cadence when model hallucinates 4th minute instead of 4 hours', async () => {
    const invokeMock = vi.fn().mockResolvedValueOnce({
      content: '```markdown\n---\nid: brew-update-upgrade\ntitle: Brew Update Upgrade\ncadence: "4 * * * *"\nobjective: Update and upgrade brew packages\nsteps:\n  - brew update && brew upgrade -y\n---\n```\nWould you like to save this routine?'
    })

    vi.spyOn(LLM.prototype, 'getDelegate').mockReturnValue({
      bindTools: () => ({ invoke: invokeMock })
    } as unknown as ReturnType<LLM['getDelegate']>)

    const interaction = new TestInteractionHandler(['yes, save it'])
    const result = await runRoutineCreatorInteractive(
      'lets create a routine to run "brew update && brew upgrade -y" every 4 hours',
      {
        interaction,
        baseDir: tmpDir
      }
    )

    expect(result).toBe(true)
    const content = loadRoutine('brew-update-upgrade', tmpDir)
    expect(content).not.toBeNull()
    expect(content).toContain('0 */4 * * *')
    expect(content).not.toContain('4 * * * *')
  })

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

  it('handles array content, tool_calls (cancel_routine and save_routine), save/cancel tags, and fallback synthesis', async () => {
    // 1. Array content + cancel_routine tool_call with default interaction cleanup
    const closeSpy = vi.spyOn(ConsoleInteractionHandler.prototype, 'close').mockImplementation(() => {})
    vi.spyOn(ConsoleInteractionHandler.prototype, 'writeLine').mockImplementation(() => {})
    vi.spyOn(ConsoleInteractionHandler.prototype, 'startProgress').mockImplementation(() => {})
    vi.spyOn(ConsoleInteractionHandler.prototype, 'stopProgress').mockImplementation(() => {})

    const invokeMock = vi.fn()
      .mockResolvedValueOnce({
        content: ['Part 1 ', { text: 'Part 2' }, {}],
        tool_calls: [{ name: 'cancel_routine', args: {} }]
      })
      .mockResolvedValueOnce({
        content: 'Saving via tool',
        tool_calls: [{ name: 'save_routine', args: { id: 'wrong-id', content: '# Tool Saved' } }]
      })
      .mockResolvedValueOnce({
        content: '<<<SAVE_ROUTINE>>>\n{"id": "wrong-tag-id", "content": "# Tag Saved"}\n<<<END_SAVE_ROUTINE>>>'
      })
      .mockResolvedValueOnce({
        content: 'Aborted <<<CANCEL_ROUTINE>>>'
      })
      .mockResolvedValueOnce({
        content: '```markdown\n---\nid: draft-old-id\ntitle: Draft Routine\ncadence: `0 0 * * *` (Midnight)\nobjective: Test overrides\nsteps:\n  - echo hi\n---\n```'
      })
      .mockResolvedValueOnce({
        content: 'What would you like to confirm?'
      })

    vi.spyOn(LLM.prototype, 'getDelegate').mockReturnValue({
      bindTools: () => ({ invoke: invokeMock })
    } as unknown as ReturnType<LLM['getDelegate']>)

    const cancelToolRes = await runRoutineCreatorInteractive('test prompt', { baseDir: tmpDir })
    expect(cancelToolRes).toBe(false)
    expect(closeSpy).toHaveBeenCalled()

    // 2. save_routine tool_call with explicit (id: ...) override
    const interaction2 = new TestInteractionHandler([])
    const saveToolRes = await runRoutineCreatorInteractive('create task (id: explicit-tool-id)', {
      interaction: interaction2,
      baseDir: tmpDir
    })
    expect(saveToolRes).toBe(true)
    expect(loadRoutine('explicit-tool-id', tmpDir)).toBe('# Tool Saved\n')

    // 3. <<<SAVE_ROUTINE>>> tag with explicit (id: ...) override
    const interaction3 = new TestInteractionHandler([])
    const saveTagRes = await runRoutineCreatorInteractive('create task (id: explicit-tag-id)', {
      interaction: interaction3,
      baseDir: tmpDir
    })
    expect(saveTagRes).toBe(true)
    expect(loadRoutine('explicit-tag-id', tmpDir)).toBe('# Tag Saved\n')

    // 4. <<<CANCEL_ROUTINE>>> tag in response text
    const interaction4 = new TestInteractionHandler([])
    const cancelTagRes = await runRoutineCreatorInteractive('create task', {
      interaction: interaction4,
      baseDir: tmpDir
    })
    expect(cancelTagRes).toBe(false)

    // 5. Drafted routine with explicitId and explicitCron overrides
    const interaction5 = new TestInteractionHandler(['yes'])
    const draftOverrideRes = await runRoutineCreatorInteractive('create task (id: overridden-draft-id) cron "0 9 * * 1-5"', {
      interaction: interaction5,
      baseDir: tmpDir
    })
    expect(draftOverrideRes).toBe(true)
    const overriddenDraft = loadRoutine('overridden-draft-id', tmpDir)
    expect(overriddenDraft).toContain('0 9 * * 1-5')

    // 6. Confirmation fallback synthesis when LLM did not output a draft markdown block
    const interaction6 = new TestInteractionHandler(['yes'])
    const fallbackSynthRes = await runRoutineCreatorInteractive('run `echo hello` (id: synth-fallback-id) cron "0 6 * * *"', {
      interaction: interaction6,
      baseDir: tmpDir
    })
    expect(fallbackSynthRes).toBe(true)
    const synthSaved = loadRoutine('synth-fallback-id', tmpDir)
    expect(synthSaved).toContain('0 6 * * *')
  })

  it('prints input prompts / messages when debug option is enabled', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const interaction = new TestInteractionHandler(['exit'])
    await runRoutineCreatorInteractive('test routine debug prompt', {
      interaction,
      debug: true,
      baseDir: tmpDir
    })
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('--- DEBUG: Sending Messages to LLM ---'))
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('[Message 0 - SystemMessage]:'))
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('[Message 1 - HumanMessage]:'))
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('test routine debug prompt'))
    logSpy.mockRestore()
  })
})
