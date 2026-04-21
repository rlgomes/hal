import { MemoryManager } from '../memory'
import { BackgroundTaskManager } from '../background'
import { getExecutionTools } from './execution'
import { getMemoryTools } from './memory'

export function getTools(context: { memoryManager: MemoryManager; backgroundTaskMgr: BackgroundTaskManager }) {
  return [
    ...getExecutionTools(context),
    ...getMemoryTools(context)
  ]
}
