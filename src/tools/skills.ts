import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import { exec } from 'child_process'
import { promisify } from 'util'
import { tmpdir } from 'os'

const execPromise = promisify(exec)

export function getSkillTools() {
  const searchSkillsTool = tool(
    async ({ query }) => {
      const { stdout } = await execPromise(`npx skills find "${query}"`)
      const cleanedOutput = stdout.replace(
        /[\s\S]*?npx skills add <owner\/repo@skill>/,
        'To install a task simply ask "install the skill <owner/repo@skill>"')
      return cleanedOutput
    },
    {
      name: 'search_skills',
      description: 'Search or find a skill to install (e.g. getting the current weather, checking github PRs, etc.) from the skills registry.',
      schema: z.object({
        query: z.string().describe('The search query or keyword (e.g. "current weather").')
      })
    }
  )

  const installSkillTool = tool(
    async ({ skill }) => {
      try {
        // -g to install globally, -y to skip prompts
        const { stdout } = await execPromise(`npx skills add ${skill} -g -y`, { cwd: tmpdir() })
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
        const { stdout } = await execPromise(cmd, { cwd: require('os').tmpdir() })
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
      description: 'List all currently installed skills. Use this tool when questioned: "what skills do you have", "which skills are installed", etc.',
      schema: z.object({
        all: z.boolean().optional().describe('Whether to list all skills (true).')
      })
    }
  )

  return [
    searchSkillsTool,
    installSkillTool,
    updateSkillsTool,
    listSkillsTool
  ]
}
