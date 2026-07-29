import { tool } from '@langchain/core/tools'
import { z } from 'zod'

import { MemoryManager } from '../memory'
import { BackgroundTaskManager } from '../background'
import { SkillManager } from '../skills'

import { ShellHistory } from '../history'
import { getExecutionTools } from './execution'
import { getMemoryTools } from './memory'
import { getSkillTools } from './skills'

export function getTools(context: {
  memoryManager: MemoryManager;
  backgroundTaskMgr: BackgroundTaskManager;
  skillManager:  SkillManager;
  shellHistory: ShellHistory;
}) {
  const allTools = [
    ...getExecutionTools(context),
    ...getMemoryTools(context),
    ...getSkillTools(context)
  ]

  const searchToolsTool = tool(
    async ({ query }) => {
      const lowerQuery = query.toLowerCase()
      const matchingTools = allTools.filter(t => 
        t.name.toLowerCase().includes(lowerQuery) || t.description.toLowerCase().includes(lowerQuery)
      )
      if (matchingTools.length === 0) {
        return "No tools found matching query: " + query
      }
      return matchingTools.map(t => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const schema = (t as any).schema
        const shape = schema?.shape || {}
        const params = Object.keys(shape).join(', ')
        return `- ${t.name}${params ? `(${params})` : ''}: ${t.description}`
      }).join('\n')
    },
    {
      name: 'search_tools',
      description: 'Search for available tools based on a query.',
      schema: z.object({
        query: z.string().describe('The search query or keyword.')
      }),
      metadata: { directUIOutput: false, breaksLoop: false }
    }
  )

  return [...allTools, searchToolsTool]
}
