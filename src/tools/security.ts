import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import {
  checkCommandSecurity,
  SecurityCheckResult
} from '../security'
import {
  Config,
  loadConfig,
  setConfigValue
} from '../config'
import {
  getCachedCveSummary,
  ignoreCveId,
  runCveScan,
  unignoreCveId
} from '../cve'
import {
  clearCveServiceLogs,
  getCveServiceStatus,
  readCveServiceLogs,
  startCveService,
  stopCveService
} from '../cve/service'
import {
  buildWatchBaseline,
  clearWatchLogs,
  ignoreWatchFingerprint,
  readWatchBaseline,
  readWatchLogs,
  runWatchSweep,
  WatchCollectorId,
  WatchSeverity
} from '../watch'
import {
  getWatchServiceStatus,
  startWatchService,
  stopWatchService
} from '../watch/service'

import type { InteractionHandler } from '../interaction'
import {
  promptAndSignSecurityState,
  verifySecurityState
} from '../signing'

export interface SecurityToolContext {
  config?: Config
  configPath?: string
  getCwd?: () => string
  interaction?: InteractionHandler
  autonomous?: boolean
}

async function requireSecurityApproval(
  context: SecurityToolContext,
  action: string,
  target: string
): Promise<boolean> {
  if (context.autonomous) {
    throw new Error(`Refused to ${action} (${target}) in autonomous mode.`)
  }
  if (!context.interaction) {
    throw new Error(`Refused to ${action} (${target}): interactive confirmation is unavailable.`)
  }
  return context.interaction.confirm(`Allow Hal to ${action} (${target})?`, false)
}

export function getAllSecurityServicesStatus(options: {
  configPath?: string
} = {}) {
  return {
    cve: getCveServiceStatus({ configPath: options.configPath }),
    watch: getWatchServiceStatus({ configPath: options.configPath }),
    signing: verifySecurityState({ configPath: options.configPath })
  }
}

export function stopSecurityServicesForReload(halDir?: string): {
  cveStopped: boolean
  watchStopped: boolean
} {
  const cveStopped = process.env.HAL_DISABLE_CVE_CHECK !== '1'
    ? stopCveService(halDir).stopped
    : false
  const watchStopped = process.env.HAL_DISABLE_SECURITY_WATCH !== '1'
    ? stopWatchService(halDir).stopped
    : false
  return { cveStopped, watchStopped }
}

export function getSecurityTools(context: SecurityToolContext = {}) {
  const checkCommandSecurityTool = tool(
    async ({ command }): Promise<string> => {
      const config = context.config ?? loadConfig(context.configPath)
      const result: SecurityCheckResult = checkCommandSecurity(command, config)

      return JSON.stringify({
        isSafe: result.isSafe,
        riskLevel: result.riskLevel,
        warningSummary: result.warningSummary,
        normalizedCommand: result.normalizedCommand,
        issues: result.issues.map(i => ({
          type: i.type,
          risk: i.risk,
          message: i.message,
          character: i.character,
          codePoint: i.codePoint,
          resembles: i.resembles
        }))
      }, null, 2)
    },
    {
      name: 'check_command_security',
      description: 'Evaluates a shell command or pasted text for security risks, including destructive commands, homoglyph attacks (confusable unicode characters), invisible characters, Trojan Source bidi overrides, pastejacking, or unsafe execution patterns.',
      schema: z.object({
        command: z.string().describe('The shell command string to evaluate for security risks')
      })
    }
  )

  const checkWorkspaceCvesTool = tool(
    async ({ workspacePath, includeToolchain, includeBrew }): Promise<string> => {
      const targetWorkspace = workspacePath?.trim() || context.getCwd?.() || process.cwd()
      const report = runCveScan({
        workspacePath: targetWorkspace,
        includeToolchain,
        includeBrew,
        config: context.config,
        configPath: context.configPath
      })

      if (!report.osvScanner.available) {
        return JSON.stringify({
          osvScannerAvailable: false,
          binaryPath: report.osvScanner.binaryPath,
          installHint: report.osvScanner.installHint,
          disableHint: report.osvScanner.disableHint
        }, null, 2)
      }

      return JSON.stringify({
        osvScannerAvailable: true,
        workspacePath: report.workspacePath,
        scannedAt: report.scannedAt,
        totalFindings: report.totalFindings,
        newFindingsCount: report.newFindings.length,
        ignoredCount: report.ignoredCount,
        workspaceFindings: report.workspaceFindings,
        toolchainFindings: report.toolchainFindings
      }, null, 2)
    },
    {
      name: 'check_workspace_cves',
      description: 'Run an osv-scanner CVE/vulnerability security check on the current workspace (lockfiles/manifests) and local toolchain (node, npm, typescript, python, git, docker, brew packages).',
      schema: z.object({
        workspacePath: z.string().optional().describe('Optional workspace directory path; defaults to the current Hal session working directory'),
        includeToolchain: z.boolean().optional().describe('Whether to scan local toolchain versions (node, npm, tsc, python3, git, docker)'),
        includeBrew: z.boolean().optional().describe('Whether to scan installed Homebrew packages')
      })
    }
  )

  const listWorkspaceCvesTool = tool(
    async ({ workspacePath }): Promise<string> => {
      const targetWorkspace = workspacePath?.trim() || context.getCwd?.() || process.cwd()
      const summary = getCachedCveSummary({
        workspacePath: targetWorkspace,
        config: context.config,
        configPath: context.configPath
      })

      return JSON.stringify({
        workspacePath: targetWorkspace,
        osvScannerAvailable: summary.osvScannerAvailable ?? null,
        lastScannedAt: summary.lastScannedAt ?? null,
        totalFindings: summary.workspaceFindings.length + summary.toolchainFindings.length,
        workspaceFindings: summary.workspaceFindings,
        toolchainFindings: summary.toolchainFindings
      }, null, 2)
    },
    {
      name: 'list_workspace_cves',
      description: 'List cached CVE/vulnerability findings for the current workspace and local toolchain from previous background scans.',
      schema: z.object({
        workspacePath: z.string().optional().describe('Optional workspace directory path; defaults to the current Hal session working directory')
      })
    }
  )

  const ignoreCveTool = tool(
    async ({ id, reason }): Promise<string> => {
      if (!await requireSecurityApproval(context, 'ignore CVE', id)) {
        return JSON.stringify({ cancelled: true, id }, null, 2)
      }
      const result = ignoreCveId(id, reason)
      await promptAndSignSecurityState(context.interaction, { configPath: context.configPath })
      return JSON.stringify(result, null, 2)
    },
    {
      name: 'ignore_cve',
      description: 'Ignore a specific CVE or GHSA identifier (e.g. CVE-2026-1234 or GHSA-xxxx-xxxx-xxxx) so it is excluded from future CVE alerts.',
      schema: z.object({
        id: z.string().describe('The CVE or GHSA identifier to ignore'),
        reason: z.string().optional().describe('Optional reason for ignoring this vulnerability')
      })
    }
  )

  const cveServiceControlTool = tool(
    async ({ action }): Promise<string> => {
      if (action === 'enable') {
        const res = setConfigValue('security.cve.enabled', true, context.configPath)
        return JSON.stringify({ enabled: true, message: res.message }, null, 2)
      }
      if (action === 'disable') {
        if (!await requireSecurityApproval(context, 'disable CVE background service', 'security.cve.enabled=false')) {
          return JSON.stringify({ cancelled: true, action }, null, 2)
        }
        const res = setConfigValue('security.cve.enabled', false, context.configPath)
        const stopRes = stopCveService()
        return JSON.stringify({ enabled: false, message: res.message, service: stopRes }, null, 2)
      }
      if (action === 'start') {
        return JSON.stringify(startCveService({
          config: context.config,
          configPath: context.configPath
        }), null, 2)
      }
      if (action === 'stop') {
        if (!await requireSecurityApproval(context, 'stop CVE background service', 'cve_service')) {
          return JSON.stringify({ cancelled: true, action }, null, 2)
        }
        return JSON.stringify(stopCveService(), null, 2)
      }
      return JSON.stringify(getCveServiceStatus({
        config: context.config,
        configPath: context.configPath
      }), null, 2)
    },
    {
      name: 'cve_service_control',
      description: 'Inspect status, start, stop, enable, or disable the external Hal background CVE scanning service.',
      schema: z.object({
        action: z.enum(['status', 'start', 'stop', 'enable', 'disable']).describe('Action to perform on the background CVE service')
      })
    }
  )

  const securityWatchControlTool = tool(
    async ({ action, watchers }): Promise<string> => {
      if (action === 'enable') {
        const res = setConfigValue('security.watch.enabled', true, context.configPath)
        return JSON.stringify({ enabled: true, message: res.message }, null, 2)
      }
      if (action === 'disable') {
        if (!await requireSecurityApproval(context, 'disable security watch service', 'security.watch.enabled=false')) {
          return JSON.stringify({ cancelled: true, action }, null, 2)
        }
        const res = setConfigValue('security.watch.enabled', false, context.configPath)
        const stopRes = stopWatchService()
        return JSON.stringify({ enabled: false, message: res.message, service: stopRes }, null, 2)
      }
      if (action === 'start') {
        return JSON.stringify(startWatchService({
          config: context.config,
          configPath: context.configPath
        }), null, 2)
      }
      if (action === 'stop') {
        if (!await requireSecurityApproval(context, 'stop security watch service', 'watch_service')) {
          return JSON.stringify({ cancelled: true, action }, null, 2)
        }
        return JSON.stringify(stopWatchService(), null, 2)
      }
      if (action === 'once') {
        const res = await runWatchSweep({
          config: context.config,
          configPath: context.configPath,
          watchers: watchers as WatchCollectorId[] | undefined
        })
        return JSON.stringify(res, null, 2)
      }
      return JSON.stringify(getWatchServiceStatus({
        config: context.config,
        configPath: context.configPath
      }), null, 2)
    },
    {
      name: 'security_watch_control',
      description: 'Inspect status, start, stop, enable, disable, or run an immediate sweep of the Hal security watcher (monitors listening ports, auth logs, persistence mechanisms, and suspicious processes).',
      schema: z.object({
        action: z.enum(['status', 'start', 'stop', 'enable', 'disable', 'once']).describe('Action to perform on the security watch service'),
        watchers: z.array(z.enum(['ports', 'auth', 'persistence', 'processes'])).optional().describe('Optional subset of watchers to run when action is "once"')
      })
    }
  )

  const securityWatchLogsTool = tool(
    async ({ action, limit, severity, watcher, olderThanDays }): Promise<string> => {
      if (action === 'clear') {
        const scope = olderThanDays !== undefined ? `older than ${olderThanDays} days` : 'all events'
        if (!await requireSecurityApproval(context, 'clear security watch logs', scope)) {
          return JSON.stringify({ cancelled: true, action }, null, 2)
        }
        return JSON.stringify(clearWatchLogs({ olderThanDays }), null, 2)
      }
      const events = readWatchLogs({
        limit: limit ?? 50,
        severity: severity as WatchSeverity | undefined,
        watcher: watcher as WatchCollectorId | undefined
      })
      return JSON.stringify({
        count: events.length,
        events
      }, null, 2)
    },
    {
      name: 'security_watch_logs',
      description: 'Read or clear recorded security watch events (new listening ports, SSH/sudo auth anomalies, persistence changes, suspicious processes).',
      schema: z.object({
        action: z.enum(['read', 'clear']).optional().describe('Whether to read or clear logs (default: read)'),
        limit: z.number().int().positive().optional().describe('Maximum number of recent events to return (default: 50)'),
        severity: z.enum(['info', 'low', 'medium', 'high', 'critical']).optional().describe('Minimum severity filter'),
        watcher: z.enum(['ports', 'auth', 'persistence', 'processes']).optional().describe('Filter by watcher name'),
        olderThanDays: z.number().nonnegative().optional().describe('When action is "clear", only remove events older than this many days')
      })
    }
  )

  const securityWatchBaselineTool = tool(
    async ({ action }): Promise<string> => {
      if (action === 'update') {
        if (!await requireSecurityApproval(context, 'overwrite security watch baseline', 'baseline.json')) {
          return JSON.stringify({ cancelled: true, action }, null, 2)
        }
        const baseline = buildWatchBaseline({
          config: context.config,
          configPath: context.configPath
        })
        await promptAndSignSecurityState(context.interaction, { configPath: context.configPath })
        return JSON.stringify({
          updated: true,
          updatedAt: baseline.updatedAt,
          portsCount: baseline.ports.length,
          persistenceCount: baseline.persistence.length,
          knownAuthIpsCount: baseline.knownAuthIps.length
        }, null, 2)
      }
      const baseline = readWatchBaseline()
      if (!baseline) {
        return JSON.stringify({ exists: false }, null, 2)
      }
      return JSON.stringify({
        exists: true,
        ...baseline
      }, null, 2)
    },
    {
      name: 'security_watch_baseline',
      description: 'Show or update the known-good security watch baseline (listening ports, persistence entries, known auth IPs).',
      schema: z.object({
        action: z.enum(['show', 'update']).describe('Whether to show or update the security watch baseline')
      })
    }
  )

  const securityWatchIgnoreTool = tool(
    async ({ fingerprint, reason }): Promise<string> => {
      if (!await requireSecurityApproval(context, 'ignore security watch fingerprint', fingerprint)) {
        return JSON.stringify({ cancelled: true, fingerprint }, null, 2)
      }
      const res = ignoreWatchFingerprint(fingerprint, reason)
      await promptAndSignSecurityState(context.interaction, { configPath: context.configPath })
      return JSON.stringify(res, null, 2)
    },
    {
      name: 'security_watch_ignore',
      description: 'Ignore a specific security watch event fingerprint so it does not alert in future sweeps.',
      schema: z.object({
        fingerprint: z.string().describe('The event fingerprint to ignore'),
        reason: z.string().optional().describe('Optional reason for ignoring this event')
      })
    }
  )

  const securityStatusTool = tool(
    async (): Promise<string> => {
      return JSON.stringify(getAllSecurityServicesStatus({
        configPath: context.configPath
      }), null, 2)
    },
    {
      name: 'security_status',
      description: 'Get the combined status of all Hal security background services (CVE scanner and security watch).',
      schema: z.object({})
    }
  )

  const cveServiceLogsTool = tool(
    async ({ action, limit }): Promise<string> => {
      if (action === 'clear') {
        if (!await requireSecurityApproval(context, 'clear CVE scanner logs', 'cve-service/service.log')) {
          return JSON.stringify({ cancelled: true, action }, null, 2)
        }
        return JSON.stringify(clearCveServiceLogs(), null, 2)
      }
      const res = readCveServiceLogs({ limit: limit ?? 50 })
      return JSON.stringify({
        logFile: res.logFile,
        count: res.lines.length,
        lines: res.lines
      }, null, 2)
    },
    {
      name: 'cve_service_logs',
      description: 'Read or clear logs from the Hal background CVE scanner service.',
      schema: z.object({
        action: z.enum(['read', 'clear']).optional().describe('Whether to read or clear logs (default: read)'),
        limit: z.number().int().positive().optional().describe('Maximum number of recent log lines to return (default: 50)')
      })
    }
  )

  const unignoreCveTool = tool(
    async ({ id }): Promise<string> => {
      if (!await requireSecurityApproval(context, 'unignore CVE', id)) {
        return JSON.stringify({ cancelled: true, id }, null, 2)
      }
      const removed = unignoreCveId(id)
      await promptAndSignSecurityState(context.interaction, { configPath: context.configPath })
      return JSON.stringify({ id, removed }, null, 2)
    },
    {
      name: 'unignore_cve',
      description: 'Remove a CVE or GHSA identifier from the ignore list so it is reported in future scans (equivalent to hal security cve unignore <id>).',
      schema: z.object({
        id: z.string().describe('The CVE or GHSA identifier to unignore')
      })
    }
  )

  const securitySignTool = tool(
    async ({ action = 'verify' }: { action?: 'verify' | 'sign' }): Promise<string> => {
      const cfg = context.config ?? loadConfig(context.configPath)
      if (action === 'sign') {
        if (!await requireSecurityApproval(context, 're-sign Hal security policy and state', 'security-policy')) {
          return JSON.stringify({ cancelled: true, action }, null, 2)
        }
        const res = await promptAndSignSecurityState(context.interaction, { configPath: context.configPath })
        return JSON.stringify(res, null, 2)
      }
      const verification = verifySecurityState({ config: cfg, configPath: context.configPath })
      return JSON.stringify(verification, null, 2)
    },
    {
      name: 'security_sign',
      description: 'Verify Hal security policy/state signatures or re-sign pending security policy updates (equivalent to hal security sign [--verify] or /sign).',
      schema: z.object({
        action: z.enum(['verify', 'sign']).optional().describe('Whether to verify signatures or re-sign security state (default: verify)')
      })
    }
  )

  return [
    checkCommandSecurityTool,
    checkWorkspaceCvesTool,
    listWorkspaceCvesTool,
    ignoreCveTool,
    unignoreCveTool,
    cveServiceControlTool,
    cveServiceLogsTool,
    securityStatusTool,
    securitySignTool,
    securityWatchControlTool,
    securityWatchLogsTool,
    securityWatchBaselineTool,
    securityWatchIgnoreTool
  ]
}
