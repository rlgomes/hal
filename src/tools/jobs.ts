import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import { saveJob } from '../jobs/storage'

export function getJobTools() {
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

  return [saveJobTool]
}
