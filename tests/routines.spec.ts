import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { formatRoutineDefinition, parseRoutineMarkdown, extractRoutineDefinition } from '../src/routines/format'
import { saveRoutine, loadRoutine, listRoutines, getRoutineFilePath } from '../src/routines/storage'
import { isRoutineCreationIntent } from '../src/routines/prompts'
import { RoutineDefinition } from '../src/routines/types'

describe('Routine Specification, Formatting & Storage', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-routines-test-'))
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('formats and parses the exact user Routine specification', () => {
    const routine: RoutineDefinition = {
      id: 'routine-morning-brief',
      title: 'Daily Morning Briefing',
      cadence: '`0 7 * * *` (Daily at 07:00 local time)',
      objective: "Summarize today's calendar events and local weather forecast.",
      steps: [
        'Fetch current weather and afternoon forecast.',
        'Parse calendar entries for the current date.',
        'Format into a concise, 5-bullet summary.'
      ]
    }

    const formatted = formatRoutineDefinition(routine)
    const expected = `---
id: routine-morning-brief
title: Daily Morning Briefing
cadence: 0 7 * * * (Daily at 07:00 local time)
objective: Summarize today's calendar events and local weather forecast.
steps:
  - Fetch current weather and afternoon forecast.
  - Parse calendar entries for the current date.
  - Format into a concise, 5-bullet summary.
---
`
    expect(formatted).toBe(expected)

    const parsed = parseRoutineMarkdown(formatted)
    expect(parsed).not.toBeNull()
    expect(parsed?.id).toBe('routine-morning-brief')
    expect(parsed?.title).toBe('Daily Morning Briefing')
    expect(parsed?.cadence).toBe('0 7 * * * (Daily at 07:00 local time)')
    expect(parsed?.objective).toBe("Summarize today's calendar events and local weather forecast.")
    expect(parsed?.steps).toEqual([
      'Fetch current weather and afternoon forecast.',
      'Parse calendar entries for the current date.',
      'Format into a concise, 5-bullet summary.'
    ])
  })

  it('extracts routine definition from LLM markdown code blocks without closing frontmatter delimiter', () => {
    const llmOutput = `Sure, let's create a recurring routine for updating and upgrading your Homebrew packages. Here's the draft ROUTINE.md:

\`\`\`markdown
---
id: update_brew
title: Update and Upgrade Homebrew Packages
cadence: 0 28 4 * 1-5
objective: Update and upgrade all Homebrew packages every 4 hours.
steps:
  - brew update
  - brew upgrade
\`\`\`

Would you like to save this routine?`

    const extracted = extractRoutineDefinition(llmOutput)
    expect(extracted).not.toBeNull()
    expect(extracted?.id).toBe('update_brew')
    expect(extracted?.content).toContain('id: update_brew')
    expect(extracted?.content).toContain('title: Update and Upgrade Homebrew Packages')
    expect(extracted?.content).toContain('cadence: 0 28 4 * 1-5')
    expect(extracted?.content).toContain('brew update')
    expect(extracted?.content).toContain('brew upgrade')
  })

  it('extracts routine definition from pure YAML code blocks without frontmatter delimiters', () => {
    const yamlOutput = `Here is your routine:

\`\`\`yaml
id: backup-db
title: Database Backup
cadence: 0 2 * * *
objective: Backup DB daily
steps:
  - pg_dump
\`\`\``

    const extracted = extractRoutineDefinition(yamlOutput)
    expect(extracted).not.toBeNull()
    expect(extracted?.id).toBe('backup-db')
    expect(extracted?.content).toContain('id: backup-db')
    expect(extracted?.content).toContain('pg_dump')
  })

  it('saves and loads routine from disk at ~/.hal/routines/<id>/ROUTINE.md', () => {
    const routineId = 'routine-morning-brief'
    const content = `---
id: routine-morning-brief
title: Daily Morning Briefing
cadence: "\`0 7 * * *\` (Daily at 07:00 local time)"
objective: Summarize today's calendar events and local weather forecast.
steps:
  - Fetch current weather and afternoon forecast.
---
`

    const savedPath = saveRoutine(routineId, content, tmpDir)
    expect(savedPath).toBe(getRoutineFilePath(routineId, tmpDir))
    expect(savedPath).toBe(path.join(tmpDir, 'routines', routineId, 'ROUTINE.md'))
    expect(fs.existsSync(savedPath)).toBe(true)

    const loaded = loadRoutine(routineId, tmpDir)
    expect(loaded?.trim()).toBe(content.trim())

    const routines = listRoutines(tmpDir)
    expect(routines).toEqual([routineId])
  })

  it('identifies routine and task creation intent from various user prompts', () => {
    expect(isRoutineCreationIntent('create a routine to monitor endpoint health')).toBe(true)
    expect(isRoutineCreationIntent('lets create a routine')).toBe(true)
    expect(isRoutineCreationIntent('create a task to monitor endpoint health')).toBe(true)
    expect(isRoutineCreationIntent('lets create a task')).toBe(true)
    expect(isRoutineCreationIntent('hel lets create a task')).toBe(true)
    expect(isRoutineCreationIntent('hal lets create a routine')).toBe(true)
    expect(isRoutineCreationIntent('create a job to check database backup')).toBe(true)
    expect(isRoutineCreationIntent('new routine for daily report')).toBe(true)
    expect(isRoutineCreationIntent('schedule a routine every day')).toBe(true)
    expect(isRoutineCreationIntent('prompt it to create a routine')).toBe(true)
    expect(isRoutineCreationIntent('routine create daily-check')).toBe(true)
    expect(isRoutineCreationIntent('what is the current time?')).toBe(false)
    expect(isRoutineCreationIntent('list the files in /tmp')).toBe(false)
  })

  it('lists and inspects configured routines using list_routines and get_routine tools', async () => {
    const { setHalDir } = await import('../src/config')
    const { getRoutineTools } = await import('../src/tools/routines')
    setHalDir(tmpDir)

    const tools = getRoutineTools()
    const listTool = tools.find(t => t.name === 'list_routines')!
    const getTool = tools.find(t => t.name === 'get_routine')!

    expect(listTool).toBeDefined()
    expect(getTool).toBeDefined()

    // 1. When no routines configured
    const emptyResult = await listTool.invoke({})
    expect(emptyResult).toContain('No recurring routines')

    // 2. Save a routine
    const routineId = 'daily-backup'
    const routineContent = `---
id: daily-backup
title: Daily Database Backup
cadence: "\`0 2 * * *\` (Daily at 02:00 UTC)"
objective: Perform daily database backup to S3.
steps:
  - Dump postgres database.
  - Upload compressed dump to S3 bucket.
---
`
    saveRoutine(routineId, routineContent, tmpDir)

    // Also write a mock state file
    const statePath = path.join(tmpDir, 'routines', routineId, 'state.json')
    fs.writeFileSync(statePath, JSON.stringify({ last_run: '2026-09-18T02:00:00Z', status: 'success' }))

    // 3. List routines
    const listResult = await listTool.invoke({})
    const parsedList = JSON.parse(listResult)
    expect(Array.isArray(parsedList)).toBe(true)
    expect(parsedList.length).toBe(1)
    expect(parsedList[0].id).toBe('daily-backup')
    expect(parsedList[0].title).toBe('Daily Database Backup')
    expect(parsedList[0].cadence).toContain('0 2 * * *')
    expect(parsedList[0].state).toEqual({ last_run: '2026-09-18T02:00:00Z', status: 'success' })

    // 4. Get specific routine
    const getResult = await getTool.invoke({ id: 'daily-backup' })
    const parsedRoutine = JSON.parse(getResult)
    expect(parsedRoutine.id).toBe('daily-backup')
    expect(parsedRoutine.title).toBe('Daily Database Backup')
    expect(parsedRoutine.objective).toContain('Perform daily database backup to S3.')
    expect(parsedRoutine.steps).toEqual([
      'Dump postgres database.',
      'Upload compressed dump to S3 bucket.'
    ])
    expect(parsedRoutine.state).toEqual({ last_run: '2026-09-18T02:00:00Z', status: 'success' })

    // 5. Get non-existent routine
    const notFoundResult = await getTool.invoke({ id: 'non-existent' })
    expect(notFoundResult).toContain('not found')
  })

  it('excludes create_routine and save_routine tools when autonomous mode is enabled', async () => {
    const { getRoutineTools } = await import('../src/tools/routines')
    const { getTools } = await import('../src/tools/index')
    const { MemoryManager } = await import('../src/memory')
    const { SkillManager } = await import('../src/skills')
    const { ShellHistory } = await import('../src/history')

    // Autonomous routine tools
    const routineTools = getRoutineTools({ autonomous: true })
    const routineToolNames = routineTools.map(t => t.name)
    expect(routineToolNames).toContain('list_routines')
    expect(routineToolNames).toContain('get_routine')
    expect(routineToolNames).not.toContain('create_routine')
    expect(routineToolNames).not.toContain('save_routine')

    // Full tools with autonomous: true
    const memoryManager = new MemoryManager(path.join(tmpDir, 'memory.json'))
    const skillManager = new SkillManager(path.join(tmpDir, 'skills'))
    const shellHistory = new ShellHistory()

    const allAutonomousTools = getTools({
      memoryManager,
      skillManager,
      shellHistory,
      autonomous: true
    })
    const allToolNames = allAutonomousTools.map(t => t.name)
    expect(allToolNames).not.toContain('create_routine')
    expect(allToolNames).not.toContain('save_routine')
    expect(allToolNames).toContain('list_routines')
    expect(allToolNames).toContain('get_routine')
  })

  it('does not trigger routine creation path in Brain when autonomous mode is true', async () => {
    const { Brain } = await import('../src/brain')
    const { setHalDir } = await import('../src/config')
    setHalDir(tmpDir)

    const brain = new Brain({ autonomous: true })
    const mockLlm = {
      preload: vi.fn().mockResolvedValue(undefined),
      getSystemPrompt: vi.fn().mockReturnValue(''),
      provider: 'ollama',
      getDelegate: vi.fn().mockReturnValue({
        bindTools: vi.fn().mockReturnValue({
          stream: vi.fn().mockImplementation(async function* () {
            yield { content: 'Task finished successfully.' }
          })
        })
      })
    }
    ;(brain as unknown as { llm: unknown }).llm = mockLlm

    const responses: Array<{ type: string; value?: string }> = []
    for await (const response of brain.think('create a routine to backup data')) {
      responses.push(response as { type: string; value?: string })
    }

    const errorResponses = responses.filter(r => r.type === 'error')
    expect(errorResponses).toHaveLength(0)
    const contentResponses = responses.filter(r => r.type === 'content')
    expect(contentResponses.some(r => r.value?.includes('Routine created'))).toBe(false)
    expect(contentResponses.some(r => r.value?.includes('Interactive'))).toBe(false)
  })
})


