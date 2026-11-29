import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import { exec } from 'child_process'
import { promisify } from 'util'
import { tmpdir } from 'os'
import stripAnsi from 'strip-ansi'
import { SkillManager } from '../skills'

const execPromise = promisify(exec)

export function cleanListSkillsOutput(stdout: string): string {
  return stdout
    .split('\n')
    .filter(line => !/^\s*Agents:/i.test(stripAnsi(line)))
    .join('\n')
    .trimEnd()
}

export function cleanSearchSkillsOutput(stdout: string): string {
  return stdout
    .replace(
      /[\s\S]*?npx skills add <owner\/repo@skill>/,
      'To install a task simply ask "install the skill <owner/repo@skill>"'
    )
    .trim()
}

function extractSkillSearchQuery(skill: string): string {
  const atIndex = skill.lastIndexOf('@')
  if (atIndex !== -1 && atIndex < skill.length - 1) {
    return skill.slice(atIndex + 1).trim()
  }
  const slashIndex = skill.lastIndexOf('/')
  if (slashIndex !== -1 && slashIndex < skill.length - 1) {
    return skill.slice(slashIndex + 1).trim()
  }
  return skill.trim()
}

export function getSkillTools(context: { skillManager: SkillManager }) {
  const searchSkillsTool = tool(
    async ({ query }) => {
      const { stdout } = await execPromise(`npx skills find "${query}"`)
      return cleanSearchSkillsOutput(stdout)
    },
    {
      name: 'search_skills',
      description:
        'Search for skills in the registry. Use this when the user asks to find or search for a skill ' +
        '(e.g. "find a skill for <skill query>", "find a <skill query> skill", "search for a <skill query> skill"), ' +
        'OR when the user asks to install a skill by topic/description without providing an exact ' +
        'owner/repo@skill package identifier (e.g. "install a weather skill").',
      schema: z.object({
        query: z.string().describe('The search query or keyword (e.g. "current weather").')
      }),
      metadata: { directUIOutput: true, breaksLoop: true }
    }
  )

  const installSkillTool = tool(
    async ({ skill }) => {
      try {
        // -g to install globally, -y to skip prompts
        const { stdout } = await execPromise(`npx skills add -g ${skill} -y`, { cwd: tmpdir() })
        return `Successfully installed skill: ${skill}\n\n${stdout}`
      } catch (error) {
        const e = error as Error & { stdout?: string; stderr?: string }
        const combined = stripAnsi(`${e.message}\n${e.stderr || ''}\n${e.stdout || ''}`)
        if (/SKILLS_GIT_AUTH_FAILED|Failed to clone repository/i.test(combined)) {
          const query = extractSkillSearchQuery(skill)
          try {
            const { stdout } = await execPromise(`npx skills find "${query}"`)
            const cleaned = cleanSearchSkillsOutput(stdout)
            if (cleaned) {
              return `Could not find skill "${skill}". Matching skills:\n\n${cleaned}`
            }
          } catch {
            // Fall back to concise error message below
          }
          return `Error installing skill "${skill}": repository not found or requires authentication. Try asking "find a ${query} skill".`
        }
        return `Error installing skill: ${e.message}\n${e.stdout || ''}`
      }
    },
    {
      name: 'install_skill',
      description:
        'Install a skill ONLY when an exact package identifier (e.g. vercel-labs/agent-skills@pr-review ' +
        'or owner/repo) was explicitly provided by the user or returned by search_skills. ' +
        'NEVER guess or invent a repository name; if the user only describes a topic (e.g. "install a weather skill"), ' +
        'call search_skills instead.',
      schema: z.object({
        skill: z.string().describe('The exact skill identifier (owner/repo@skill or owner/repo) from search_skills or the user')
      }),
      metadata: { directUIOutput: true, breaksLoop: true }
    }
  )

  const updateSkillsTool = tool(
    async ({ skill }) => {
      try {
        const cmd = skill ? `npx skills update ${skill} -g -y` : 'npx skills update -g -y'
        const { stdout } = await execPromise(cmd, { cwd: tmpdir() })
        return `Update successful.\n\n${stdout}`
      } catch (error) {
        const e = error as Error & { stdout?: string }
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
      } catch (error) {
        const e = error as Error & { stdout?: string }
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
        const { stdout } = await execPromise('npx skills ls -g')
        const cleanedOutput = cleanListSkillsOutput(stdout)
        return cleanedOutput || 'No skills found.'
      } catch (error) {
        const e = error as Error & { stdout?: string }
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
    searchSkillsTool,
    installSkillTool,
    updateSkillsTool,
    removeSkillTool,
    listSkillsTool,
    readSkillInstructionsTool
  ]
}
