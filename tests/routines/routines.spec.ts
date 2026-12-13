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
  formatRoutineDefinition,
  parseRoutineMarkdown,
  parseRoutineFrontmatter,
  parseRoutineFallback,
  extractRoutineDefinition,
  isTemplatePlaceholder
} from '../../src/routines/format'
import {
  saveRoutine,
  loadRoutine,
  listRoutines,
  getRoutineFilePath
} from '../../src/routines/storage'
import { isRoutineCreationIntent } from '../../src/routines/prompts'
import { RoutineDefinition } from '../../src/routines/types'

describe('routines', () => {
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

  it('formats routine using executionSteps fallback and handles missing cadence', () => {
    const routine = {
      id: 'custom-exec',
      title: 'Custom Execution',
      cadence: '',
      objective: 'Run custom execution',
      executionSteps: ['run task 1', 'run task 2']
    } as unknown as RoutineDefinition

    const formatted = formatRoutineDefinition(routine)
    expect(formatted).toContain('id: custom-exec')
    expect(formatted).toContain('- run task 1')
    expect(formatted).toContain('- run task 2')
  })

  it('isTemplatePlaceholder checks strings for template placeholders correctly', () => {
    expect(isTemplatePlaceholder(undefined)).toBe(true)
    expect(isTemplatePlaceholder('')).toBe(true)
    expect(isTemplatePlaceholder('<kebab-id>')).toBe(true)
    expect(isTemplatePlaceholder('<DESCRIPTIVE_TITLE>')).toBe(true)
    expect(isTemplatePlaceholder('Daily Morning Briefing')).toBe(false)
    expect(isTemplatePlaceholder('daily-backup')).toBe(false)
  })

  it('parseRoutineFrontmatter validates frontmatter and rejects invalid or placeholder fields', () => {
    // Empty or null
    expect(parseRoutineMarkdown('')).toBeNull()

    // Invalid YAML
    expect(parseRoutineMarkdown('---\n{ not: valid: yaml }\n---')).toBeNull()

    // Non-object YAML (e.g. array or primitive)
    expect(parseRoutineMarkdown('---\n- list item 1\n- list item 2\n---')).toBeNull()

    // Missing or placeholder title
    expect(parseRoutineMarkdown('---\nid: my-task\ncadence: 0 * * * *\nobjective: test\n---')).toBeNull()
    expect(parseRoutineMarkdown('---\nid: my-task\ntitle: <Title>\ncadence: 0 * * * *\nobjective: test\n---')).toBeNull()

    // Placeholder id
    expect(parseRoutineMarkdown('---\nid: <id>\ntitle: My Task\ncadence: 0 * * * *\nobjective: test\n---')).toBeNull()

    // Missing or placeholder cadence
    expect(parseRoutineMarkdown('---\nid: my-task\ntitle: My Task\nobjective: test\n---')).toBeNull()
    expect(parseRoutineMarkdown('---\nid: my-task\ntitle: My Task\ncadence: <cron>\nobjective: test\n---')).toBeNull()

    // Missing or placeholder objective
    expect(parseRoutineMarkdown('---\nid: my-task\ntitle: My Task\ncadence: 0 * * * *\n---')).toBeNull()
    expect(parseRoutineMarkdown('---\nid: my-task\ntitle: My Task\ncadence: 0 * * * *\nobjective: <objective>\n---')).toBeNull()

    // Auto-generates id from title if id is omitted
    const autoId = parseRoutineMarkdown('---\ntitle: Sync User Data!\ncadence: 0 4 * * *\nobjective: Sync data\n---')
    expect(autoId?.id).toBe('sync-user-data')

    // Omitted steps defaults to empty array
    const parsedNoSteps = parseRoutineMarkdown('---\nid: no-steps\ntitle: No Steps\ncadence: 0 0 * * *\nobjective: test\n---')
    expect(parsedNoSteps?.steps).toEqual([])

    const formattedNoSteps = formatRoutineDefinition({
      id: 'no-steps',
      title: 'No Steps',
      cadence: '0 0 * * *',
      objective: 'No steps objective',
      steps: undefined as unknown as string[]
    })
    expect(formattedNoSteps).toContain('steps: []')

    // executionSteps fallback as string
    const execStepString = parseRoutineMarkdown(`---
id: exec-step-str
title: Exec Step String
cadence: 0 0 * * *
objective: Test
executionSteps: "npm test"
---`)
    expect(execStepString?.steps).toEqual(['npm test'])

    // Non-string, non-array steps (e.g. number or empty)
    const numberSteps = parseRoutineMarkdown(`---
id: number-steps
title: Number Steps
cadence: 0 0 * * *
objective: Test
steps: 123
---`)
    expect(numberSteps?.steps).toEqual([])

    // Single string steps handling and filters placeholders / ellipses
    const singleStep = parseRoutineMarkdown(`---
id: single-step
title: Single Step
cadence: 0 0 * * *
objective: Single step
steps: "curl http://localhost/test"
---`)
    expect(singleStep?.steps).toEqual(['curl http://localhost/test'])

    // Filters out '...' and placeholders from steps array and handles object steps
    const filteredSteps = parseRoutineMarkdown(`---
id: filtered-steps
title: Filtered Steps
cadence: 0 0 * * *
objective: Test filter
steps:
  - "valid command"
  - run: echo sub
  - "..."
  - "<placeholder-step>"
  - ""
---`)
    expect(filteredSteps?.steps).toEqual(['valid command', 'run: echo sub'])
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

  it('extracts routine definition with unquoted cron cadence starting with asterisk', () => {
    const llmOutput = `Understood. The final draft ROUTINE.md is:

\`\`\`markdown
---
id: update_brew
title: Update Brew Packages
cadence: */5 * * * *
objective: Update brew packages every 5 minutes.
steps:
  - brew update
\`\`\`

Would you like to save this routine?`

    const extracted = extractRoutineDefinition(llmOutput)
    expect(extracted).not.toBeNull()
    expect(extracted?.id).toBe('update_brew')
    expect(extracted?.content).toContain('id: update_brew')
    expect(extracted?.content).toContain('title: Update Brew Packages')
    expect(extracted?.content).toContain('*/5 * * * *')
    expect(extracted?.content).toContain('brew update')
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

  it('extracts routine definition from raw text and returns null for invalid text', () => {
    expect(extractRoutineDefinition('')).toBeNull()
    expect(extractRoutineDefinition('Just random conversational text without routine definitions.')).toBeNull()

    // Conversational text with markdown bold bullet points does not trigger YAML warnings and returns null
    const conversationalBullets = `Hal: Sure, I'll create a recurring routine for updating Brew packages. Let's start by defining the routine details:

- **ID**: \`update_brew\`
- **Title**: \`Brew Update & Upgrade Routine\`
- **Cadence**: \`*/5 * * * *\` (Every 5 minutes)
- **Objective**: \`Ensure brew packages are up to date\`

Now, let's draft the ROUTINE.md file with these details. Ready to proceed?`
    const warningSpy = vi.spyOn(process, 'emitWarning')
    expect(extractRoutineDefinition(conversationalBullets)).toBeNull()
    expect(parseRoutineFrontmatter(conversationalBullets)).toBeNull()
    expect(warningSpy).not.toHaveBeenCalled()
    warningSpy.mockRestore()

    // Test parseRoutineFallback directly with step list
    const fallbackText = `
title: "Fallback Task"
id: 'fallback-task'
cadence: '*/10 * * * *'
objective: "Fallback Objective"
steps:
  - 'echo step 1'
  - "echo step 2"
  - 
`
    const fallbackParsed = parseRoutineFallback(fallbackText)
    expect(fallbackParsed?.id).toBe('fallback-task')
    expect(fallbackParsed?.title).toBe('Fallback Task')
    expect(fallbackParsed?.steps).toEqual(['echo step 1', 'echo step 2'])
    expect(parseRoutineFallback('no match here')).toBeNull()

    // Plain text frontmatter without code fence
    const rawFm = `---
id: raw-task
title: Raw Task
cadence: 0 1 * * *
objective: Perform raw task
steps:
  - run raw
---`
    const extractedRaw = extractRoutineDefinition(rawFm)
    expect(extractedRaw?.id).toBe('raw-task')

    // Direct YAML without code fence or frontmatter markers
    const directYaml = `id: direct-task
title: Direct Task
cadence: 0 1 * * *
objective: Perform direct task
steps:
  - run direct`
    const extractedDirect = extractRoutineDefinition(directYaml)
    expect(extractedDirect?.id).toBe('direct-task')

    // Unclosed frontmatter without closing delimiter
    const unclosedFm = `---
id: unclosed-task
title: Unclosed Task
cadence: 0 1 * * *
objective: Perform unclosed task
steps:
  - run unclosed`
    const extractedUnclosed = extractRoutineDefinition(unclosedFm)
    expect(extractedUnclosed?.id).toBe('unclosed-task')

    // Direct YAML with executionSteps and quotes
    const yamlStepsOnly = `title: Yaml Steps Only
cadence: 0 5 * * *
objective: Run yaml steps
executionSteps:
  - "echo step 1"
  - 'echo step 2'
  - ""`
    const extractedYamlSteps = extractRoutineDefinition(yamlStepsOnly)
    expect(extractedYamlSteps?.content).toContain('title: Yaml Steps Only')
    expect(extractedYamlSteps?.content).toContain('echo step 1')

    // Code block with placeholder title is rejected
    const placeholderCodeBlock = `\`\`\`markdown
---
id: test-task
title: <TITLE_PLACEHOLDER>
cadence: 0 1 * * *
objective: Test
steps:
  - step
---
\`\`\``
    expect(extractRoutineDefinition(placeholderCodeBlock)).toBeNull()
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
    const { setHalDir } = await import('../../src/config')
    const { getRoutineTools } = await import('../../src/tools/routines')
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
    const { getRoutineTools } = await import('../../src/tools/routines')
    const { getTools } = await import('../../src/tools/index')
    const { MemoryManager } = await import('../../src/brain/memory')
    const { SkillManager } = await import('../../src/skills')
    const { ShellHistory } = await import('../../src/shell/history')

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
    const { Brain } = await import('../../src/brain')
    const { setHalDir } = await import('../../src/config')
    setHalDir(tmpDir)

    const brain = new Brain({ autonomous: true })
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


