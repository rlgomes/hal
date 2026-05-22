import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import { exec } from 'child_process'
import { promisify } from 'util'

const execPromise = promisify(exec)

export function getSkillTools() {
  const searchSkillsTool = tool(
    async ({ query }) => {
      try {
        const { stdout } = await execPromise(`npx skills find "${query}"`)
        return stdout
      } catch (e: any) {
        return `Error searching skills: ${e.message}`
      }
    },
    {
      name: 'search_skills',
      description: 'Search or find a skills from the skills.sh directory, such as "find me a skill ...", "search for a skill"',
      schema: z.object({
        query: z.string().describe('The search query or keyword.')
      })
    }
  )

  const installSkillTool = tool(
    async ({ skill }) => {
      try {
        // -g to install globally, -y to skip prompts
        const { stdout } = await execPromise(`npx skills add ${skill} -g -y`)
        return `Successfully installed skill: ${skill}\n\n${stdout}`
      } catch (e: any) {
        return `Error installing skill: ${e.message}\n${e.stdout || ''}`
      }
    },
    {
      name: 'install_skill',
      description: 'Install a skill from the skills.sh registry using its package identifier (e.g. vercel-labs/agent-skills@pr-review).',
      schema: z.object({
        skill: z.string().describe('The skill identifier (owner/repo@skill or owner/repo)')
      })
    }
  )

  const updateSkillsTool = tool(
    async ({ skill }) => {
      try {
        const cmd = skill ? `npx skills update ${skill} -g -y` : `npx skills update -g -y`
        const { stdout } = await execPromise(cmd)
        return `Update successful.\n\n${stdout}`
      } catch (e: any) {
        return `Error updating skills: ${e.message}\n${e.stdout || ''}`
      }
    },
    {
      name: 'update_skills',
      description: 'Update one or all installed skills to their latest versions.',
      schema: z.object({
        skill: z.string().optional().describe('Specific skill identifier to update. Leave empty to update all.')
      })
    }
  )

  const listSkillsTool = tool(
    async () => {
      try {
        const { stdout } = await execPromise(`npx skills ls -g`)
        return stdout || 'No skills found.'
      } catch (e: any) {
        return `Error listing skills: ${e.message}`
      }
    },
    {
      name: 'list_skills',
      description: 'List all currently installed skills.',
      schema: z.object({})
    }
  )

  return [
    searchSkillsTool,
    installSkillTool,
    updateSkillsTool,
    listSkillsTool
  ]
}
