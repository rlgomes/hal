import { MemoryManager } from '../brain/memory'
import { SkillManager } from '../skills'
import { ShellHistory } from '../shell/history'
import { InteractionHandler } from '../interaction'
import {
  RecipeManager,
  RecipeRunResult
} from '../recipes'
import { getExecutionTools } from './execution'
import { getMemoryTools } from './memory'
import { getSkillTools } from './skills'
import { getRoutineTools } from './routines'
import { getPeerTools } from './peers'
import { getSecurityTools } from './security'
import { getPermissionTools } from './permissions'
import { getPersonalityTools } from './personality'
import { getRecipeTools } from './recipes'
import {
  getScreenTools,
  ScreenReader
} from './screen'
import {
  getTabTools,
  TabController
} from './tabs'

export {
  selectToolsForInput,
  isRecipeTeachingIntent
} from './router'
export type { ToolSelectionOptions } from './router'
export { readTerminalScreen } from './screen'
export type {
  ScreenReadOptions,
  ScreenSnapshot,
  ScreenReader
} from './screen'
export {
  matchDirectTabIntent,
  executeDirectTabIntent
} from './tabs'
export type {
  DirectTabIntent,
  TabCloseResult,
  TabController,
  TabInfo,
  TabMoveResult,
  TabMoveTarget
} from './tabs'

export interface ToolContext {
  memoryManager: MemoryManager
  skillManager: SkillManager
  shellHistory: ShellHistory
  recipeManager?: RecipeManager
  interaction?: InteractionHandler
  autonomous?: boolean
  sessionId?: string
  configPath?: string
  getScreenText?: ScreenReader
  getCwd?: () => string
  onRecipeComplete?: (result: RecipeRunResult) => void
  tabController?: TabController
}

export function getTools(context: ToolContext) {
  return [
    ...getScreenTools(context),
    ...getTabTools(context),
    ...getExecutionTools(),
    ...getMemoryTools(context),
    ...getSkillTools(context),
    ...getRoutineTools(context),
    ...getPeerTools(context),
    ...getSecurityTools(),
    ...getPermissionTools(context),
    ...getPersonalityTools(context),
    ...getRecipeTools(context)
  ]
}

