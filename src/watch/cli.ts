import { Command } from 'commander'
import chalk from 'chalk'
import type { WatchCollectorId, WatchEvent, WatchSeverity } from './types'

export function formatEventLine(ev: WatchEvent): string {
  const sevColor = ev.severity === 'critical'
    ? chalk.bgRed.white
    : ev.severity === 'high'
      ? chalk.red
      : ev.severity === 'medium'
        ? chalk.yellow
        : chalk.gray
  return `  ${sevColor(ev.severity.toUpperCase())} [${chalk.cyan(ev.watcher)}] ${ev.title} ${chalk.gray(`(${ev.timestamp})`)}\n    ${chalk.gray(ev.details)}\n    ${chalk.gray(`fingerprint: ${ev.fingerprint}`)}`
}

export function registerSecurityWatchCommands(program: Command): void {
  const securityCmd = program.commands.find(c => c.name() === 'security')
    || program.command('security').description('Security checks and background monitoring')

  if (!securityCmd.commands.some(c => c.name() === 'status')) {
    securityCmd
      .command('status')
      .description('Show status of all Hal security services (CVE & Watch)')
      .option('--json', 'Output machine-readable JSON')
      .action(async (opts: { json?: boolean }) => {
        const { getAllSecurityServicesStatus } = await import('../tools/security')
        const status = getAllSecurityServicesStatus()
        if (opts.json) {
          console.log(JSON.stringify(status, null, 2))
          return
        }
        console.log(chalk.bold('Hal Security Services:'))
        console.log(`  CVE Service:   ${status.cve.running ? chalk.green(`running (PID ${status.cve.pid})`) : chalk.yellow('stopped')} (interval ${status.cve.intervalMinutes}m, osv-scanner: ${status.cve.osvScannerAvailable ? 'available' : 'not installed'}, workspaces: ${status.cve.trackedWorkspaces.length})`)
        console.log(`  Watch Service: ${status.watch.running ? chalk.green(`running (PID ${status.watch.pid})`) : chalk.yellow('stopped')} (interval ${status.watch.intervalSeconds}s, watchers: ${status.watch.watchers.join(', ') || 'none'})`)
        const signingText = !status.signing.enabled
          ? chalk.yellow('disabled (run "hal security sign init" to enable)')
          : status.signing.allValid
            ? chalk.green(`verified (${status.signing.mode}, ${status.signing.targets.length} artifacts)`)
            : chalk.red(`FAILED (${status.signing.mode}) — ${status.signing.summary}`)
        console.log(`  Policy Signing: ${signingText}`)
      })
  }

  const watchCmd = securityCmd
    .command('watch')
    .description('Monitor ports, auth logs, persistence mechanisms, and suspicious processes and notify in Hal')

  watchCmd
    .command('start')
    .description('Start the background security watch service')
    .action(async () => {
      const { startWatchService } = await import('./service')
      const res = startWatchService()
      console.log(res.started ? chalk.green(res.message) : chalk.yellow(res.message))
    })

  watchCmd
    .command('stop')
    .description('Stop the background security watch service')
    .action(async () => {
      const { stopWatchService } = await import('./service')
      const res = stopWatchService()
      console.log(res.stopped ? chalk.green(res.message) : chalk.yellow(res.message))
    })

  watchCmd
    .command('status')
    .description('Show status of the background security watch service')
    .option('--json', 'Output machine-readable JSON')
    .action(async (opts: { json?: boolean }) => {
      const { getWatchServiceStatus } = await import('./service')
      const status = getWatchServiceStatus()
      if (opts.json) {
        console.log(JSON.stringify(status, null, 2))
        return
      }
      console.log(chalk.bold('Hal Security Watch Service:'))
      console.log(`  Status:           ${status.running ? chalk.green(`running (PID ${status.pid})`) : chalk.yellow('stopped')}`)
      console.log(`  Watchers:         ${status.watchers.join(', ') || 'none'}`)
      console.log(`  Interval:         ${status.intervalSeconds}s`)
      console.log(`  Shell notify:     ${status.notifyInShell ? chalk.green('active (HAL_SHELL_SOCKET set)') : chalk.gray('inactive (not in Hal shell)')}`)
      if (status.lastCycleAt) {
        console.log(`  Last sweep:       ${status.lastCycleAt}`)
      }
      console.log(`  Events log:       ${chalk.gray(status.eventsFile)}`)
      console.log(`  Service log:      ${chalk.gray(status.logFile)}`)
    })

  watchCmd
    .command('run')
    .description('Run the security watch loop in the foreground')
    .action(async () => {
      const { runWatchServiceLoop } = await import('./service')
      runWatchServiceLoop()
    })

  watchCmd
    .command('once')
    .description('Run an immediate single security watch sweep')
    .option('-w, --watcher <id>', 'Run only a specific watcher (ports, auth, persistence, processes)')
    .option('--json', 'Output machine-readable JSON')
    .action(async (opts: { watcher?: string, json?: boolean }) => {
      const { runWatchSweep } = await import('./index')
      const watchers = opts.watcher ? [opts.watcher as WatchCollectorId] : undefined
      const res = await runWatchSweep({ watchers })
      if (opts.json) {
        console.log(JSON.stringify(res, null, 2))
        return
      }
      console.log(chalk.bold(`Security Watch Sweep (${res.watchersRun.join(', ')})`))
      if (res.events.length === 0) {
        console.log(chalk.green('No new security events detected.'))
        return
      }
      for (const ev of res.events) {
        console.log(formatEventLine(ev))
      }
    })

  watchCmd
    .command('logs')
    .description('View or clear recorded security watch events')
    .option('-n, --lines <count>', 'Maximum number of events to show', '50')
    .option('-s, --severity <level>', 'Minimum severity (info, low, medium, high, critical)')
    .option('-w, --watcher <id>', 'Filter by watcher (ports, auth, persistence, processes)')
    .option('--clear', 'Wipe all recorded security watch events')
    .option('--older-than <days>', 'Remove recorded events older than <days> days')
    .option('--json', 'Output machine-readable JSON')
    .action(async (opts: { lines?: string, severity?: string, watcher?: string, clear?: boolean, olderThan?: string, json?: boolean }) => {
      const { clearWatchLogs, readWatchLogs } = await import('./index')
      if (opts.clear || opts.olderThan !== undefined) {
        const olderThanDays = opts.olderThan !== undefined ? Number(opts.olderThan) : undefined
        const res = clearWatchLogs(olderThanDays !== undefined && Number.isFinite(olderThanDays) ? { olderThanDays } : {})
        if (opts.json) {
          console.log(JSON.stringify(res, null, 2))
          return
        }
        console.log(chalk.green(`Removed ${res.removed} security watch event(s) (${res.remaining} remaining).`))
        return
      }
      const limit = Math.max(1, parseInt(opts.lines || '50', 10) || 50)
      const events = readWatchLogs({
        limit,
        severity: opts.severity as WatchSeverity | undefined,
        watcher: opts.watcher as WatchCollectorId | undefined
      })
      if (opts.json) {
        console.log(JSON.stringify(events, null, 2))
        return
      }
      if (events.length === 0) {
        console.log(chalk.green('No matching security watch events recorded.'))
        return
      }
      console.log(chalk.bold(`Security Watch Events (${events.length}):`))
      for (const ev of events) {
        console.log(formatEventLine(ev))
      }
    })

  watchCmd
    .command('baseline [action]')
    .description('Show or update the known-good security watch baseline (show | update)')
    .option('--json', 'Output machine-readable JSON')
    .action(async (action = 'show', opts: { json?: boolean }) => {
      const { buildWatchBaseline, readWatchBaseline } = await import('./index')
      if (action === 'update') {
        const baseline = buildWatchBaseline()
        if (opts.json) {
          console.log(JSON.stringify(baseline, null, 2))
          return
        }
        console.log(chalk.green(`Updated security watch baseline (${baseline.ports.length} ports, ${baseline.persistence.length} persistence entries).`))
        return
      }
      const baseline = readWatchBaseline()
      if (!baseline) {
        console.log(chalk.yellow('No baseline recorded yet. Run "hal security watch baseline update" or "hal security watch once".'))
        return
      }
      if (opts.json) {
        console.log(JSON.stringify(baseline, null, 2))
        return
      }
      console.log(chalk.bold(`Security Watch Baseline (updated ${baseline.updatedAt}):`))
      console.log(`  Listening ports:      ${baseline.ports.length}`)
      console.log(`  Persistence entries:  ${baseline.persistence.length}`)
      console.log(`  Known auth IPs:       ${baseline.knownAuthIps.length}`)
    })

  watchCmd
    .command('ignore <fingerprint>')
    .description('Ignore a security watch event fingerprint in future sweeps')
    .option('--reason <text>', 'Optional reason for ignoring this fingerprint')
    .action(async (fingerprint: string, opts: { reason?: string }) => {
      const { ignoreWatchFingerprint } = await import('./index')
      const res = ignoreWatchFingerprint(fingerprint, opts.reason)
      if (res.added) {
        console.log(chalk.green(`Ignored fingerprint ${res.entry.fingerprint}.`))
      } else {
        console.log(chalk.yellow(`Fingerprint ${res.entry.fingerprint} is already ignored.`))
      }
    })

  watchCmd
    .command('enabled')
    .description('Enable security watch in config')
    .action(async () => {
      const { setConfigValue } = await import('../config')
      setConfigValue('security.watch.enabled', true)
      console.log(chalk.green('Enabled security watch.'))
    })

  watchCmd
    .command('disabled')
    .description('Disable security watch in config and stop the service if running')
    .action(async () => {
      const { setConfigValue } = await import('../config')
      setConfigValue('security.watch.enabled', false)
      const { stopWatchService } = await import('./service')
      const stopRes = stopWatchService()
      console.log(chalk.yellow(`Disabled security watch.${stopRes.stopped ? ` ${stopRes.message}` : ''}`))
    })
}
