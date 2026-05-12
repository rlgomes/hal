import { MemoryManager } from '../memory'
import { BackgroundTaskManager } from '../background'
import { ShellHistory } from '../history'
import { getExecutionTools } from './execution'
import { getMemoryTools } from './memory'

export function getTools(context: { 
  memoryManager: MemoryManager; 
  backgroundTaskMgr: BackgroundTaskManager;
  shellHistory: ShellHistory;
}) {
  return [
    ...getExecutionTools(context),
    ...getMemoryTools(context)
  ]
}
