import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach
} from 'vitest'
import { getPermissionTools } from '../../src/tools/permissions'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'

describe('Permission Tools', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-tools-perm-'))
  const tempConfigFile = path.join(tempDir, 'settings.yaml')

  beforeEach(() => {
    fs.writeFileSync(tempConfigFile, 'model: test-model\n')
  })

  afterEach(() => {
    if (fs.existsSync(tempConfigFile)) {
      fs.unlinkSync(tempConfigFile)
    }
  })

  it('provides all 6 permission and security command management tools', () => {
    const tools = getPermissionTools({ configPath: tempConfigFile })
    expect(tools.length).toBe(6)

    const toolNames = tools.map(t => t.name)
    expect(toolNames).toContain('add_allowed_command')
    expect(toolNames).toContain('remove_allowed_command')
    expect(toolNames).toContain('list_allowed_commands')
    expect(toolNames).toContain('add_blocked_command')
    expect(toolNames).toContain('remove_blocked_command')
    expect(toolNames).toContain('list_blocked_commands')

    tools.forEach(t => {
      expect(t.metadata?.breaksLoop).toBeFalsy()
    })
  })

  it('adds, lists, and removes allowed commands via tool invocation', async () => {
    const tools = getPermissionTools({
      configPath: tempConfigFile,
      interaction: {
        ask: async () => 'y',
        confirm: async () => true,
        write: () => {},
        writeLine: () => {}
      }
    })
    const toolsByName = Object.fromEntries(tools.map(t => [t.name, t]))

    // Initially list allowed commands
    const initialList = await toolsByName.list_allowed_commands.invoke({})
    expect(initialList).toContain('No custom auto-run commands configured')
    expect(initialList).toContain('Default read-only commands')

    // Add an allowed command
    const addResult = await toolsByName.add_allowed_command.invoke({ command: 'git status' })
    expect(addResult).toBe('Added "git status" to the allowed commands list.')

    // List after adding
    const listAfterAdd = await toolsByName.list_allowed_commands.invoke({})
    expect(listAfterAdd).toContain('Configured auto-run commands:')
    expect(listAfterAdd).toContain('git status')

    // Remove the allowed command
    const removeResult = await toolsByName.remove_allowed_command.invoke({ command: 'git status' })
    expect(removeResult).toBe('Removed "git status" from the allowed commands list.')

    // List after removing
    const listAfterRemove = await toolsByName.list_allowed_commands.invoke({})
    expect(listAfterRemove).toContain('No custom auto-run commands configured')
  })

  it('adds, lists, and removes blocked commands via tool invocation', async () => {
    const tools = getPermissionTools({
      configPath: tempConfigFile,
      interaction: {
        ask: async () => 'y',
        confirm: async () => true,
        write: () => {},
        writeLine: () => {}
      }
    })
    const toolsByName = Object.fromEntries(tools.map(t => [t.name, t]))

    // Initially list blocked commands
    const initialList = await toolsByName.list_blocked_commands.invoke({})
    expect(initialList).toBe('No blocked commands configured in settings.')

    // Add a blocked command
    const addResult = await toolsByName.add_blocked_command.invoke({ command: 'rm -rf /' })
    expect(addResult).toBe('Added "rm -rf /" to the blocked commands list.')

    // List after adding
    const listAfterAdd = await toolsByName.list_blocked_commands.invoke({})
    expect(listAfterAdd).toContain('Blocked commands:')
    expect(listAfterAdd).toContain('rm -rf /')

    // Remove the blocked command
    const removeResult = await toolsByName.remove_blocked_command.invoke({ command: 'rm -rf /' })
    expect(removeResult).toBe('Removed "rm -rf /" from the blocked commands list.')

    // List after removing
    const listAfterRemove = await toolsByName.list_blocked_commands.invoke({})
    expect(listAfterRemove).toBe('No blocked commands configured in settings.')
  })

  it('refuses dangerous allowlist entries, autonomous mutations, and unconfirmed interactive changes', async () => {
    const autoTools = Object.fromEntries(getPermissionTools({ configPath: tempConfigFile, autonomous: true }).map(t => [t.name, t]))
    await expect(autoTools.add_allowed_command.invoke({ command: 'git status' })).rejects.toThrow(/autonomous mode/)
    await expect(autoTools.add_blocked_command.invoke({ command: 'ls' })).rejects.toThrow(/autonomous mode/)

    const noInteractionTools = Object.fromEntries(getPermissionTools({ configPath: tempConfigFile }).map(t => [t.name, t]))
    await expect(noInteractionTools.add_allowed_command.invoke({ command: 'git status' })).rejects.toThrow(/confirmation is unavailable/)
    await expect(noInteractionTools.add_blocked_command.invoke({ command: 'ls' })).rejects.toThrow(/confirmation is unavailable/)

    const deniedTools = Object.fromEntries(getPermissionTools({
      configPath: tempConfigFile,
      interaction: {
        ask: async () => null,
        confirm: async () => false,
        write: () => {},
        writeLine: () => {}
      }
    }).map(t => [t.name, t]))

    await expect(deniedTools.add_allowed_command.invoke({ command: 'rm -rf /' })).rejects.toThrow(/Refused to allow/)
    expect(await deniedTools.add_allowed_command.invoke({ command: 'git status' })).toContain('Cancelled')
    expect(await deniedTools.remove_allowed_command.invoke({ command: 'git status' })).toContain('Cancelled')
    expect(await deniedTools.add_blocked_command.invoke({ command: 'rm -rf /' })).toContain('Cancelled')
    expect(await deniedTools.remove_blocked_command.invoke({ command: 'rm -rf /' })).toContain('Cancelled')

    const approvedTools = Object.fromEntries(getPermissionTools({
      configPath: tempConfigFile,
      interaction: {
        ask: async () => 'y',
        confirm: async () => true,
        write: () => {},
        writeLine: () => {}
      }
    }).map(t => [t.name, t]))
    expect(await approvedTools.add_allowed_command.invoke({ command: 'git status' })).toContain('Added "git status"')
    expect(await approvedTools.remove_allowed_command.invoke({ command: 'git status' })).toContain('Removed "git status"')
  })
})
