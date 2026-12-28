import {
  describe,
  it,
  expect
} from 'vitest'
import { selectToolsForInput } from '../../src/tools/index'

const ALL_MOCK_TOOLS = [
  'execute_command',
  'read_console_screen',
  'store_memory',
  'search_memory',
  'search_command_history',
  'clear_command_history',
  'search_skills',
  'install_skill',
  'update_skills',
  'remove_skill',
  'list_skills',
  'read_skill_instructions',
  'create_routine',
  'save_routine',
  'cancel_routine',
  'list_routines',
  'get_routine',
  'clean_routine_logs',
  'list_peer_sessions',
  'inspect_peer_session',
  'get_peer_directory',
  'get_peer_active_command',
  'get_peer_history',
  'get_peer_info',
  'execute_peer_command',
  'check_command_security',
  'unignore_cve',
  'security_sign',
  'get_config',
  'set_config',
  'sync_config',
  'list_remotes',
  'save_recipe',
  'list_recipes',
  'delete_recipe',
  'set_recipe_auto_run',
  'get_recipe_logs',
  'add_allowed_command',
  'remove_allowed_command',
  'list_allowed_commands',
  'add_blocked_command',
  'remove_blocked_command',
  'list_blocked_commands'
].map((name) => ({ name }))

function selectedNames(
  input: string,
  extra: { hasInstalledSkills?: boolean, hasActivePeers?: boolean } = {}
): string[] {
  return selectToolsForInput(ALL_MOCK_TOOLS, { input, ...extra }).map((t) => t.name)
}

describe('selectToolsForInput', () => {
  it('binds only core tools for general shell and memory queries', () => {
    const names = selectedNames('list files in /tmp')
    expect(names).toEqual(['execute_command', 'read_console_screen', 'store_memory', 'search_memory'])
  })

  it('always binds read_console_screen for ambiguous prompts like "what is going on here"', () => {
    const names = selectedNames('what is going on here')
    expect(names).toContain('read_console_screen')
  })

  it('adds history tools only when prompt references command history', () => {
    const names = selectedNames('delete history older than a week')
    expect(names).toContain('search_command_history')
    expect(names).toContain('clear_command_history')
    expect(names).not.toContain('list_peer_sessions')
    expect(names).not.toContain('add_allowed_command')
  })

  it('adds permission tools for allow/block prompts', () => {
    const allowNames = selectedNames('always allow git status')
    const blockNames = selectedNames('block rm -rf')

    expect(allowNames).toContain('add_allowed_command')
    expect(allowNames).toContain('list_allowed_commands')
    expect(blockNames).toContain('add_blocked_command')
    expect(blockNames).toContain('list_blocked_commands')
    expect(allowNames).not.toContain('list_routines')
  })

  it('adds routine tools for routine/schedule prompts and omits internal creator tools', () => {
    const names = selectedNames('create a task to run echo "hello" every 5 minutes')
    expect(names).toContain('create_routine')
    expect(names).toContain('list_routines')
    expect(names).toContain('get_routine')
    expect(names).toContain('clean_routine_logs')
    expect(names).not.toContain('save_routine')
    expect(names).not.toContain('cancel_routine')
  })

  it('adds peer tools on explicit peer/session prompts or contextual prompts when peers are active', () => {
    const explicitNames = selectedNames('what are my other shells doing?')
    const contextualNoPeers = selectedNames('what is this terminal showing', { hasActivePeers: false })
    const contextualWithPeers = selectedNames('what is this terminal showing', { hasActivePeers: true })

    expect(explicitNames).toContain('list_peer_sessions')
    expect(explicitNames).toContain('execute_peer_command')
    expect(contextualNoPeers).not.toContain('list_peer_sessions')
    expect(contextualWithPeers).toContain('list_peer_sessions')
  })

  it('binds read_skill_instructions when skills are installed and full skill tools on skill queries', () => {
    const withInstalledSkills = selectedNames('what is the weather today', { hasInstalledSkills: true })
    const skillQuery = selectedNames('find a weather skill', { hasInstalledSkills: false })

    expect(withInstalledSkills).toContain('read_skill_instructions')
    expect(withInstalledSkills).not.toContain('search_skills')
    expect(withInstalledSkills).not.toContain('install_skill')

    expect(skillQuery).toContain('search_skills')
    expect(skillQuery).toContain('install_skill')
    expect(skillQuery).toContain('read_skill_instructions')
  })

  it('adds security tool on safety/security prompts', () => {
    const names = selectedNames('check this command for homoglyphs')
    expect(names).toContain('check_command_security')
  })

  it('preserves unknown/custom tools by default (fail-open)', () => {
    const tools = [...ALL_MOCK_TOOLS, { name: 'custom_plugin_tool' }]
    const names = selectToolsForInput(tools, { input: 'hello' }).map((t) => t.name)
    expect(names).toContain('custom_plugin_tool')
  })

  it('routes config sync, remotes, recipe logs/auto-run, and security sign/unignore prompts', () => {
    const configNames = selectedNames('sync my config and list configured remotes')
    expect(configNames).toContain('sync_config')
    expect(configNames).toContain('list_remotes')
    expect(configNames).not.toContain('list_peer_sessions')

    expect(selectedNames('set chat_dialog_mode to overlap')).toContain('set_config')

    const recipeNames = selectedNames('enable auto-run on recipe deploy and show recipe logs')
    expect(recipeNames).toContain('set_recipe_auto_run')
    expect(recipeNames).toContain('get_recipe_logs')

    const securityNames = selectedNames('verify security signatures and unignore CVE-2026-0001')
    expect(securityNames).toContain('security_sign')
    expect(securityNames).toContain('unignore_cve')
  })
})
