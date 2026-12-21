import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach
} from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { getRoutineTools } from '../../src/tools/routines'
import { setHalDir } from '../../src/config'
import * as creatorModule from '../../src/routines/creator'
import * as storageModule from '../../src/routines/storage'
const { saveRoutine } = storageModule

let tmpDir: string

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-tools-routines-'))
  setHalDir(tmpDir)
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('create & save', () => {
  it('create_routine invokes runRoutineCreatorInteractive with formatted parts and handles success/failure', async () => {
    const runCreatorSpy = vi.spyOn(creatorModule, 'runRoutineCreatorInteractive')
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)

    const tools = getRoutineTools()
    const createTool = tools.find(t => t.name === 'create_routine')!
    expect(createTool).toBeDefined()

    // 1. Success case with all parameters provided
    const successResult = await createTool.invoke({
      prompt: 'Check server uptime',
      id: 'server-uptime',
      title: 'Server Uptime Monitor',
      cadence: '0 * * * *',
      objective: 'Ping web endpoint'
    })

    expect(runCreatorSpy).toHaveBeenCalledWith(
      'Check server uptime, id: server-uptime, title: Server Uptime Monitor, cadence: 0 * * * *, objective: Ping web endpoint',
      expect.any(Object)
    )
    expect(successResult).toBe('Routine created and saved successfully.')

    // 2. Failure / cancelled case with no parameters
    const failResult = await createTool.invoke({})
    expect(runCreatorSpy).toHaveBeenCalledWith('', expect.any(Object))
    expect(failResult).toBe('Routine creation was cancelled.')
  })

  it('save_routine saves the file to disk and returns the saved file path', async () => {
    const tools = getRoutineTools()
    const saveTool = tools.find(t => t.name === 'save_routine')!
    expect(saveTool).toBeDefined()

    const content = `---
id: test-routine
title: Test Routine
cadence: 0 12 * * *
objective: Test saving routine
steps:
- echo test
---
`
    const result = await saveTool.invoke({
      id: 'test-routine',
      content
    })
    expect(result).toContain('Routine successfully saved')

    const deniedSave = getRoutineTools({
      interaction: {
        ask: async () => null,
        confirm: async () => false,
        write: () => {},
        writeLine: () => {}
      }
    }).find(t => t.name === 'save_routine')!
    expect(await deniedSave.invoke({ id: 'test-routine', content })).toContain('Cancelled')

    const expectedPath = path.join(tmpDir, 'routines', 'test-routine', 'ROUTINE.md')
    expect(result).toBe(`Routine successfully saved to ${expectedPath}`)
    expect(fs.existsSync(expectedPath)).toBe(true)
    expect(fs.readFileSync(expectedPath, 'utf8')).toBe(content)

    const cancelTool = tools.find(t => t.name === 'cancel_routine')!
    expect(await cancelTool.invoke({})).toBe('Routine creation cancelled.')
  })
})

describe('list & get (normal)', () => {
  it('returns friendly message when no routines are configured', async () => {
    const tools = getRoutineTools()
    const listTool = tools.find(t => t.name === 'list_routines')!
    const result = await listTool.invoke({})
    expect(result).toBe('No recurring routines are currently configured.')
  })

  it('handles missing routine file or unparseable routine definition in list_routines', async () => {
    // Create corrupted ROUTINE.md
    const corruptDir = path.join(tmpDir, 'routines', 'corrupt-file')
    fs.mkdirSync(corruptDir, { recursive: true })
    fs.writeFileSync(path.join(corruptDir, 'ROUTINE.md'), 'not-valid-frontmatter')

    // Create valid routine to mock loadRoutine returning null
    const missingDir = path.join(tmpDir, 'routines', 'missing-file')
    fs.mkdirSync(missingDir, { recursive: true })
    fs.writeFileSync(path.join(missingDir, 'ROUTINE.md'), 'temp')

    vi.spyOn(storageModule, 'loadRoutine').mockImplementation((id: string) => {
      if (id === 'missing-file') return null
      if (id === 'corrupt-file') return 'not-valid-frontmatter'
      return null
    })

    const tools = getRoutineTools()
    const listTool = tools.find(t => t.name === 'list_routines')!
    const result = await listTool.invoke({})
    const parsed = JSON.parse(result)

    expect(parsed).toEqual(
      expect.arrayContaining([
        { id: 'missing-file', status: 'File not found' },
        { id: 'corrupt-file', status: 'Unparseable definition' }
      ])
    )
  })

  it('reads routine state including corrupted state.json', async () => {
    const routineId = 'health-check'
    const content = `---
id: health-check
title: Health Check
cadence: 0 * * * *
objective: Check endpoint
steps:
- curl http://localhost/health
---
`
    saveRoutine(routineId, content, tmpDir)

    // Valid state.json
    const statePath = path.join(tmpDir, 'routines', routineId, 'state.json')
    fs.writeFileSync(statePath, JSON.stringify({ lastStatus: 'OK' }))

    const tools = getRoutineTools()
    const listTool = tools.find(t => t.name === 'list_routines')!
    const getTool = tools.find(t => t.name === 'get_routine')!

    const listResult = JSON.parse(await listTool.invoke({}))
    expect(listResult[0].state).toEqual({ lastStatus: 'OK' })

    const getResult = JSON.parse(await getTool.invoke({ id: routineId }))
    expect(getResult.state).toEqual({ lastStatus: 'OK' })

    // Corrupted state.json returns null state
    fs.writeFileSync(statePath, 'invalid json')
    const getCorruptedState = JSON.parse(await getTool.invoke({ id: routineId }))
    expect(getCorruptedState.state).toBeNull()

    // Missing state file returns null state
    fs.unlinkSync(statePath)
    const getMissingState = JSON.parse(await getTool.invoke({ id: routineId }))
    expect(getMissingState.state).toBeNull()
  })

  it('get_routine returns not found message for non-existent routine', async () => {
    const tools = getRoutineTools()
    const getTool = tools.find(t => t.name === 'get_routine')!
    const result = await getTool.invoke({ id: 'does-not-exist' })
    expect(result).toBe("Routine with id 'does-not-exist' not found.")
  })

  it('get_routine returns raw content when routine definition is unparseable', async () => {
    const corruptDir = path.join(tmpDir, 'routines', 'corrupt-routine')
    fs.mkdirSync(corruptDir, { recursive: true })
    fs.writeFileSync(path.join(corruptDir, 'ROUTINE.md'), 'Raw unparseable routine notes')

    const tools = getRoutineTools()
    const getTool = tools.find(t => t.name === 'get_routine')!
    const result = await getTool.invoke({ id: 'corrupt-routine' })
    expect(result).toBe('Raw unparseable routine notes')
  })
})

describe('list & get (autonomous)', () => {
  it('handles empty, missing, and unparseable routines in autonomous mode', async () => {
    const tools = getRoutineTools({ autonomous: true })
    const listTool = tools.find(t => t.name === 'list_routines')!
    const getTool = tools.find(t => t.name === 'get_routine')!

    // 1. Empty list
    expect(await listTool.invoke({})).toBe('No recurring routines are currently configured.')

    // 2. Missing file & unparseable definition
    const missingDir = path.join(tmpDir, 'routines', 'missing-auto')
    fs.mkdirSync(missingDir, { recursive: true })
    fs.writeFileSync(path.join(missingDir, 'ROUTINE.md'), 'temp')

    const corruptDir = path.join(tmpDir, 'routines', 'corrupt-auto')
    fs.mkdirSync(corruptDir, { recursive: true })
    fs.writeFileSync(path.join(corruptDir, 'ROUTINE.md'), 'corrupted')

    const validId = 'valid-auto'
    const content = `---
id: valid-auto
title: Valid Auto Routine
cadence: 0 0 * * *
objective: Autonomous task
steps:
- step 1
---
`
    saveRoutine(validId, content, tmpDir)

    vi.spyOn(storageModule, 'loadRoutine').mockImplementation((id: string) => {
      if (id === 'missing-auto') return null
      if (id === 'corrupt-auto') return 'corrupted'
      if (id === 'valid-auto') return content
      return null
    })

    const listResult = JSON.parse(await listTool.invoke({}))
    expect(listResult).toEqual(
      expect.arrayContaining([
        { id: 'missing-auto', status: 'File not found' },
        { id: 'corrupt-auto', status: 'Unparseable definition' }
      ])
    )

    // 3. get_routine not found & unparseable
    expect(await getTool.invoke({ id: 'missing-auto' })).toBe("Routine with id 'missing-auto' not found.")
    expect(await getTool.invoke({ id: 'corrupt-auto' })).toBe('corrupted')

    // 4. get_routine valid routine
    const validResult = JSON.parse(await getTool.invoke({ id: validId }))
    expect(validResult.id).toBe('valid-auto')
    expect(validResult.title).toBe('Valid Auto Routine')
    expect(validResult.state).toBeNull()
  })

  it('clean_routine_logs deletes matching log files or reports none found', async () => {
    const tools = getRoutineTools()
    const cleanTool = tools.find(t => t.name === 'clean_routine_logs')!
    expect(cleanTool).toBeDefined()

    // 1. None found / empty directory
    const emptyResult = await cleanTool.invoke({ id: 'some-routine' })
    expect(emptyResult).toBe("No log files found older than configured retention days for routine 'some-routine'.")

    // 2. Log files exist and get cleaned
    const logDir = path.join(tmpDir, 'logs', 'routines', 'some-routine')
    fs.mkdirSync(logDir, { recursive: true })
    fs.writeFileSync(path.join(logDir, '2020-01-01.log'), 'old log')

    const cleanResult = await cleanTool.invoke({ id: 'some-routine', olderThanDays: 7 })
    expect(cleanResult).toBe("Deleted 1 log file(s) for routine 'some-routine': 2020-01-01.log")

    // 3. Autonomous mode tool works similarly
    const autoTools = getRoutineTools({ autonomous: true })
    const autoCleanTool = autoTools.find(t => t.name === 'clean_routine_logs')!
    expect(autoCleanTool).toBeDefined()
    const autoEmptyResult = await autoCleanTool.invoke({ id: 'some-routine', olderThanDays: 7 })
    expect(autoEmptyResult).toBe("No log files found older than 7 days for routine 'some-routine'.")

    fs.writeFileSync(path.join(logDir, '2020-01-02.log'), 'old log 2')
    const autoCleanResult = await autoCleanTool.invoke({ id: 'some-routine' })
    expect(autoCleanResult).toBe("Deleted 1 log file(s) for routine 'some-routine': 2020-01-02.log")
  })
})

describe('helpers', () => {
  it('resolveStatePath handles null, ~, absolute, and relative paths', async () => {
    const { resolveStatePath } = await import('../../src/tools/routines')

    expect(resolveStatePath('my-routine')).toBeNull()
    expect(resolveStatePath('my-routine', '~/state.json')).toBe(path.join(os.homedir(), 'state.json'))
    expect(resolveStatePath('my-routine', '~')).toBe(os.homedir())
    expect(resolveStatePath('my-routine', '/var/log/state.json')).toBe('/var/log/state.json')
    expect(resolveStatePath('my-routine', 'state.json')).toBe(path.join(tmpDir, 'routines', 'my-routine', 'state.json'))
  })

  it('readRoutineState returns parsed object or null when missing/corrupted', async () => {
    const { readRoutineState } = await import('../../src/tools/routines')

    const customStatePath = path.join(tmpDir, 'custom-state.json')
    fs.writeFileSync(customStatePath, JSON.stringify({ ok: true }))

    expect(readRoutineState('my-routine', customStatePath)).toEqual({ ok: true })
    expect(readRoutineState('my-routine', undefined)).toBeNull()

    fs.writeFileSync(customStatePath, '{ corrupted')
    expect(readRoutineState('my-routine', customStatePath)).toBeNull()
  })
})
