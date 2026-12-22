import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import {
  checkCommandSecurity,
  SecurityCheckResult
} from '../security'
import {
  Config,
  loadConfig
} from '../config'
import {
  getCachedCveSummary,
  ignoreCveId,
  runCveScan
} from '../cve'
import {
  getCveServiceStatus,
  startCveService,
  stopCveService
} from '../cve/service'

export interface SecurityToolContext {
  config?: Config
  configPath?: string
  getCwd?: () => string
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
      const result = ignoreCveId(id, reason)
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
      if (action === 'start') {
        return JSON.stringify(startCveService({
          config: context.config,
          configPath: context.configPath
        }), null, 2)
      }
      if (action === 'stop') {
        return JSON.stringify(stopCveService(), null, 2)
      }
      return JSON.stringify(getCveServiceStatus({
        config: context.config,
        configPath: context.configPath
      }), null, 2)
    },
    {
      name: 'cve_service_control',
      description: 'Inspect status, start, or stop the external Hal background CVE scanning service.',
      schema: z.object({
        action: z.enum(['status', 'start', 'stop']).describe('Action to perform on the background CVE service')
      })
    }
  )

  return [
    checkCommandSecurityTool,
    checkWorkspaceCvesTool,
    listWorkspaceCvesTool,
    ignoreCveTool,
    cveServiceControlTool
  ]
}
