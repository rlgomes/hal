import { MemoryManager } from '../memory'
import { SkillManager } from '../skills'

import { ShellHistory } from '../history'
import { getExecutionTools } from './execution'
import { getMemoryTools } from './memory'
import { getSkillTools } from './skills'
import { getJobTools } from './jobs'

export function getTools(context: {
  memoryManager: MemoryManager
  skillManager:  SkillManager
  shellHistory: ShellHistory
}) {
  return [
    ...getExecutionTools(),
    ...getMemoryTools(context),
    ...getSkillTools(context),
    ...getJobTools()
  ]
}
