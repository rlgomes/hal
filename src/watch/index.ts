import {
  Config,
  getHalDir,
  getWatchSecurityConfig,
  loadConfig
} from '../config'
import { verifySecurityState } from '../signing'
import {
  analyzeProcesses,
  collectAuthEvents,
  collectPersistenceSnapshot,
  collectPortsSnapshot,
  collectProcessesSnapshot,
  CollectorContext,
  diffPersistenceBaseline,
  diffPortsBaseline,
  filterPortEntries,
  PortsDiffOptions,
  WatchCommandRunner
} from './collectors'
import {
  appendWatchEvents,
  clearWatchLogs,
  ignoreWatchFingerprint,
  listIgnoredFingerprints,
  meetsSeverityThreshold,
  notifyHalShell,
  pruneWatchLogs,
  readWatchBaseline,
  readWatchLogs,
  severityRank,
  writeWatchBaseline
} from './state'
import type {
  WatchBaseline,
  WatchCollectorId,
  WatchEvent,
  WatchSeverity,
  WatchSweepResult
} from './types'

export * from './types'
export {
  clearWatchLogs,
  ignoreWatchFingerprint,
  listIgnoredFingerprints,
  notifyHalShell,
  readWatchBaseline,
  readWatchLogs,
  writeWatchBaseline
}

export interface WatchRunOptions {
  halDir?: string
  config?: Config
  configPath?: string
  watchers?: WatchCollectorId[]
  runner?: WatchCommandRunner
  platform?: NodeJS.Platform
  homeDir?: string
  socketPath?: string
  now?: () => Date
  notify?: boolean
  readProcessExe?: (pid: number) => string | null
}

function toPortsDiffOptions(watchConfig: ReturnType<typeof getWatchSecurityConfig>): PortsDiffOptions {
  return {
    allowedPorts: watchConfig.allowedPorts,
    ignoreLocalhost: watchConfig.ignoreLocalhost,
    ignoreLocalhostPrograms: watchConfig.ignoreLocalhostPrograms,
    ignoredPortPrograms: watchConfig.ignoredPortPrograms,
    ignoreEphemeralUdp: watchConfig.ignoreEphemeralUdp,
    ignoreEphemeralLocalhost: watchConfig.ignoreEphemeralLocalhost
  }
}

export function buildWatchBaseline(options: WatchRunOptions = {}): WatchBaseline {
  const halDir = options.halDir || getHalDir()
  const config = options.config || loadConfig(options.configPath)
  const watchConfig = getWatchSecurityConfig(config)
  const nowIso = (options.now ? options.now() : new Date()).toISOString()
  const ctx: CollectorContext = {
    runner: options.runner,
    platform: options.platform,
    homeDir: options.homeDir,
    now: options.now
  }
  const existing = readWatchBaseline(halDir)
  const baseline: WatchBaseline = {
    updatedAt: nowIso,
    ports: filterPortEntries(collectPortsSnapshot(ctx), toPortsDiffOptions(watchConfig)),
    persistence: collectPersistenceSnapshot(ctx),
    knownAuthIps: existing?.knownAuthIps || [],
    lastAuthTimestamp: existing?.lastAuthTimestamp
  }
  writeWatchBaseline(baseline, halDir)
  return baseline
}

function severityToColor(severity: WatchSeverity): 'yellow' | 'orange' | 'red' {
  if (severity === 'critical' || severity === 'high') return 'red'
  if (severity === 'medium') return 'orange'
  return 'yellow'
}

export function formatWatchBanner(events: WatchEvent[]): string | null {
  if (events.length === 0) return null
  const sorted = [...events].sort((a, b) => severityRank(b.severity) - severityRank(a.severity))
  const top = sorted[0]
  const extra = sorted.length > 1 ? ` (+${sorted.length - 1} more)` : ''
  return `[watch:${top.watcher}] ${top.title}${extra} • hal security watch logs`
}

export async function runWatchSweep(options: WatchRunOptions = {}): Promise<WatchSweepResult> {
  const halDir = options.halDir || getHalDir()
  const config = options.config || loadConfig(options.configPath)
  const watchConfig = getWatchSecurityConfig(config)
  const nowFn = options.now || (() => new Date())
  const nowIso = nowFn().toISOString()

  const enabledWatchers: WatchCollectorId[] = options.watchers && options.watchers.length > 0
    ? options.watchers
    : (['ports', 'auth', 'persistence', 'processes'] as WatchCollectorId[]).filter(w => watchConfig.watchers[w])

  let baseline = readWatchBaseline(halDir)
  let initializedBaseline = false
  const ctx: CollectorContext = {
    runner: options.runner,
    platform: options.platform,
    homeDir: options.homeDir,
    halDir,
    now: nowFn,
    allowedPorts: watchConfig.allowedPorts,
    ignoreLocalhost: watchConfig.ignoreLocalhost,
    ignoreLocalhostPrograms: watchConfig.ignoreLocalhostPrograms,
    ignoredProcessPrograms: watchConfig.ignoredProcessPrograms,
    ...(options.readProcessExe ? { readProcessExe: options.readProcessExe } : {})
  }

  if (!baseline) {
    baseline = {
      updatedAt: nowIso,
      ports: enabledWatchers.includes('ports')
        ? filterPortEntries(collectPortsSnapshot(ctx), toPortsDiffOptions(watchConfig))
        : [],
      persistence: enabledWatchers.includes('persistence') ? collectPersistenceSnapshot(ctx) : [],
      knownAuthIps: []
    }
    writeWatchBaseline(baseline, halDir)
    initializedBaseline = true

    const initEvent: WatchEvent = {
      id: `watch-init-${Date.now()}`,
      timestamp: nowIso,
      watcher: enabledWatchers[0] || 'ports',
      severity: 'info',
      title: 'Initialized security watch baseline',
      details: `Recorded ${baseline.ports.length} listening port(s) and ${baseline.persistence.length} persistence entry(s).`,
      fingerprint: 'watch:baseline-init'
    }
    appendWatchEvents([initEvent], halDir)

    return {
      ranAt: nowIso,
      initializedBaseline: true,
      watchersRun: enabledWatchers,
      events: [initEvent],
      notifiedCount: 0
    }
  }

  const rawEvents: WatchEvent[] = []
  let baselineDirty = false

  if (enabledWatchers.includes('ports')) {
    const currentPorts = collectPortsSnapshot(ctx)
    const portEvents = diffPortsBaseline(
      currentPorts,
      baseline.ports,
      toPortsDiffOptions(watchConfig),
      nowIso
    )
    if (portEvents.length > 0) {
      rawEvents.push(...portEvents)
    }
  }

  if (enabledWatchers.includes('persistence')) {
    const currentPersistence = collectPersistenceSnapshot(ctx)
    const persistenceEvents = diffPersistenceBaseline(currentPersistence, baseline.persistence, nowIso)
    if (persistenceEvents.length > 0) {
      rawEvents.push(...persistenceEvents)
    }
  }

  if (enabledWatchers.includes('auth')) {
    const authRes = collectAuthEvents(baseline, ctx)
    rawEvents.push(...authRes.events)
    if (authRes.latestTimestamp && authRes.latestTimestamp !== baseline.lastAuthTimestamp) {
      baseline.lastAuthTimestamp = authRes.latestTimestamp
      baselineDirty = true
    }
    if (authRes.updatedKnownAuthIps.length !== baseline.knownAuthIps.length) {
      baseline.knownAuthIps = authRes.updatedKnownAuthIps
      baselineDirty = true
    }
  }

  if (enabledWatchers.includes('processes')) {
    const currentProcesses = collectProcessesSnapshot(ctx)
    const processEvents = analyzeProcesses(
      currentProcesses,
      { ignoredProcessPrograms: watchConfig.ignoredProcessPrograms },
      nowIso
    )
    if (processEvents.length > 0) {
      rawEvents.push(...processEvents)
    }
  }

  if (baselineDirty) {
    baseline.updatedAt = nowIso
    writeWatchBaseline(baseline, halDir)
  }

  const signingCheck = verifySecurityState({ halDir, config })
  if (signingCheck.enabled && signingCheck.tampered) {
    rawEvents.push({
      id: `watch-signing-${Date.now()}`,
      timestamp: nowIso,
      watcher: 'persistence',
      severity: 'critical',
      title: 'Security policy/baseline signature verification failed',
      details: signingCheck.summary,
      fingerprint: 'watch:signing-tamper'
    })
  }

  const enforceSignedIgnores = signingCheck.enabled && signingCheck.tampered && signingCheck.mode === 'enforce'
  const ignoredSet = enforceSignedIgnores
    ? new Set<string>()
    : new Set([
      ...watchConfig.ignoredFingerprints,
      ...listIgnoredFingerprints(halDir).map(e => e.fingerprint)
    ])
  const events = rawEvents.filter(e => !ignoredSet.has(e.fingerprint))

  appendWatchEvents(events, halDir)
  pruneWatchLogs(watchConfig.logRetentionDays, halDir, nowFn().getTime())

  let notifiedCount = 0
  const shouldNotify = options.notify !== false && watchConfig.notify
  if (shouldNotify) {
    const alertable = events.filter(e => meetsSeverityThreshold(e.severity, watchConfig.notifyMinSeverity))
    const banner = formatWatchBanner(alertable)
    if (banner) {
      const topSeverity = alertable.reduce<WatchSeverity>(
        (best, cur) => (severityRank(cur.severity) > severityRank(best) ? cur.severity : best),
        alertable[0].severity
      )
      const sent = await notifyHalShell(banner, {
        socketPath: options.socketPath,
        color: severityToColor(topSeverity),
        ttlMs: 10000
      })
      if (sent) {
        notifiedCount = alertable.length
      }
    }
  }

  return {
    ranAt: nowIso,
    initializedBaseline,
    watchersRun: enabledWatchers,
    events,
    notifiedCount
  }
}
