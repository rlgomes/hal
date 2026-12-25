import { describe, it, expect } from 'vitest'
import { getSecurityTools } from '../../src/tools/security'
import { selectToolsForInput } from '../../src/tools/router'

describe('security watch tools & routing', () => {
  it('exposes security watch tools and executes them cleanly', async () => {
    const tools = getSecurityTools({ config: {} })
    const names = tools.map(t => t.name)
    expect(names).toEqual(expect.arrayContaining([
      'security_watch_control',
      'security_watch_logs',
      'security_watch_baseline',
      'security_watch_ignore'
    ]))

    const statusTool = tools.find(t => t.name === 'security_watch_control')!
    const statusRaw = await statusTool.invoke({ action: 'status' })
    const status = JSON.parse(statusRaw)
    expect(typeof status.running).toBe('boolean')
    expect(Array.isArray(status.watchers)).toBe(true)

    const logsTool = tools.find(t => t.name === 'security_watch_logs')!
    const logsRaw = await logsTool.invoke({ limit: 5 })
    const logs = JSON.parse(logsRaw)
    expect(typeof logs.count).toBe('number')
    expect(Array.isArray(logs.events)).toBe(true)
  })

  it('routes security watch prompts to security tools and excludes unrelated tools', () => {
    const allTools = [
      { name: 'execute_command' },
      { name: 'security_watch_control' },
      { name: 'security_watch_logs' },
      { name: 'security_watch_baseline' },
      { name: 'security_watch_ignore' },
      { name: 'list_tabs' },
      { name: 'list_peer_sessions' }
    ]

    for (const prompt of [
      'start security watch',
      'check listening ports for suspicious activity',
      'show security watch logs',
      'update security baseline'
    ]) {
      const selected = selectToolsForInput(allTools, { input: prompt, hasActivePeers: true })
      const selectedNames = selected.map(t => t.name)
      expect(selectedNames).toContain('security_watch_control')
      expect(selectedNames).toContain('security_watch_logs')
      expect(selectedNames).not.toContain('list_tabs')
      expect(selectedNames).not.toContain('list_peer_sessions')
    }
  })
})
