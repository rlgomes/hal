import { spawn } from 'child_process'
import { Writable } from 'stream'

import { ResolvedRemoteProfile } from '../config'
import { AttachOptions, AttachResult, attachToStream } from './attach'
import { ProcessTerminalTransport, TerminalTransport } from './transport'

export interface RemoteSessionSummary {
  id: string
  active: boolean
  tabs: number
  cwd: string
  updatedAt?: string
}

export interface RemoteCommandOptions {
  sshBin?: string
}

export interface RemoteStartDaemonOptions extends RemoteCommandOptions {
  session?: string
  restore?: boolean
}

export interface RemoteAttachOptions extends AttachOptions, RemoteCommandOptions {}

export interface ParsedAttachSpec {
  remoteTarget?: string
  sessionId?: string
}

const DEFAULT_REMOTE_PATH_PREFIX =
  '$HOME/.local/bin:$HOME/.npm-global/bin:$HOME/.volta/bin:/opt/homebrew/bin:/home/linuxbrew/.linuxbrew/bin:/usr/local/bin'

function getSshBin(options?: RemoteCommandOptions): string {
  return options?.sshBin || process.env.HAL_SSH_BIN || 'ssh'
}

export function shellQuote(arg: string): string {
  if (/^[a-zA-Z0-9_./:@%+=,-]+$/.test(arg)) {
    return arg
  }
  return `'${arg.replace(/'/g, '\'\\\'\'')}'`
}

export function buildSshArgs(profile: ResolvedRemoteProfile, remoteArgs: string[]): string[] {
  if (!profile.host || profile.host.startsWith('-')) {
    throw new Error(`Invalid SSH host: "${profile.host}"`)
  }
  const args: string[] = ['-T']
  const remoteCommandParts: string[] = [profile.halBin]

  if (profile.port !== undefined) {
    args.push('-p', String(profile.port))
  }
  if (profile.identityFile) {
    args.push('-i', profile.identityFile)
  }
  if (profile.sshOptions.length > 0) {
    args.push(...profile.sshOptions)
  }
  if (profile.config) {
    remoteCommandParts.push('--config', profile.config)
  }
  remoteCommandParts.push(...remoteArgs)

  const quotedCmd = remoteCommandParts.map(shellQuote).join(' ')
  const remoteCommand = profile.halBin === 'hal'
    ? `export PATH="${DEFAULT_REMOTE_PATH_PREFIX}:$PATH" && exec ${quotedCmd}`
    : quotedCmd

  args.push('--', profile.host, remoteCommand)
  return args
}

export function parseRemoteAttachSpec(
  target: string | undefined,
  id: string | undefined,
  explicitHost: string | undefined,
  configuredRemotes: Record<string, ResolvedRemoteProfile>,
  hasLocalActiveSession?: (sessionId: string) => boolean
): ParsedAttachSpec {
  const trimmedHost = explicitHost?.trim()
  const trimmedTarget = target?.trim()
  const trimmedId = id?.trim()

  if (trimmedHost) {
    return {
      remoteTarget: trimmedHost,
      ...(trimmedTarget || trimmedId ? { sessionId: trimmedTarget || trimmedId } : {})
    }
  }

  if (trimmedTarget && trimmedId) {
    return {
      remoteTarget: trimmedTarget,
      sessionId: trimmedId
    }
  }

  if (!trimmedTarget) {
    return {}
  }

  if (trimmedTarget.startsWith('ssh://')) {
    return { remoteTarget: trimmedTarget }
  }

  const lastColon = trimmedTarget.lastIndexOf(':')
  if (lastColon > 0 && lastColon < trimmedTarget.length - 1) {
    return {
      remoteTarget: trimmedTarget.slice(0, lastColon),
      sessionId: trimmedTarget.slice(lastColon + 1)
    }
  }

  if (trimmedTarget.includes('@')) {
    return { remoteTarget: trimmedTarget }
  }

  if (configuredRemotes[trimmedTarget] && !(hasLocalActiveSession && hasLocalActiveSession(trimmedTarget))) {
    return { remoteTarget: trimmedTarget }
  }

  return { sessionId: trimmedTarget }
}

export async function runSshCommand(
  profile: ResolvedRemoteProfile,
  remoteArgs: string[],
  options: RemoteCommandOptions = {}
): Promise<{ stdout: string, stderr: string }> {
  const sshBin = getSshBin(options)
  const sshArgs = buildSshArgs(profile, remoteArgs)

  return await new Promise<{ stdout: string, stderr: string }>((resolve, reject) => {
    const child = spawn(sshBin, sshArgs, {
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let stdout = ''
    let stderr = ''

    child.stdout.on('data', (chunk: Buffer | string) => {
      stdout += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk: Buffer | string) => {
      stderr += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    })
    child.once('error', (err) => {
      reject(new Error(`Failed to launch ssh (${sshBin}): ${err.message}`))
    })
    child.once('close', (code) => {
      if (code === 0) {
        resolve({ stdout, stderr })
        return
      }
      const detail = stderr.trim() || `SSH command exited with code ${code ?? 'unknown'}`
      reject(new Error(detail))
    })
  })
}

export async function listRemoteSessions(
  profile: ResolvedRemoteProfile,
  options: RemoteCommandOptions = {}
): Promise<RemoteSessionSummary[]> {
  const { stdout } = await runSshCommand(profile, ['sessions', '--json'], options)
  const trimmed = stdout.trim()
  if (!trimmed) {
    return []
  }
  const parsed = JSON.parse(trimmed) as unknown
  if (!Array.isArray(parsed)) {
    throw new Error('Unexpected response from remote Hal host while listing sessions.')
  }
  return parsed as RemoteSessionSummary[]
}

export async function startRemoteDaemon(
  profile: ResolvedRemoteProfile,
  options: RemoteStartDaemonOptions = {}
): Promise<{ id: string }> {
  const remoteArgs = ['--daemon', '--no-attach', '--json']
  if (options.session) {
    remoteArgs.push('--session', options.session)
  }
  if (options.restore) {
    remoteArgs.push('--restore')
  }

  const { stdout } = await runSshCommand(profile, remoteArgs, options)
  const trimmed = stdout.trim()
  const parsed = JSON.parse(trimmed) as { id?: unknown }
  if (!parsed || typeof parsed.id !== 'string' || !parsed.id.trim()) {
    throw new Error('Unexpected response from remote Hal host while starting daemon.')
  }
  return { id: parsed.id }
}

export async function attachToRemoteSession(
  profile: ResolvedRemoteProfile,
  sessionId?: string,
  localTransport: TerminalTransport = new ProcessTerminalTransport(),
  options: RemoteAttachOptions = {}
): Promise<AttachResult> {
  const sshBin = getSshBin(options)
  const remoteArgs = sessionId ? ['bridge', sessionId] : ['bridge']
  const sshArgs = buildSshArgs(profile, remoteArgs)
  const child = spawn(sshBin, sshArgs, {
    stdio: ['pipe', 'pipe', 'pipe']
  })
  let stderr = ''
  let closingByClient = false
  let closeListener: (() => void) | null = null
  let errorListener: ((err: Error) => void) | null = null

  child.stderr.on('data', (chunk: Buffer | string) => {
    stderr += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
  })

  child.once('error', (err) => {
    errorListener?.(new Error(`Failed to launch ssh (${sshBin}): ${err.message}`))
  })

  child.once('close', (code) => {
    if (!closingByClient && code !== 0 && code !== null) {
      const detail = stderr.trim() || `SSH session exited with code ${code}`
      errorListener?.(new Error(detail))
      return
    }
    closeListener?.()
  })

  const output = new Writable({
    write(chunk, encoding, callback) {
      if (child.stdin.destroyed || child.stdin.writableEnded) {
        callback()
        return
      }
      child.stdin.write(chunk, encoding, (err) => {
        const code = (err as NodeJS.ErrnoException | null)?.code
        if (err && (code === 'EPIPE' || code === 'ERR_STREAM_DESTROYED')) {
          callback()
          return
        }
        callback(err)
      })
    },
    final(callback) {
      if (!child.stdin.destroyed && !child.stdin.writableEnded) {
        child.stdin.end(callback)
      } else {
        callback()
      }
    }
  })

  child.stdin.on('error', (err: NodeJS.ErrnoException) => {
    // EPIPE / ERR_STREAM_DESTROYED means ssh already exited; let child 'close' surface stderr.
    if (err.code === 'EPIPE' || err.code === 'ERR_STREAM_DESTROYED') {
      return
    }
    output.destroy(err)
  })

  return await attachToStream(
    {
      input: child.stdout,
      output,
      close: () => {
        closingByClient = true
        if (!child.stdin.destroyed) {
          child.stdin.end()
        }
      },
      onClose: (listener) => {
        closeListener = listener
      },
      onError: (listener) => {
        errorListener = listener
      }
    },
    localTransport,
    options
  )
}
