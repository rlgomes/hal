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
  return [
    ...getExecutionTools(context),
    ...getMemoryTools(context),
    ...getSkillTools(context)
  ]
}
