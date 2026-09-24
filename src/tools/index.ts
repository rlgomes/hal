import { MemoryManager } from '../memory'
import { SkillManager } from '../skills'
import { ShellHistory } from '../history'
import { InteractionHandler } from '../interaction'
import { getExecutionTools } from './execution'
import { getMemoryTools } from './memory'
import { getSkillTools } from './skills'
import { getRoutineTools } from './routines'

export interface ToolContext {
  memoryManager: MemoryManager
  skillManager: SkillManager
  shellHistory: ShellHistory
  interaction?: InteractionHandler
  autonomous?: boolean
}

export function getTools(context: ToolContext) {
  return [
    ...getExecutionTools(),
    ...getMemoryTools(context),
    ...getSkillTools(context),
    ...getRoutineTools(context)
  ]
}

