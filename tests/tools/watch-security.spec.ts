import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { getSecurityTools, stopSecurityServicesForReload } from '../../src/tools/security'
import { startWatchService } from '../../src/watch/service'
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
    const logsRaw = await logsTool.invoke({ limit: 5, watcher: 'processes' })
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

  it('requires confirmation and fails closed for mutating security and watch tools', async () => {
    const autoTools = Object.fromEntries(
      getSecurityTools({ config: {}, autonomous: true }).map(t => [t.name, t])
    )
    await expect(autoTools.security_watch_control.invoke({ action: 'disable' })).rejects.toThrow(/autonomous mode/)
    await expect(autoTools.security_watch_control.invoke({ action: 'stop' })).rejects.toThrow(/autonomous mode/)
    await expect(autoTools.cve_service_control.invoke({ action: 'disable' })).rejects.toThrow(/autonomous mode/)
    await expect(autoTools.cve_service_control.invoke({ action: 'stop' })).rejects.toThrow(/autonomous mode/)
    await expect(autoTools.security_watch_baseline.invoke({ action: 'update' })).rejects.toThrow(/autonomous mode/)
    await expect(autoTools.security_watch_logs.invoke({ action: 'clear' })).rejects.toThrow(/autonomous mode/)
    await expect(autoTools.security_watch_ignore.invoke({ fingerprint: 'ports:tcp:127.0.0.1:9999:node' })).rejects.toThrow(/autonomous mode/)
    await expect(autoTools.ignore_cve.invoke({ id: 'CVE-2026-0001' })).rejects.toThrow(/autonomous mode/)

    const noInteractionTools = Object.fromEntries(
      getSecurityTools({ config: {} }).map(t => [t.name, t])
    )
    await expect(noInteractionTools.security_watch_control.invoke({ action: 'disable' })).rejects.toThrow(/confirmation is unavailable/)
    await expect(noInteractionTools.cve_service_control.invoke({ action: 'stop' })).rejects.toThrow(/confirmation is unavailable/)
    await expect(noInteractionTools.security_watch_baseline.invoke({ action: 'update' })).rejects.toThrow(/confirmation is unavailable/)
    await expect(noInteractionTools.security_watch_logs.invoke({ action: 'clear' })).rejects.toThrow(/confirmation is unavailable/)
    await expect(noInteractionTools.security_watch_ignore.invoke({ fingerprint: 'ports:tcp:127.0.0.1:9999:node' })).rejects.toThrow(/confirmation is unavailable/)
    await expect(noInteractionTools.ignore_cve.invoke({ id: 'CVE-2026-0001' })).rejects.toThrow(/confirmation is unavailable/)

    const deniedTools = Object.fromEntries(
      getSecurityTools({
        config: {},
        interaction: {
          ask: async () => null,
          confirm: async () => false,
          write: () => {},
          writeLine: () => {}
        }
      }).map(t => [t.name, t])
    )
    expect(JSON.parse(await deniedTools.security_watch_control.invoke({ action: 'disable' })).cancelled).toBe(true)
    expect(JSON.parse(await deniedTools.security_watch_control.invoke({ action: 'stop' })).cancelled).toBe(true)
    expect(JSON.parse(await deniedTools.cve_service_control.invoke({ action: 'disable' })).cancelled).toBe(true)
    expect(JSON.parse(await deniedTools.cve_service_control.invoke({ action: 'stop' })).cancelled).toBe(true)
    expect(JSON.parse(await deniedTools.security_watch_baseline.invoke({ action: 'update' })).cancelled).toBe(true)
    expect(JSON.parse(await deniedTools.security_watch_logs.invoke({ action: 'clear' })).cancelled).toBe(true)
    expect(JSON.parse(await deniedTools.security_watch_ignore.invoke({ fingerprint: 'ports:tcp:127.0.0.1:9999:node' })).cancelled).toBe(true)
    expect(JSON.parse(await deniedTools.ignore_cve.invoke({ id: 'CVE-2026-0001' })).cancelled).toBe(true)

    // Approved paths for mutating security/watch/cve tools in isolated temp HAL_CONFIG
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-sec-tools-'))
    const cfgPath = path.join(tmpDir, 'config.yaml')
    fs.writeFileSync(cfgPath, 'security:\n  enabled: true\n', 'utf8')
    const prevHal = process.env.HAL_CONFIG
    process.env.HAL_CONFIG = tmpDir
    try {
      const approvedTools = Object.fromEntries(
        getSecurityTools({
          configPath: cfgPath,
          interaction: {
            ask: async () => 'y',
            confirm: async () => true,
            write: () => {},
            writeLine: () => {}
          }
        }).map(t => [t.name, t])
      )
      expect(JSON.parse(await approvedTools.cve_service_control.invoke({ action: 'enable' })).enabled).toBe(true)
      expect(JSON.parse(await approvedTools.cve_service_control.invoke({ action: 'disable' })).enabled).toBe(false)
      expect(JSON.parse(await approvedTools.cve_service_control.invoke({ action: 'stop' })).stopped).toBe(false)
      expect(JSON.parse(await approvedTools.security_watch_control.invoke({ action: 'enable' })).enabled).toBe(true)
      expect(JSON.parse(await approvedTools.security_watch_control.invoke({ action: 'disable' })).enabled).toBe(false)
      expect(JSON.parse(await approvedTools.security_watch_control.invoke({ action: 'stop' })).stopped).toBe(false)
      expect(JSON.parse(await approvedTools.ignore_cve.invoke({ id: 'CVE-2026-9999', reason: 'test' })).added).toBe(true)
      expect(JSON.parse(await approvedTools.security_watch_baseline.invoke({ action: 'show' })).exists).toBe(false)
      expect(JSON.parse(await approvedTools.security_watch_baseline.invoke({ action: 'update' })).updated).toBe(true)
      expect(JSON.parse(await approvedTools.security_watch_baseline.invoke({ action: 'show' })).exists).toBe(true)
      expect(JSON.parse(await approvedTools.security_watch_logs.invoke({ action: 'clear' })).removed).toBeGreaterThanOrEqual(0)
    } finally {
      if (prevHal !== undefined) process.env.HAL_CONFIG = prevHal
      else delete process.env.HAL_CONFIG
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('stops running background security services on reload unless disabled via env', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-reload-svc-'))
    const scriptPath = path.join(tmpDir, 'dummy-hal.mjs')
    fs.writeFileSync(scriptPath, 'setInterval(() => {}, 1000)\n', 'utf8')

    const prevDisableWatch = process.env.HAL_DISABLE_SECURITY_WATCH
    const prevDisableCve = process.env.HAL_DISABLE_CVE_CHECK
    try {
      delete process.env.HAL_DISABLE_SECURITY_WATCH
      delete process.env.HAL_DISABLE_CVE_CHECK

      const started = startWatchService({ halDir: tmpDir, config: {}, entryScript: scriptPath })
      expect(started.started).toBe(true)

      const res = stopSecurityServicesForReload(tmpDir)
      expect(res.watchStopped).toBe(true)
      expect(res.cveStopped).toBe(false)

      process.env.HAL_DISABLE_SECURITY_WATCH = '1'
      process.env.HAL_DISABLE_CVE_CHECK = '1'
      const skipped = stopSecurityServicesForReload(tmpDir)
      expect(skipped).toEqual({ cveStopped: false, watchStopped: false })
    } finally {
      if (prevDisableWatch === undefined) delete process.env.HAL_DISABLE_SECURITY_WATCH
      else process.env.HAL_DISABLE_SECURITY_WATCH = prevDisableWatch
      if (prevDisableCve === undefined) delete process.env.HAL_DISABLE_CVE_CHECK
      else process.env.HAL_DISABLE_CVE_CHECK = prevDisableCve
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
