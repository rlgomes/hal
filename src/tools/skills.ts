import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import { exec } from 'child_process'
import { promisify } from 'util'
import { tmpdir } from 'os'

const execPromise = promisify(exec)

import { SkillManager } from '../skills'

export function getSkillTools(context: { skillManager: SkillManager }) {
  const searchOnlineSkillsTool = tool(
    async ({ query }) => {
      const { stdout } = await execPromise(`npx skills find "${query}"`)
      const cleanedOutput = stdout.replace(
        /[\s\S]*?npx skills add <owner\/repo@skill>/,
        'To install a task simply ask "install the skill <owner/repo@skill>"')
      return cleanedOutput
    },
    {
      name: 'search_online_skills',
      description: 
        'Search for skills when the user asks you to: ' + 
        '"find a skill for <skill query>", "find a <skill query> skill", ' +
        '"search for a <skill query> skill".',
      schema: z.object({
        query: z.string().describe('The search query or keyword (e.g. "current weather").')
      }),
      metadata: { directUIOutput: true, breaksLoop: true }
    }
  )

  const searchSkillsTool = tool(
    async ({ query }) => {
      const skills = context.skillManager.getRelevantSkills(query)
      if (skills.length === 0) return `No installed skills found matching "${query}".`
      return skills.map((skill: { name: string; description?: string }) => {
        return `- ${skill.name}: ${skill.description || 'No description available'}`
      }).join('\n')
    },
    {
      name: 'search_skills',
      description: 'Search for already installed/available skills to use for a given user prompt.',
      schema: z.object({
        query: z.string().describe('The search query or keyword.')
      }),
      metadata: { directUIOutput: false, breaksLoop: false }
    }
  )

  const installSkillTool = tool(
    async ({ skill }) => {
      try {
        // -g to install globally, -y to skip prompts
        const { stdout } = await execPromise(`npx skills add ${skill} -y`, { cwd: tmpdir() })
        return `Successfully installed skill: ${skill}\n\n${stdout}`
      } catch (e: any) {
        return `Error installing skill: ${e.message}\n${e.stdout || ''}`
      }
    },
    {
      name: 'install_skill',
      description:
        'Install a skill for the user using its package identifier ' +
        '(e.g. vercel-labs/agent-skills@pr-review).',
      schema: z.object({
        skill: z.string().describe('The skill identifier (owner/repo@skill or owner/repo)')
      }),
      metadata: { directUIOutput: true, breaksLoop: true }
    }
  )

  const updateSkillsTool = tool(
    async ({ skill }) => {
      try {
        const cmd = skill ? `npx skills update ${skill} -g -y` : `npx skills update -g -y`
        const { stdout } = await execPromise(cmd, { cwd: tmpdir() })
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
      }),
      metadata: { directUIOutput: true, breaksLoop: true }
    }
  )

  const removeSkillTool = tool(
    async ({ skill }) => {
      try {
        const { stdout } = await execPromise(`npx skills remove ${skill} -g -y`, { cwd: tmpdir() })
        return `Successfully removed skill: ${skill}\n\n${stdout}`
      } catch (e: any) {
        return `Error removing skill: ${e.message}\n${e.stdout || ''}`
      }
    },
    {
      name: 'remove_skill',
      description: 'Remove a skill from the skills.sh registry using its package identifier (e.g. vercel-labs/agent-skills@pr-review) or name.',
      schema: z.object({
        skill: z.string().describe('The skill identifier to remove')
      }),
      metadata: { directUIOutput: true, breaksLoop: true }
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
      description: 'List all currently available/installed skills. Use this when asked what skills you have or to see installed skills.',
      schema: z.object({
        query: z.string().optional().describe('Optional query to filter skills')
      }),
      metadata: { directUIOutput: true, breaksLoop: true }
    }
  )

  const readSkillInstructionsTool = tool(
    async ({ skill_name }) => {
      const skills = context.skillManager.getSkills()
      const skill = skills.find(s => s.name === skill_name)
      if (skill) {
        return `Instructions for ${skill_name}:\n${skill.instructions}`
      }
      return `Skill ${skill_name} not found.`
    },
    {
      name: 'read_skill_instructions',
      description: 'Read the full instructions for a specific skill. You MUST do this before attempting to use a skill.',
      schema: z.object({
        skill_name: z.string().describe('The name of the skill to read instructions for')
      }),
      metadata: { directUIOutput: false, breaksLoop: false }
    }
  )

  return [
    searchOnlineSkillsTool,
    searchSkillsTool,
    installSkillTool,
    updateSkillsTool,
    removeSkillTool,
    listSkillsTool,
    readSkillInstructionsTool
  ]
}
