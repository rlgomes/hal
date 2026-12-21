import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import {
  saveRoutine,
  loadRoutine,
  listRoutines,
  getRoutineDir
} from '../routines/storage'
import { parseRoutineMarkdown } from '../routines/format'
import { runRoutineCreatorInteractive } from '../routines/creator'
import { cleanRoutineDailyLogs } from '../routines/scheduler'
import {
  InteractionHandler,
  ConsoleInteractionHandler
} from '../interaction'

export function resolveStatePath(id: string, stateFile?: string): string | null {
  if (!stateFile) return null
  if (stateFile.startsWith('~/') || stateFile === '~') {
    return path.join(os.homedir(), stateFile.slice(2))
  }
  if (path.isAbsolute(stateFile)) {
    return stateFile
  }
  return path.join(getRoutineDir(id), stateFile)
}

export function readRoutineState(id: string, stateFile?: string): Record<string, unknown> | null {
  const resolvedPath = resolveStatePath(id, stateFile)
  if (resolvedPath && fs.existsSync(resolvedPath)) {
    try {
      const raw = fs.readFileSync(resolvedPath, 'utf8')
      return JSON.parse(raw)
    } catch {
      return null
    }
  }
  return null
}

export function getRoutineTools(context?: { interaction?: InteractionHandler, autonomous?: boolean }) {
  if (context?.autonomous) {
    const listRoutinesTool = tool(
      async () => {
        const routineIds = listRoutines()
        if (routineIds.length === 0) {
          return 'No recurring routines are currently configured.'
        }

        const summaries = routineIds.map(id => {
          const content = loadRoutine(id)
          if (!content) {
            return { id, status: 'File not found' }
          }
          const parsed = parseRoutineMarkdown(content)
          if (!parsed) {
            return { id, status: 'Unparseable definition' }
          }

          const stateInfo = readRoutineState(id, 'state.json')

          return {
            id: parsed.id,
            title: parsed.title,
            cadence: parsed.cadence,
            objective: parsed.objective,
            steps: parsed.steps,
            state: stateInfo
          }
        })

        return JSON.stringify(summaries, null, 2)
      },
      {
        name: 'list_routines',
        description: 'Lists all configured recurring routines.',
        schema: z.object({})
      }
    )

    const getRoutineTool = tool(
      async ({ id }) => {
        const content = loadRoutine(id)
        if (!content) {
          return `Routine with id '${id}' not found.`
        }
        const parsed = parseRoutineMarkdown(content)
        if (!parsed) {
          return content
        }

        const stateInfo = readRoutineState(id, 'state.json')

        return JSON.stringify({
          id: parsed.id,
          title: parsed.title,
          cadence: parsed.cadence,
          objective: parsed.objective,
          steps: parsed.steps,
          state: stateInfo
        }, null, 2)
      },
      {
        name: 'get_routine',
        description: 'Gets detailed information, cadence, objective, and steps of a specific recurring routine by its ID.',
        schema: z.object({
          id: z.string().describe('The identifier of the routine')
        })
      }
    )

    const cleanRoutineLogsTool = tool(
      async ({ id, olderThanDays }) => {
        const deleted = cleanRoutineDailyLogs(id, olderThanDays)
        if (deleted.length === 0) {
          return `No log files found older than ${olderThanDays ?? 'configured retention'} days for routine '${id}'.`
        }
        return `Deleted ${deleted.length} log file(s) for routine '${id}': ${deleted.map(f => path.basename(f)).join(', ')}`
      },
      {
        name: 'clean_routine_logs',
        description: 'Deletes daily log files for a given routine older than 7 days (or configured retention days).',
        schema: z.object({
          id: z.string().describe('The identifier of the routine to clean logs for'),
          olderThanDays: z.number().optional().describe('Number of days to retain logs (defaults to config option: 7)')
        }),
        metadata: { directUIOutput: true }
      }
    )

    return [listRoutinesTool, getRoutineTool, cleanRoutineLogsTool]
  }

  const interaction = context?.interaction || new ConsoleInteractionHandler()

  const createRoutineTool = tool(
    async ({ prompt, id, title, cadence, objective }) => {
      const parts: string[] = []
      if (prompt) parts.push(prompt)
      if (id) parts.push(`id: ${id}`)
      if (title) parts.push(`title: ${title}`)
      if (cadence) parts.push(`cadence: ${cadence}`)
      if (objective) parts.push(`objective: ${objective}`)

      const initialPrompt = parts.join(', ')
      const success = await runRoutineCreatorInteractive(initialPrompt, { interaction })
      if (success) {
        return 'Routine created and saved successfully.'
      }
      return 'Routine creation was cancelled.'
    },
    {
      name: 'create_routine',
      description: 'Interactively create, configure, and schedule a new recurring routine. Use this tool whenever the user wants to create, schedule, add, or set up a routine. The tool will prompt interactively for any missing information before completing.',
      schema: z.object({
        prompt: z.string().optional().describe('Description or requirements for the routine to create'),
        id: z.string().optional().describe('Optional identifier for the routine'),
        title: z.string().optional().describe('Optional title for the routine'),
        cadence: z.string().optional().describe('Optional cadence or cron expression for the routine'),
        objective: z.string().optional().describe('Optional objective or purpose of the routine')
      }),
      metadata: { directUIOutput: true, breaksLoop: true }
    }
  )

  const saveRoutineTool = tool(
    async ({ id, content }) => {
      if (context?.autonomous) {
        throw new Error('Saving routines is disabled in autonomous mode.')
      }
      if (context?.interaction) {
        const confirmed = await context.interaction.confirm(
          `Save routine "${id}" to run on schedule?`,
          false
        )
        if (!confirmed) {
          return `Cancelled: did not save routine "${id}".`
        }
      }
      const savedPath = saveRoutine(id, content)
      return `Routine successfully saved to ${savedPath}`
    },
    {
      name: 'save_routine',
      description: 'Saves a completed ROUTINE.md definition file to ~/.hal/routines/<id>/ROUTINE.md',
      schema: z.object({
        id: z.string().describe('The unique kebab-case routine identifier, used as directory name'),
        content: z.string().describe('The full ROUTINE.md content')
      }),
      metadata: { directUIOutput: true, breaksLoop: true }
    }
  )

  const cancelRoutineTool = tool(
    async () => {
      return 'Routine creation cancelled.'
    },
    {
      name: 'cancel_routine',
      description: 'Cancels and aborts the current routine creation process.',
      schema: z.object({}),
      metadata: { directUIOutput: true, breaksLoop: true }
    }
  )

  const listRoutinesTool = tool(
    async () => {
      const routineIds = listRoutines()
      if (routineIds.length === 0) {
        return 'No recurring routines are currently configured.'
      }

      const summaries = routineIds.map(id => {
        const content = loadRoutine(id)
        if (!content) {
          return { id, status: 'File not found' }
        }
        const parsed = parseRoutineMarkdown(content)
        if (!parsed) {
          return { id, status: 'Unparseable definition' }
        }

        const stateInfo = readRoutineState(id, 'state.json')

        return {
          id: parsed.id,
          title: parsed.title,
          cadence: parsed.cadence,
          objective: parsed.objective,
          steps: parsed.steps,
          state: stateInfo
        }
      })

      return JSON.stringify(summaries, null, 2)
    },
    {
      name: 'list_routines',
      description: 'Lists all configured recurring routines.',
      schema: z.object({})
    }
  )

  const getRoutineTool = tool(
    async ({ id }) => {
      const content = loadRoutine(id)
      if (!content) {
        return `Routine with id '${id}' not found.`
      }
      const parsed = parseRoutineMarkdown(content)
      if (!parsed) {
        return content
      }

      const stateInfo = readRoutineState(id, 'state.json')

      return JSON.stringify({
        id: parsed.id,
        title: parsed.title,
        cadence: parsed.cadence,
        objective: parsed.objective,
        steps: parsed.steps,
        state: stateInfo
      }, null, 2)
    },
    {
      name: 'get_routine',
      description: 'Gets detailed information, cadence, objective, and steps of a specific recurring routine by its ID.',
      schema: z.object({
        id: z.string().describe('The identifier of the routine')
      })
    }
  )

  const cleanRoutineLogsTool = tool(
    async ({ id, olderThanDays }) => {
      const deleted = cleanRoutineDailyLogs(id, olderThanDays)
      if (deleted.length === 0) {
        return `No log files found older than ${olderThanDays ?? 'configured retention'} days for routine '${id}'.`
      }
      return `Deleted ${deleted.length} log file(s) for routine '${id}': ${deleted.map(f => path.basename(f)).join(', ')}`
    },
    {
      name: 'clean_routine_logs',
      description: 'Deletes daily log files for a given routine older than 7 days (or configured retention days).',
      schema: z.object({
        id: z.string().describe('The identifier of the routine to clean logs for'),
        olderThanDays: z.number().optional().describe('Number of days to retain logs (defaults to config option: 7)')
      }),
      metadata: { directUIOutput: true }
    }
  )

  return [createRoutineTool, saveRoutineTool, cancelRoutineTool, listRoutinesTool, getRoutineTool, cleanRoutineLogsTool]
}
