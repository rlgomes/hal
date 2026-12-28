import { Command } from 'commander'
import chalk from 'chalk'
import type { CveFinding } from './types'

export function formatFindingLine(finding: CveFinding): string {
  const sevColor = finding.severity === 'critical'
    ? chalk.bgRed.white
    : finding.severity === 'high'
      ? chalk.red
      : finding.severity === 'medium'
        ? chalk.yellow
        : chalk.gray
  const fixNote = finding.fixedVersions.length > 0
    ? chalk.green(` (fix: ${finding.fixedVersions.join(', ')})`)
    : ''
  const scoreNote = finding.cvssScore !== undefined ? ` [CVSS ${finding.cvssScore}]` : ''
  return `  ${sevColor(finding.severity.toUpperCase())} ${chalk.cyan(finding.displayId)}${scoreNote} ${finding.packageName}@${finding.packageVersion} (${finding.source}/${finding.ecosystem})${fixNote}\n    ${chalk.gray(finding.summary)}`
}

export function registerSecurityCveCommands(program: Command): void {
  const securityCmd = program
    .command('security')
    .description('Security checks and background CVE monitoring')

  const cveCmd = securityCmd
    .command('cve')
    .description('Check workspace and local toolchain CVEs via osv-scanner')

  cveCmd
    .command('check [workspace]')
    .description('Run an immediate CVE scan on the current or specified workspace and local toolchain')
    .option('--no-toolchain', 'Skip scanning local toolchain (node, npm, typescript, python, git, docker)')
    .option('--no-brew', 'Skip scanning Homebrew packages')
    .option('--json', 'Output machine-readable JSON')
    .action(async (workspace: string | undefined, opts: { toolchain?: boolean, brew?: boolean, json?: boolean }) => {
      const { runCveScan } = await import('./index')
      const report = runCveScan({
        workspacePath: workspace || process.cwd(),
        includeToolchain: opts.toolchain,
        includeBrew: opts.brew
      })

      if (opts.json) {
        console.log(JSON.stringify(report, null, 2))
        return
      }

      if (!report.osvScanner.available) {
        console.log(chalk.yellow(`osv-scanner is not installed (checked "${report.osvScanner.binaryPath}").`))
        console.log(chalk.cyan(report.osvScanner.installHint))
        console.log(chalk.gray(report.osvScanner.disableHint))
        return
      }

      console.log(chalk.bold(`CVE Scan (${report.workspacePath})`))
      if (report.totalFindings === 0) {
        console.log(chalk.green('No matching vulnerabilities found.'))
        return
      }

      if (report.workspaceFindings.length > 0) {
        console.log(chalk.bold(`\nWorkspace (${report.workspaceFindings.length}):`))
        for (const f of report.workspaceFindings) {
          console.log(formatFindingLine(f))
        }
      }
      if (report.toolchainFindings.length > 0) {
        console.log(chalk.bold(`\nToolchain & OS Packages (${report.toolchainFindings.length}):`))
        for (const f of report.toolchainFindings) {
          console.log(formatFindingLine(f))
        }
      }
    })

  cveCmd
    .command('list [workspace]')
    .description('Show cached CVE findings for the current or specified workspace')
    .option('--json', 'Output machine-readable JSON')
    .action(async (workspace: string | undefined, opts: { json?: boolean }) => {
      const { getCachedCveSummary } = await import('./index')
      const summary = getCachedCveSummary({
        workspacePath: workspace || process.cwd()
      })

      if (opts.json) {
        console.log(JSON.stringify(summary, null, 2))
        return
      }

      const all = [...summary.workspaceFindings, ...summary.toolchainFindings]
      if (all.length === 0) {
        console.log(chalk.green('No cached CVE findings for this workspace.'))
        if (summary.lastScannedAt) {
          console.log(chalk.gray(`Last scanned: ${summary.lastScannedAt}`))
        }
        return
      }

      console.log(chalk.bold(`Cached CVE Findings (${all.length}):`))
      for (const f of all) {
        console.log(formatFindingLine(f))
      }
    })

  cveCmd
    .command('ignore <id>')
    .description('Ignore a CVE or GHSA ID in future scans')
    .option('--reason <text>', 'Optional reason for ignoring this vulnerability')
    .action(async (id: string, opts: { reason?: string }) => {
      const { ignoreCveId } = await import('./index')
      const res = ignoreCveId(id, opts.reason)
      if (res.added) {
        console.log(chalk.green(`Ignored ${res.entry.id}.`))
      } else {
        console.log(chalk.yellow(`${res.entry.id} is already ignored.`))
      }
    })

  cveCmd
    .command('unignore <id>')
    .description('Remove a CVE or GHSA ID from the ignore list')
    .action(async (id: string) => {
      const { unignoreCveId } = await import('./index')
      const removed = unignoreCveId(id)
      if (removed) {
        console.log(chalk.green(`Removed ${id.trim().toUpperCase()} from ignored CVEs.`))
      } else {
        console.log(chalk.yellow(`${id.trim().toUpperCase()} was not in the ignored list.`))
      }
    })

  cveCmd
    .command('start')
    .description('Start the background CVE checking service')
    .action(async () => {
      const { startCveService } = await import('./service')
      const res = startCveService()
      console.log(res.started ? chalk.green(res.message) : chalk.yellow(res.message))
    })

  cveCmd
    .command('stop')
    .description('Stop the background CVE checking service')
    .action(async () => {
      const { stopCveService } = await import('./service')
      const res = stopCveService()
      console.log(res.stopped ? chalk.green(res.message) : chalk.yellow(res.message))
    })

  cveCmd
    .command('status')
    .description('Show status of the background CVE checking service')
    .option('--json', 'Output machine-readable JSON')
    .action(async (opts: { json?: boolean }) => {
      const { getCveServiceStatus } = await import('./service')
      const status = getCveServiceStatus()
      if (opts.json) {
        console.log(JSON.stringify(status, null, 2))
        return
      }
      console.log(chalk.bold('Hal CVE Background Service:'))
      console.log(`  Status:       ${status.running ? chalk.green(`running (PID ${status.pid})`) : chalk.yellow('stopped')}`)
      console.log(`  osv-scanner:  ${status.osvScannerAvailable ? chalk.green('available') : chalk.yellow('not installed')}`)
      console.log(`  Interval:     ${status.intervalMinutes}m`)
      console.log(`  Workspaces:   ${status.trackedWorkspaces.length}`)
      if (status.lastCycleAt) {
        console.log(`  Last cycle:   ${status.lastCycleAt}`)
      }
      if (status.logFile) {
        console.log(`  Log file:     ${chalk.gray(status.logFile)}`)
      }
    })

  cveCmd
    .command('enabled')
    .description('Enable CVE monitoring in config')
    .action(async () => {
      const { setConfigValue } = await import('../config')
      setConfigValue('security.cve.enabled', true)
      console.log(chalk.green('Enabled CVE monitoring.'))
    })

  cveCmd
    .command('disabled')
    .description('Disable CVE monitoring in config and stop the service if running')
    .action(async () => {
      const { setConfigValue } = await import('../config')
      setConfigValue('security.cve.enabled', false)
      const { stopCveService } = await import('./service')
      const stopRes = stopCveService()
      console.log(chalk.yellow(`Disabled CVE monitoring.${stopRes.stopped ? ` ${stopRes.message}` : ''}`))
    })

  cveCmd
    .command('logs')
    .description('View or clear background CVE scanner logs')
    .option('-n, --lines <count>', 'Maximum number of recent log lines to show', '50')
    .option('--clear', 'Clear recorded CVE scanner logs')
    .option('--json', 'Output machine-readable JSON')
    .action(async (opts: { lines?: string, clear?: boolean, json?: boolean }) => {
      const { clearCveServiceLogs, readCveServiceLogs } = await import('./service')
      if (opts.clear) {
        const res = clearCveServiceLogs()
        if (opts.json) {
          console.log(JSON.stringify(res, null, 2))
          return
        }
        console.log(res.cleared
          ? chalk.green(`Cleared CVE scanner logs (${res.logFile}).`)
          : chalk.gray('No CVE scanner log file to clear.'))
        return
      }
      const limit = Math.max(1, parseInt(opts.lines || '50', 10) || 50)
      const res = readCveServiceLogs({ limit })
      if (opts.json) {
        console.log(JSON.stringify({ logFile: res.logFile, count: res.lines.length, lines: res.lines }, null, 2))
        return
      }
      if (res.lines.length === 0) {
        console.log(chalk.green('No CVE scanner logs recorded yet.'))
        return
      }
      console.log(chalk.bold(`CVE Scanner Logs (${res.lines.length}):`))
      for (const line of res.lines) {
        console.log(`  ${line}`)
      }
    })

  cveCmd
    .command('run')
    .description('Run the CVE service loop in the foreground (used by the detached service)')
    .action(async () => {
      const { runCveServiceLoop } = await import('./service')
      runCveServiceLoop()
    })
}
