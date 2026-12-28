import { isRoutineCreationIntent } from '../routines/prompts'

export interface ToolSelectionOptions {
  input: string
  hasInstalledSkills?: boolean
  hasActivePeers?: boolean
  hasRecipes?: boolean
}

const HISTORY_TOOLS = new Set([
  'search_command_history',
  'clear_command_history'
])

const PERMISSION_TOOLS = new Set([
  'add_allowed_command',
  'remove_allowed_command',
  'list_allowed_commands',
  'add_blocked_command',
  'remove_blocked_command',
  'list_blocked_commands'
])

const ROUTINE_TOOLS = new Set([
  'create_routine',
  'list_routines',
  'get_routine',
  'clean_routine_logs'
])

const INTERNAL_ROUTINE_TOOLS = new Set([
  'save_routine',
  'cancel_routine'
])

const PEER_TOOLS = new Set([
  'list_peer_sessions',
  'inspect_peer_session',
  'get_peer_directory',
  'get_peer_active_command',
  'get_peer_history',
  'get_peer_info',
  'execute_peer_command'
])

const SKILL_MANAGEMENT_TOOLS = new Set([
  'search_skills',
  'install_skill',
  'update_skills',
  'remove_skill',
  'list_skills'
])

const SKILL_READ_TOOL = 'read_skill_instructions'

const SECURITY_TOOLS = new Set([
  'check_command_security',
  'check_workspace_cves',
  'list_workspace_cves',
  'ignore_cve',
  'unignore_cve',
  'cve_service_control',
  'cve_service_logs',
  'security_status',
  'security_sign',
  'security_watch_control',
  'security_watch_logs',
  'security_watch_baseline',
  'security_watch_ignore'
])

const PERSONALITY_TOOLS = new Set([
  'set_personality',
  'get_personality'
])

const CONFIG_TOOLS = new Set([
  'get_config',
  'set_config',
  'sync_config',
  'list_remotes'
])

const SESSION_STORE_TOOLS = new Set([
  'list_saved_sessions',
  'get_session_info',
  'rename_local_session',
  'delete_local_session',
  'purge_sessions',
  'configure_session_store',
  'list_remote_sessions',
  'push_session',
  'pull_session',
  'rename_remote_session',
  'delete_remote_session'
])

const SHELL_CONTROL_TOOLS = new Set([
  'clear_chat',
  'reload_hal',
  'exit_hal',
  'show_shortcuts',
  'show_help',
  'update_hal',
  'notify_banner',
  'set_status_bar_position',
  'hal_messages'
])

const RECIPE_MANAGEMENT_TOOLS = new Set([
  'save_recipe',
  'list_recipes',
  'delete_recipe',
  'set_recipe_auto_run',
  'get_recipe_logs'
])

const RECIPE_RUN_TOOL = 'run_recipe'

const TAB_TOOLS = new Set([
  'list_tabs',
  'open_tab',
  'switch_tab',
  'move_tab',
  'rename_tab',
  'close_tabs',
  'split_tabs',
  'switch_split_pane',
  'unsplit_tabs'
])

const OPTIONAL_TOOLS = new Set([
  ...HISTORY_TOOLS,
  ...PERMISSION_TOOLS,
  ...ROUTINE_TOOLS,
  ...INTERNAL_ROUTINE_TOOLS,
  ...PEER_TOOLS,
  ...SKILL_MANAGEMENT_TOOLS,
  SKILL_READ_TOOL,
  ...SECURITY_TOOLS,
  ...PERSONALITY_TOOLS,
  ...CONFIG_TOOLS,
  ...SESSION_STORE_TOOLS,
  ...SHELL_CONTROL_TOOLS,
  ...RECIPE_MANAGEMENT_TOOLS,
  RECIPE_RUN_TOOL,
  ...TAB_TOOLS
])

const HISTORY_INTENT_PATTERN = /\b(history|earlier|previous|yesterday|last\s+week|last\s+month|older\s+than|days?\s+ago|before\s+\d{4}|what\s+did\s+i\s+(run|execute|type|do)|commands?\s+(i\s+)?ran|recent\s+commands?|past\s+commands?)\b/i
const PERMISSION_INTENT_PATTERN = /\b(allow|allowed|allowing|unallow|permit|permitted|whitelist|auto[\s-]?run|block|blocked|blocking|unblock|disallow|disallowed|forbid|forbidden|blacklist|permission|permissions|prevent\s+running|stop\s+running|never\s+run|always\s+run|safe\s+to\s+run)\b/i
const ROUTINE_INTENT_PATTERN = /\b(routine|routines|schedule|scheduled|scheduling|cron|crontab|recurring|periodic|cadence|background\s+task|daily|hourly|weekly|monthly|every\s+\d+|every\s+(minute|hour|day|week|month|morning|night|evening)|clean\s+.*logs?)\b/i
const PEER_EXPLICIT_INTENT_PATTERN = /\b(peer|peers|session|sessions|other\s+(hal|shell|shells|terminal|terminals|tab|tabs|window|windows|pane|panes)|active\s+(hal|shell|shells|session|sessions)|another\s+(hal|shell|terminal|tab|window|session)|how\s+many\s+(shells|sessions|terminals)|all\s+(shells|sessions|terminals)|pid\s*\d+)\b/i
const PEER_CONTEXTUAL_INTENT_PATTERN = /\b(shell|shells|terminal|terminals|tab|tabs|window|windows|pane|panes)\b/i
const SKILL_INTENT_PATTERN = /\b(skill|skills|plugin|plugins|extension|extensions)\b/i
const SECURITY_INTENT_PATTERN = /\b(safe|safety|unsafe|security|secure|harmful|dangerous|malicious|malware|suspicious|crypto[\s-]?miner|reverse\s+shell|homoglyph|unicode|invisible|bidi|trojan|pastejack|cve|cves|unignore|vulnerability|vulnerabilities|osv[\s_-]?scanner|advisory|advisories|watch|watcher|port|ports|listening|auth\s+log|brute[\s-]?force|persistence|crontab|authorized_keys|baseline|security\s+sign|verify\s+security|re-?sign\s+security|check\s+(this\s+)?command|inspect\s+command)\b/i
const PERSONALITY_INTENT_PATTERN = /\b(personality|humor|sarcasm|sarcastic|honesty|candor|verbosity|verbose|warmth|tone|tone\s+down|dial\s+(up|down)|tars|hal9000|mentor|unix_purist)\b/i
const CONFIG_INTENT_PATTERN = /\b(config|configs|configuration|setting|settings|status_bar_position|scroll_mode|chat_dialog_mode|chatDialogMode|chat\s+dialog\s+mode|ollama_host|showthinking|hide_for_apps|tabs\.modifier|shortcut|remotes|remote\s+hosts?|ssh\s+profiles?|model\s+(to|as)|change\s+(the\s+)?(config|setting|model|shortcut|status\s+bar|scroll\s+mode|chat\s+dialog)|set\s+(the\s+)?(config|setting|model|shortcut|status\s+bar|scroll\s+mode|chat\s+dialog))\b/i
const SESSION_STORE_INTENT_PATTERN = /\b(session|sessions)\b.*\b(store|git|ssh|repo|repository|remote|local|push|pull|sync|backup|rename|mv|delete|remove|purge|prune|clean|cleanup|older|expired|saved|list|info|details?|inspect)\b|\b(store|git|ssh|repo|repository|remote|local|push|pull|sync|backup|rename|mv|delete|remove|purge|prune|clean|cleanup|older|expired|saved|info|details?|inspect)\b.*\b(session|sessions)\b|\bsession[\s_-]?store\b/i
const PEER_OVERRIDE_PATTERN = /\b(peer|peers|other\s+(hal|shell|shells|terminal|terminals|session|sessions)|another\s+(hal|shell|terminal|session)|active\s+(hal|shell|shells|session|sessions)|pid\s*\d+)\b/i
const SHELL_CONTROL_INTENT_PATTERN = /\b(clear\s+(the\s+)?(chat|conversation|window|history)|reset\s+(the\s+)?chat|reload\s+hal|restart\s+hal|exit\s+hal|quit\s+hal|close\s+hal|shortcuts?|keybindings?|slash\s+commands?|help\s+menu|what\s+commands|update\s+hal|upgrade\s+hal|install\s+update|notify|notification|banner|status\s+banner|show\s+(a\s+)?banner|clear\s+(the\s+)?banner|dismiss\s+(the\s+)?banner|(?:hal|status)\s+messages?|state\s+changes?|message\s+log|(?:move|switch|put|toggle)\s+(?:the\s+)?(?:status\s+bar|tabs?)(?:\s+to\s+(?:the\s+)?(top|bottom))?)\b/i
const RECIPE_TEACHING_PATTERN = /\b((?:when(?:ever)?|if)\s+i\s+(?:ask|say|tell|type|prompt)\b|this\s+is\s+how\s+i\b|here'?s?\s+how\s+i\b|remember\s+how\s+(?:i|to)\b|teach\s+you\b|(?:save|add|create|define|register)\s+(?:a\s+|this\s+|the\s+|new\s+)?(?:recipe|trick|macro|shortcut)\b|save\s+(?:this|a)\s+command\b)/i
const RECIPE_INTENT_PATTERN = /\b(recipe|recipes|trick|tricks|macro|macros|shortcut|shortcuts|this\s+is\s+how\s+i|here'?s?\s+how\s+i|remember\s+how\s+(i|to)|teach\s+you|save\s+(this|a)\s+(command|recipe)|when(ever)?\s+i\s+(ask|say|tell|type|prompt)|if\s+i\s+(ask|say|tell|type|prompt)\s+(you\s+)?(to\s+)?.*(run|execute|do)|you\s+should\s+(simply\s+|just\s+)?(run|execute))\b/i
const TAB_INTENT_PATTERN = /\b(tab|tabs|split|vsplit|unsplit|side\s+by\s+side)\b/i
const PURE_TAB_ACTION_PATTERN = /\b(add|open|create|new|switch|go\s+to|next|prev|previous|move|shift|reorder|close|remove|kill|list|show|split|vsplit|unsplit)\b.*\b(tab|tabs|split|pane)\b|\b(tab|tabs)\b.*\b(add|open|create|new|switch|next|prev|previous|move|shift|reorder|close|remove|kill|list|show|split|vsplit|unsplit|side\s+by\s+side)\b|\b(unsplit|vsplit|split)\b/i
const COMMAND_IN_TAB_PATTERN = /\b(run|exec|execute|running|start|launch)\b/i

export function isRecipeTeachingIntent(input: string): boolean {
  return RECIPE_TEACHING_PATTERN.test(input || '')
}

export function selectToolsForInput<T extends { name: string }>(
  tools: T[],
  options: ToolSelectionOptions
): T[] {
  const input = options.input || ''
  const includeHistory = HISTORY_INTENT_PATTERN.test(input)
  const includePermissions = PERMISSION_INTENT_PATTERN.test(input)
  const includeRoutines = ROUTINE_INTENT_PATTERN.test(input) || isRoutineCreationIntent(input)
  const includePeers = PEER_EXPLICIT_INTENT_PATTERN.test(input) ||
    (Boolean(options.hasActivePeers) && PEER_CONTEXTUAL_INTENT_PATTERN.test(input))
  const includeSkillManagement = SKILL_INTENT_PATTERN.test(input)
  const includeSkillRead = includeSkillManagement || Boolean(options.hasInstalledSkills)
  const includeSecurity = SECURITY_INTENT_PATTERN.test(input)
  const includePersonality = PERSONALITY_INTENT_PATTERN.test(input)
  const includeConfig = CONFIG_INTENT_PATTERN.test(input)
  const includeSessionStore = SESSION_STORE_INTENT_PATTERN.test(input)
  const isPureSessionStoreAction = includeSessionStore && !PEER_OVERRIDE_PATTERN.test(input)
  const includeShellControl = SHELL_CONTROL_INTENT_PATTERN.test(input)
  const isTeachingRecipe = isRecipeTeachingIntent(input)
  const includeRecipeManagement = isTeachingRecipe || RECIPE_INTENT_PATTERN.test(input)
  const includeRecipeRun = !isTeachingRecipe && (includeRecipeManagement || Boolean(options.hasRecipes))
  const includeTabs = TAB_INTENT_PATTERN.test(input)
  const isPureTabAction = includeTabs && PURE_TAB_ACTION_PATTERN.test(input) && !COMMAND_IN_TAB_PATTERN.test(input)

  return tools.filter((tool) => {
    const name = tool.name
    if ((isTeachingRecipe || isPureTabAction) && name === 'execute_command') return false
    if ((isPureTabAction || isPureSessionStoreAction) && PEER_TOOLS.has(name)) return false
    if (!OPTIONAL_TOOLS.has(name)) return true
    if (INTERNAL_ROUTINE_TOOLS.has(name)) return false
    if (HISTORY_TOOLS.has(name)) return includeHistory
    if (PERMISSION_TOOLS.has(name)) return includePermissions
    if (ROUTINE_TOOLS.has(name)) return includeRoutines
    if (PEER_TOOLS.has(name)) return includePeers
    if (SKILL_MANAGEMENT_TOOLS.has(name)) return includeSkillManagement
    if (name === SKILL_READ_TOOL) return includeSkillRead
    if (SECURITY_TOOLS.has(name)) return includeSecurity
    if (PERSONALITY_TOOLS.has(name)) return includePersonality
    if (CONFIG_TOOLS.has(name)) return includeConfig
    if (SESSION_STORE_TOOLS.has(name)) return includeSessionStore
    if (SHELL_CONTROL_TOOLS.has(name)) return includeShellControl
    if (RECIPE_MANAGEMENT_TOOLS.has(name)) return includeRecipeManagement
    if (name === RECIPE_RUN_TOOL) return includeRecipeRun
    if (TAB_TOOLS.has(name)) return includeTabs
    return false
  })
}
