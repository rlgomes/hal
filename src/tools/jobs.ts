import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import { saveJob, loadJob, listJobs, getJobDir } from '../jobs/storage'
import { parseJobMarkdown } from '../jobs/format'
import { runJobCreatorInteractive } from '../jobs/interactive'
import { InteractionHandler, ConsoleInteractionHandler } from '../interaction'

function resolveStatePath(id: string, stateFile?: string): string | null {
  if (!stateFile) return null
  if (stateFile.startsWith('~/') || stateFile === '~') {
    return path.join(os.homedir(), stateFile.slice(2))
  }
  if (path.isAbsolute(stateFile)) {
    return stateFile
  }
  return path.join(getJobDir(id), stateFile)
}

function readJobState(id: string, stateFile?: string): Record<string, unknown> | null {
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

export function getJobTools(context?: { interaction?: InteractionHandler }) {
  const interaction = context?.interaction || new ConsoleInteractionHandler()

  const createJobTool = tool(
    async ({ prompt, id, title, schedule, objective }) => {
      const parts: string[] = []
      if (prompt) parts.push(prompt)
      if (id) parts.push(`id: ${id}`)
      if (title) parts.push(`title: ${title}`)
      if (schedule) parts.push(`schedule: ${schedule}`)
      if (objective) parts.push(`objective: ${objective}`)

      const initialPrompt = parts.join(', ')
      const success = await runJobCreatorInteractive(initialPrompt, { interaction })
      if (success) {
        return 'Job created and saved successfully.'
      }
      return 'Job creation was cancelled.'
    },
    {
      name: 'create_job',
      description: 'Interactively create, configure, and schedule a new background task or job. Use this tool whenever the user wants to create, schedule, add, or set up a task or job. The tool will prompt interactively for any missing information before completing.',
      schema: z.object({
        prompt: z.string().optional().describe('Description or requirements for the task/job to create'),
        id: z.string().optional().describe('Optional identifier for the job'),
        title: z.string().optional().describe('Optional title for the job'),
        schedule: z.string().optional().describe('Optional schedule or cron expression for the job'),
        objective: z.string().optional().describe('Optional objective or purpose of the job')
      }),
      metadata: { directUIOutput: true, breaksLoop: true }
    }
  )

  const saveJobTool = tool(
    async ({ id, content }) => {
      const savedPath = saveJob(id, content)
      return `Job successfully saved to ${savedPath}`
    },
    {
      name: 'save_job',
      description: 'Saves a completed JOB.md definition file to ~/.hal/jobs/<id>/JOB.md',
      schema: z.object({
        id: z.string().describe('The unique kebab-case job identifier, used as directory name'),
        content: z.string().describe('The full JOB.md content with YAML frontmatter and markdown sections')
      }),
      metadata: { directUIOutput: true, breaksLoop: true }
    }
  )

  const listJobsTool = tool(
    async () => {
      const jobIds = listJobs()
      if (jobIds.length === 0) {
        return 'No background tasks or scheduled jobs are currently configured.'
      }

      const summaries = jobIds.map(id => {
        const content = loadJob(id)
        if (!content) {
          return { id, status: 'File not found' }
        }
        const parsed = parseJobMarkdown(content)
        if (!parsed) {
          return { id, status: 'Unparseable definition' }
        }

        const stateInfo = readJobState(id, parsed.frontmatter.state?.file)

        return {
          id: parsed.frontmatter.id,
          title: parsed.frontmatter.title,
          enabled: parsed.frontmatter.enabled ?? true,
          schedule: parsed.frontmatter.schedule,
          objective: parsed.objective,
          state: stateInfo
        }
      })

      return JSON.stringify(summaries, null, 2)
    },
    {
      name: 'list_jobs',
      description: 'Lists all configured, scheduled, or running background tasks and jobs. Use this tool whenever the user asks what tasks or jobs are running, configured, or scheduled.',
      schema: z.object({})
    }
  )

  const getJobTool = tool(
    async ({ id }) => {
      const content = loadJob(id)
      if (!content) {
        return `Task/job with id '${id}' not found.`
      }
      const parsed = parseJobMarkdown(content)
      if (!parsed) {
        return content
      }

      const stateInfo = readJobState(id, parsed.frontmatter.state?.file)

      return JSON.stringify({
        id: parsed.frontmatter.id,
        title: parsed.frontmatter.title,
        enabled: parsed.frontmatter.enabled ?? true,
        schedule: parsed.frontmatter.schedule,
        execution: parsed.frontmatter.execution,
        agent: parsed.frontmatter.agent,
        objective: parsed.objective,
        executionSteps: parsed.executionSteps,
        alertingAndExitCriteria: parsed.alertingAndExitCriteria,
        state: stateInfo
      }, null, 2)
    },
    {
      name: 'get_job',
      description: 'Gets detailed information, schedule, objective, execution steps, and current state/status of a specific background task or job by its ID.',
      schema: z.object({
        id: z.string().describe('The identifier of the task or job')
      })
    }
  )

  return [createJobTool, saveJobTool, listJobsTool, getJobTool]
}

