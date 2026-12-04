import { MemoryManager } from '../memory'
import { SkillManager } from '../skills'
import { ShellHistory } from '../history'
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
import { getVoiceTools } from './voice'
import { getPersonalityTools } from './personality'
import { getRecipeTools } from './recipes'
import {
  getScreenTools,
  ScreenReader
} from './screen'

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
}

export function getTools(context: ToolContext) {
  return [
    ...getScreenTools(context),
    ...getExecutionTools(),
    ...getMemoryTools(context),
    ...getSkillTools(context),
    ...getRoutineTools(context),
    ...getPeerTools(context),
    ...getSecurityTools(),
    ...getPermissionTools(context),
    ...getVoiceTools(),
    ...getPersonalityTools(context),
    ...getRecipeTools(context)
  ]
}

