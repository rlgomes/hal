import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import { saveJob } from '../jobs/storage'
import { runJobCreatorInteractive } from '../jobs/interactive'

export function getJobTools() {
  const createJobTool = tool(
    async ({ prompt, id, title, schedule, objective }) => {
      const parts: string[] = []
      if (prompt) parts.push(prompt)
      if (id) parts.push(`id: ${id}`)
      if (title) parts.push(`title: ${title}`)
      if (schedule) parts.push(`schedule: ${schedule}`)
      if (objective) parts.push(`objective: ${objective}`)

      const initialPrompt = parts.join(', ')
      const success = await runJobCreatorInteractive(initialPrompt)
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

  return [createJobTool, saveJobTool]
}

