import * as fs from 'fs'
import chalk from 'chalk'
import {
  VoiceClientTimings,
  VoiceDaemonTimings,
  VoiceResponse
} from './types'

export interface VoiceTimingRow {
  label: string
  durationMs: number
  detail?: string
}

export interface VoiceDaemonDebugOptions {
  enabled: boolean
  writeToStdout?: boolean
  logFilePath?: string
}

export function isVoiceDebugEnabled(explicitDebug?: boolean): boolean {
  return Boolean(explicitDebug || process.env.DEBUG)
}

export function roundMs(ms: number): number {
  return Math.round(ms * 100) / 100
}

export function formatMs(ms: number): string {
  return `${ms.toFixed(2)}ms`
}

function formatPct(partMs: number, totalMs: number): string {
  const pct = totalMs > 0 ? Math.min(100, Math.max(0, (partMs / totalMs) * 100)) : 0
  return `${pct.toFixed(1)}%`
}

function formatTimingRow(label: string, durationMs: number, totalMs: number, detail?: string): string {
  const minWidth = 64
  const fullLabel = detail ? `${label} (${detail})` : label
  const paddedLabel = fullLabel.padEnd(minWidth, ' ')
  const durationStr = formatMs(durationMs).padStart(10, ' ')
  const pctStr = `(${formatPct(durationMs, totalMs)})`.padStart(8, ' ')
  return `  ${chalk.blue(paddedLabel)} ${chalk.green(durationStr)} ${chalk.gray(pctStr)}`
}

export function buildVoiceTimingRows(
  client?: VoiceClientTimings,
  daemon?: VoiceDaemonTimings
): VoiceTimingRow[] {
  const rows: VoiceTimingRow[] = []

  if (client) {
    const startParts: string[] = []
    rows.push({
      label: 'Client: daemon check',
      durationMs: client.daemonCheckMs,
      detail: client.daemonWasRunning ? 'running' : 'not running'
    })

    if (!client.daemonWasRunning || client.daemonStartMs > 0) {
      if (client.daemonSpawnMs !== undefined) {
        startParts.push(`spawn ${formatMs(client.daemonSpawnMs)}`)
      }
      if (client.daemonReadyWaitMs !== undefined) {
        startParts.push(`wait ${formatMs(client.daemonReadyWaitMs)}`)
      }
      if (client.daemonReadyPolls !== undefined) {
        startParts.push(`${client.daemonReadyPolls} polls`)
      }
      rows.push({
        label: 'Client: daemon start',
        durationMs: client.daemonStartMs,
        detail: startParts.length > 0 ? startParts.join(', ') : undefined
      })
    }

    rows.push({
      label: 'Client: socket connect',
      durationMs: client.socketConnectMs
    })
  }

  if (daemon) {
    rows.push({
      label: 'Daemon: queue wait',
      durationMs: daemon.queueWaitMs,
      detail: `depth=${daemon.queueDepthOnEnqueue}`
    })

    if (daemon.textCleanMs !== undefined) {
      const lenDetail = daemon.rawTextLength !== undefined && daemon.cleanTextLength !== undefined
        ? `${daemon.rawTextLength} -> ${daemon.cleanTextLength} chars`
        : undefined
      rows.push({
        label: 'Daemon: text clean',
        durationMs: daemon.textCleanMs,
        detail: lenDetail
      })
    }

    if (daemon.modelLoadMs !== undefined) {
      const subParts: string[] = []
      let modelDetail: string

      if (daemon.modelAlreadyLoaded) {
        modelDetail = 'cached'
      } else {
        if (daemon.modelImportMs !== undefined) {
          subParts.push(`import ${formatMs(daemon.modelImportMs)}`)
        }
        if (daemon.modelInitMs !== undefined) {
          subParts.push(`init ${formatMs(daemon.modelInitMs)}`)
        }
        modelDetail = subParts.length > 0 ? `cold: ${subParts.join(', ')}` : 'cold'
      }

      rows.push({
        label: 'Daemon: model load',
        durationMs: daemon.modelLoadMs,
        detail: modelDetail
      })
    }

    if (daemon.timeToFirstAudioMs !== undefined) {
      const ttfaParts: string[] = []
      if (daemon.chunkCount !== undefined && daemon.chunkCount > 1) {
        ttfaParts.push(`chunk 1/${daemon.chunkCount}`)
      }
      if (daemon.firstChunkSynthesisMs !== undefined) {
        ttfaParts.push(`first synth ${formatMs(daemon.firstChunkSynthesisMs)}`)
      }
      rows.push({
        label: 'Daemon: time to first audio',
        durationMs: daemon.timeToFirstAudioMs,
        detail: ttfaParts.length > 0 ? ttfaParts.join(', ') : undefined
      })
    }

    if (daemon.synthesisMs !== undefined) {
      const synthParts: string[] = []
      if (daemon.voice) {
        synthParts.push(daemon.voice)
      }
      if (daemon.dtype) {
        synthParts.push(daemon.dtype)
      }
      if (daemon.chunkCount !== undefined && daemon.chunkCount > 1) {
        synthParts.push(`${daemon.chunkCount} chunks`)
      }
      if (daemon.audioDurationMs !== undefined && daemon.audioDurationMs > 0) {
        const rtf = daemon.synthesisMs / daemon.audioDurationMs
        synthParts.push(`audio ${formatMs(daemon.audioDurationMs)}`)
        synthParts.push(`${rtf.toFixed(2)}x RT`)
      }
      if (daemon.trimmedSilenceMs !== undefined && daemon.trimmedSilenceMs > 0) {
        synthParts.push(`trimmed ${formatMs(daemon.trimmedSilenceMs)}`)
      }
      rows.push({
        label: 'Daemon: TTS synthesis',
        durationMs: daemon.synthesisMs,
        detail: synthParts.length > 0 ? synthParts.join(', ') : undefined
      })
    }

    if (daemon.audioSaveMs !== undefined) {
      rows.push({
        label: 'Daemon: audio save',
        durationMs: daemon.audioSaveMs,
        detail: daemon.audioBytes !== undefined ? `${daemon.audioBytes} bytes` : undefined
      })
    }

    if (daemon.playbackResolveCmdMs !== undefined) {
      rows.push({
        label: 'Daemon: playback resolve cmd',
        durationMs: daemon.playbackResolveCmdMs,
        detail: daemon.playerCommand
      })
    }

    if (daemon.playbackSpawnMs !== undefined) {
      rows.push({
        label: 'Daemon: playback spawn',
        durationMs: daemon.playbackSpawnMs
      })
    }

    if (daemon.playbackMs !== undefined) {
      rows.push({
        label: 'Daemon: audio playback',
        durationMs: daemon.playbackMs,
        detail: daemon.playerCommand
      })
    }
  }

  if (client && client.ipcOverheadMs !== undefined) {
    rows.push({
      label: 'Client: IPC overhead',
      durationMs: client.ipcOverheadMs
    })
  }

  return rows
}

export function formatVoiceSpeakTimings(response: VoiceResponse): string {
  const client = response.clientTimings
  const daemon = response.timings
  const totalMs = client?.totalClientMs ?? daemon?.daemonTotalMs ?? 0
  const rows = buildVoiceTimingRows(client, daemon)
  const dataRecord = response.data && typeof response.data === 'object'
    ? (response.data as Record<string, unknown>)
    : null
  const lines: string[] = [
    chalk.cyan('--- DEBUG: [Voice.speak] Timing Breakdown ---')
  ]

  if (!response.success && response.error) {
    lines.push(`  Status: ${chalk.red(`failed (${response.error})`)}`)
  } else if (dataRecord?.skipped) {
    lines.push(`  Status: ${chalk.yellow('skipped (empty text)')}`)
  } else if (dataRecord?.cancelled) {
    lines.push(`  Status: ${chalk.yellow('cancelled')}`)
  }

  rows.forEach((row) => {
    lines.push(formatTimingRow(row.label, row.durationMs, totalMs, row.detail))
  })

  if (client && daemon) {
    lines.push(
      formatTimingRow(
        'Total',
        client.totalClientMs,
        totalMs,
        `daemon ${formatMs(daemon.daemonTotalMs)}, IPC ${formatMs(client.ipcRoundTripMs)}`
      )
    )
  } else if (daemon) {
    lines.push(formatTimingRow('Total', daemon.daemonTotalMs, totalMs, 'daemon'))
  } else if (client) {
    lines.push(formatTimingRow('Total', client.totalClientMs, totalMs, 'client'))
  }

  lines.push(chalk.cyan('---------------------------------------------'))
  return lines.join('\n')
}

export function logVoiceSpeakTimings(response: VoiceResponse, explicitDebug?: boolean): void {
  if (!isVoiceDebugEnabled(explicitDebug)) return
  if (!response.clientTimings && !response.timings) return
  console.log(formatVoiceSpeakTimings(response))
}

export function logVoiceDaemonTimings(timings: VoiceDaemonTimings, explicitDebug?: boolean): void {
  const syntheticResponse: VoiceResponse = {
    id: 'status',
    success: true,
    timings
  }
  logVoiceSpeakTimings(syntheticResponse, explicitDebug)
}

export function logVoiceClientDebug(message: string, explicitDebug?: boolean): void {
  if (!isVoiceDebugEnabled(explicitDebug)) return
  console.log(chalk.gray(`[DEBUG] [Voice] ${message}`))
}

export function formatVoiceDaemonLogLine(
  message: string,
  details?: Record<string, unknown>
): string {
  const timestamp = new Date().toISOString()
  const detailEntries = details
    ? Object.entries(details)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => `${key}=${typeof value === 'string' ? JSON.stringify(value) : String(value)}`)
    : []
  const suffix = detailEntries.length > 0 ? ` ${detailEntries.join(' ')}` : ''
  return `[${timestamp}] [VOICE-DAEMON] ${message}${suffix}`
}

export function writeVoiceDaemonDebug(
  options: VoiceDaemonDebugOptions,
  message: string,
  details?: Record<string, unknown>
): void {
  if (!options.enabled) return
  const line = formatVoiceDaemonLogLine(message, details)
  if (options.writeToStdout) {
    process.stdout.write(`${line}\n`)
  }
  if (options.logFilePath) {
    fs.appendFileSync(options.logFilePath, `${line}\n`)
  }
}
