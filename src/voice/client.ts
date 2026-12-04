import * as net from 'net'
import * as fs from 'fs'
import * as path from 'path'
import { performance } from 'perf_hooks'
import { spawn } from 'child_process'
import { v4 as uuidv4 } from 'uuid'
import {
  VoiceRequest,
  VoiceResponse,
  VoiceDaemonStatus,
  VoiceClientTimings,
  VoiceEvent,
  SpeakPayload,
  ListenPayload
} from './types'
import {
  getVoiceSocketPath,
  getVoicePidPath
} from './paths'
import {
  formatMs,
  isVoiceDebugEnabled,
  logVoiceClientDebug,
  logVoiceSpeakTimings
} from './debug'

interface DaemonStartTimings {
  spawnMs: number
  readyWaitMs: number
  polls: number
}

interface DaemonEnsureTimings {
  daemonWasRunning: boolean
  daemonCheckMs: number
  daemonStartMs: number
  daemonSpawnMs?: number
  daemonReadyWaitMs?: number
  daemonReadyPolls?: number
}

interface IpcTimings {
  socketConnectMs: number
  ipcRoundTripMs: number
}

export class VoiceClient {
  private socketPath: string
  private pidPath: string
  private spawnFn?: typeof spawn
  private lastStartTimings: DaemonStartTimings | null = null
  private lastEnsureTimings: DaemonEnsureTimings | null = null
  private ensureInFlight: Promise<void> | null = null
  private submitChain: Promise<void> = Promise.resolve()
  private ipcTimingsById: Map<string, IpcTimings> = new Map()

  constructor(socketPath?: string, pidPath?: string, spawnFn?: typeof spawn) {
    this.socketPath = socketPath || getVoiceSocketPath()
    this.pidPath = pidPath || getVoicePidPath()
    this.spawnFn = spawnFn
  }

  private consumeLastStartTimings(): DaemonStartTimings | null {
    const timings = this.lastStartTimings
    this.lastStartTimings = null
    return timings
  }

  private consumeLastEnsureTimings(): DaemonEnsureTimings | null {
    const timings = this.lastEnsureTimings
    this.lastEnsureTimings = null
    return timings
  }

  private consumeIpcTimings(requestId: string): IpcTimings | null {
    const timings = this.ipcTimingsById.get(requestId) || null
    this.ipcTimingsById.delete(requestId)
    return timings
  }

  public async isDaemonRunning(): Promise<boolean> {
    if (!fs.existsSync(this.socketPath)) {
      return false
    }

    return new Promise<boolean>((resolve) => {
      const socket = net.createConnection(this.socketPath)
      socket.once('connect', () => {
        socket.destroy()
        resolve(true)
      })
      socket.once('error', () => {
        resolve(false)
      })
    })
  }

  public async startDaemon(maxWaitMs = 6000, targetBinPath?: string): Promise<void> {
    const isRunning = await this.isDaemonRunning()
    let binPath = targetBinPath !== undefined ? targetBinPath : (process.argv[1] || '')
    const isTypeScript = binPath.endsWith('.ts')
    let spawnArgs: string[] = []
    const spawner = this.spawnFn || spawn
    let spawnStart = 0
    let spawnMs = 0
    let waitStart = 0
    let readyWaitMs = 0
    let polls = 0
    let start = 0

    this.lastStartTimings = null
    if (isRunning) return

    if (fs.existsSync(this.socketPath)) {
      try {
        fs.unlinkSync(this.socketPath)
      } catch {
        // ignore
      }
    }

    if (isTypeScript) {
      spawnArgs = [
        '--loader',
        'ts-node/esm',
        '--experimental-specifier-resolution=node',
        binPath,
        'voice',
        'daemon'
      ]
    } else {
      if (!binPath || !fs.existsSync(binPath)) {
        const distPath = path.resolve(process.cwd(), 'dist/index.js')
        if (fs.existsSync(distPath)) {
          binPath = distPath
        }
      }
      spawnArgs = [binPath, 'voice', 'daemon']
    }

    spawnStart = performance.now()
    const child = spawner(process.execPath, spawnArgs, {
      detached: true,
      stdio: 'ignore',
      env: { ...process.env }
    })
    child.unref()
    spawnMs = performance.now() - spawnStart

    logVoiceClientDebug(`Spawned voice daemon process in ${formatMs(spawnMs)}`)

    start = Date.now()
    waitStart = performance.now()
    while (Date.now() - start < maxWaitMs) {
      await new Promise((r) => setTimeout(r, 200))
      polls++
      if (await this.isDaemonRunning()) {
        readyWaitMs = performance.now() - waitStart
        this.lastStartTimings = { spawnMs, readyWaitMs, polls }
        logVoiceClientDebug(
          `Voice daemon ready in ${formatMs(spawnMs + readyWaitMs)} (spawn ${formatMs(spawnMs)}, wait ${formatMs(readyWaitMs)}, ${polls} polls)`
        )
        return
      }
    }

    readyWaitMs = performance.now() - waitStart
    this.lastStartTimings = { spawnMs, readyWaitMs, polls }
    logVoiceClientDebug(`Timed out waiting for voice daemon after ${formatMs(readyWaitMs)} (${polls} polls)`)
    throw new Error('Timed out waiting for Hal Voice Daemon to start')
  }

  public async ensureDaemonRunning(options: { debug?: boolean } = {}): Promise<void> {
    if (this.ensureInFlight) {
      return this.ensureInFlight
    }

    const runEnsure = async (): Promise<void> => {
      const checkStart = performance.now()
      const running = await this.isDaemonRunning()
      const daemonCheckMs = performance.now() - checkStart
      let daemonStartMs = 0
      let daemonSpawnMs: number | undefined
      let daemonReadyWaitMs: number | undefined
      let daemonReadyPolls: number | undefined

      if (!running) {
        const startBegin = performance.now()
        let startTimings: DaemonStartTimings | null = null
        logVoiceClientDebug(`Daemon check: not running (${formatMs(daemonCheckMs)}), starting daemon...`, options.debug)
        this.consumeLastStartTimings()
        await this.startDaemon()
        daemonStartMs = performance.now() - startBegin
        startTimings = this.consumeLastStartTimings()
        if (startTimings) {
          daemonSpawnMs = startTimings.spawnMs
          daemonReadyWaitMs = startTimings.readyWaitMs
          daemonReadyPolls = startTimings.polls
        }
      } else {
        logVoiceClientDebug(`Daemon check: running (${formatMs(daemonCheckMs)})`, options.debug)
      }

      this.lastEnsureTimings = {
        daemonWasRunning: running,
        daemonCheckMs,
        daemonStartMs,
        ...(daemonSpawnMs !== undefined ? { daemonSpawnMs } : {}),
        ...(daemonReadyWaitMs !== undefined ? { daemonReadyWaitMs } : {}),
        ...(daemonReadyPolls !== undefined ? { daemonReadyPolls } : {})
      }
    }

    this.ensureInFlight = runEnsure()
    try {
      await this.ensureInFlight
    } finally {
      this.ensureInFlight = null
    }
  }

  private sendRequest<T = unknown>(
    request: VoiceRequest,
    timeoutMs = 30000,
    explicitDebug?: boolean
  ): Promise<VoiceResponse<T>> {
    const debugEnabled = isVoiceDebugEnabled(explicitDebug)
    const previousSubmit = this.submitChain
    let releaseSubmit: (() => void) | null = null
    const finishSubmit = () => {
      if (releaseSubmit) {
        const release = releaseSubmit
        releaseSubmit = null
        release()
      }
    }

    this.submitChain = previousSubmit.then(
      () => new Promise<void>((resolveSubmit) => {
        releaseSubmit = resolveSubmit
      })
    )
    this.ipcTimingsById.delete(request.id)

    return new Promise((resolve, reject) => {
      previousSubmit.then(() => {
        const sendStart = performance.now()
        let resolved = false
        let connected = false
        let socketConnectMs = 0
        let buffer = ''
        const socket = net.createConnection(this.socketPath)

        const timer = setTimeout(() => {
          if (!resolved) {
            const elapsedMs = performance.now() - sendStart
            resolved = true
            finishSubmit()
            socket.destroy()
            if (debugEnabled) {
              logVoiceClientDebug(
                `IPC request timed out (id=${request.id.slice(0, 8)}, action=${request.action}, connected=${connected}, elapsed=${formatMs(elapsedMs)})`,
                explicitDebug
              )
            }
            reject(new Error(`Voice daemon request timed out after ${timeoutMs}ms`))
          }
        }, timeoutMs)

        socket.on('connect', () => {
          connected = true
          socketConnectMs = performance.now() - sendStart
          if (debugEnabled) {
            logVoiceClientDebug(
              `Connected to voice daemon socket in ${formatMs(socketConnectMs)} (id=${request.id.slice(0, 8)}, action=${request.action})`,
              explicitDebug
            )
          }
          socket.write(JSON.stringify(request) + '\n')
          finishSubmit()
        })

        socket.on('data', (chunk) => {
          buffer += chunk.toString()
          const lines = buffer.split('\n')
          buffer = lines.pop() || ''

          for (const line of lines) {
            const trimmed = line.trim()
            if (!trimmed) continue

            try {
              const response = JSON.parse(trimmed) as VoiceResponse<T>
              if (response.id === request.id) {
                if (!resolved) {
                  const ipcRoundTripMs = performance.now() - sendStart
                  resolved = true
                  finishSubmit()
                  clearTimeout(timer)
                  socket.destroy()
                  this.ipcTimingsById.set(request.id, {
                    socketConnectMs,
                    ipcRoundTripMs
                  })
                  resolve(response)
                }
                return
              }
            } catch (err) {
              if (!resolved) {
                resolved = true
                finishSubmit()
                clearTimeout(timer)
                socket.destroy()
                reject(err)
              }
              return
            }
          }
        })

        socket.on('error', (err) => {
          if (!resolved) {
            const elapsedMs = performance.now() - sendStart
            resolved = true
            finishSubmit()
            clearTimeout(timer)
            if (debugEnabled) {
              logVoiceClientDebug(
                `IPC socket error after ${formatMs(elapsedMs)} (connected=${connected}): ${err.message}`,
                explicitDebug
              )
            }
            reject(err)
          }
        })

        socket.on('close', () => {
          if (!resolved) {
            const elapsedMs = performance.now() - sendStart
            resolved = true
            finishSubmit()
            clearTimeout(timer)
            if (debugEnabled) {
              logVoiceClientDebug(
                `IPC connection closed before response after ${formatMs(elapsedMs)} (connected=${connected})`,
                explicitDebug
              )
            }
            reject(new Error('Connection closed before response received'))
          }
        })
      })
    })
  }

  public async speak(
    text: string,
    options: { voice?: string, speed?: number, interrupt?: boolean, debug?: boolean } = {}
  ): Promise<VoiceResponse> {
    const totalStart = performance.now()
    const requestId = uuidv4()
    const debugEnabled = isVoiceDebugEnabled(options.debug)
    const payload: SpeakPayload = {
      text,
      voice: options.voice,
      speed: options.speed,
      interrupt: options.interrupt
    }

    if (debugEnabled) {
      logVoiceClientDebug(
        `Speak request started (id=${requestId.slice(0, 8)}, chars=${text.length}, voice=${options.voice || 'default'}, interrupt=${Boolean(options.interrupt)})`,
        options.debug
      )
    }

    const ensureStart = performance.now()
    await this.ensureDaemonRunning({ debug: options.debug })
    const ensureElapsedMs = performance.now() - ensureStart

    const ensureTimings = this.consumeLastEnsureTimings() || {
      daemonWasRunning: true,
      daemonCheckMs: ensureElapsedMs,
      daemonStartMs: 0
    }

    const ipcStart = performance.now()
    const response = await this.sendRequest(
      {
        id: requestId,
        action: 'speak',
        payload
      },
      30000,
      options.debug
    )
    const ipcElapsedMs = performance.now() - ipcStart
    const totalClientMs = performance.now() - totalStart

    const ipcTimings = this.consumeIpcTimings(requestId)
    const socketConnectMs = ipcTimings ? ipcTimings.socketConnectMs : 0
    const ipcRoundTripMs = ipcTimings ? ipcTimings.ipcRoundTripMs : ipcElapsedMs
    const ipcOverheadMs = response.timings
      ? Math.max(0, ipcRoundTripMs - response.timings.daemonTotalMs)
      : undefined

    const clientTimings: VoiceClientTimings = {
      daemonWasRunning: ensureTimings.daemonWasRunning,
      daemonCheckMs: ensureTimings.daemonCheckMs,
      daemonStartMs: ensureTimings.daemonStartMs,
      ...(ensureTimings.daemonSpawnMs !== undefined ? { daemonSpawnMs: ensureTimings.daemonSpawnMs } : {}),
      ...(ensureTimings.daemonReadyWaitMs !== undefined ? { daemonReadyWaitMs: ensureTimings.daemonReadyWaitMs } : {}),
      ...(ensureTimings.daemonReadyPolls !== undefined ? { daemonReadyPolls: ensureTimings.daemonReadyPolls } : {}),
      socketConnectMs,
      ipcRoundTripMs,
      ...(ipcOverheadMs !== undefined ? { ipcOverheadMs } : {}),
      totalClientMs
    }

    response.clientTimings = clientTimings

    if (debugEnabled) {
      logVoiceSpeakTimings(response, options.debug)
    }

    return response
  }

  public async stop(): Promise<VoiceResponse> {
    if (!await this.isDaemonRunning()) {
      return { id: uuidv4(), success: true }
    }
    return this.sendRequest({
      id: uuidv4(),
      action: 'stop'
    })
  }

  public async startListening(options: ListenPayload = {}): Promise<VoiceResponse<VoiceDaemonStatus>> {
    await this.ensureDaemonRunning()
    return this.sendRequest<VoiceDaemonStatus>({
      id: uuidv4(),
      action: 'listen',
      payload: options
    })
  }

  public async stopListening(): Promise<VoiceResponse> {
    if (!await this.isDaemonRunning()) {
      return { id: uuidv4(), success: true }
    }
    return this.sendRequest({
      id: uuidv4(),
      action: 'stop_listening'
    })
  }

  public subscribe(
    onEvent: (event: VoiceEvent) => void,
    onError?: (err: Error) => void
  ): () => void {
    const socket = net.createConnection(this.socketPath)
    let buffer = ''
    let closed = false

    socket.once('connect', () => {
      if (closed) return
      const req: VoiceRequest = {
        id: uuidv4(),
        action: 'subscribe'
      }
      socket.write(JSON.stringify(req) + '\n')
    })

    socket.on('data', (chunk) => {
      if (closed) return
      buffer += chunk.toString()
      const lines = buffer.split('\n')
      buffer = lines.pop() || ''

      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed) continue
        try {
          const parsed = JSON.parse(trimmed) as VoiceEvent | VoiceResponse
          if ('type' in parsed && typeof parsed.type === 'string') {
            onEvent(parsed)
          }
        } catch {
          // ignore malformed line
        }
      }
    })

    socket.on('error', (err) => {
      if (!closed && onError) {
        onError(err)
      }
    })

    return () => {
      closed = true
      try {
        socket.destroy()
      } catch {
        // ignore
      }
    }
  }

  public async getStatus(): Promise<VoiceDaemonStatus> {
    const isRunning = await this.isDaemonRunning()
    if (!isRunning) {
      return {
        running: false,
        pid: 0,
        modelLoaded: false,
        isSpeaking: false,
        isListening: false,
        queueLength: 0,
        defaultVoice: 'bm_george'
      }
    }
    const response = await this.sendRequest<VoiceDaemonStatus>({
      id: uuidv4(),
      action: 'status'
    })
    if (!response.success || !response.data) {
      throw new Error(response.error || 'Failed to retrieve voice daemon status')
    }
    return response.data
  }

  public async stopDaemon(): Promise<void> {
    if (!await this.isDaemonRunning()) return

    try {
      await this.sendRequest({
        id: uuidv4(),
        action: 'shutdown'
      }, 3000)
    } catch {
      // If shutdown message fails, kill via PID
      if (fs.existsSync(this.pidPath)) {
        try {
          const pid = parseInt(fs.readFileSync(this.pidPath, 'utf8').trim(), 10)
          if (!isNaN(pid)) {
            process.kill(pid, 'SIGTERM')
          }
        } catch {
          // ignore
        }
      }
    }
  }
}
