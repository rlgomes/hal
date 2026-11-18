import * as net from 'net'
import * as fs from 'fs'
import * as path from 'path'
import { spawn } from 'child_process'
import { v4 as uuidv4 } from 'uuid'
import {
  VoiceRequest,
  VoiceResponse,
  VoiceDaemonStatus,
  SpeakPayload
} from './types'
import {
  getVoiceSocketPath,
  getVoicePidPath
} from './paths'

export class VoiceClient {
  private socketPath: string
  private pidPath: string
  private spawnFn?: typeof spawn

  constructor(socketPath?: string, pidPath?: string, spawnFn?: typeof spawn) {
    this.socketPath = socketPath || getVoiceSocketPath()
    this.pidPath = pidPath || getVoicePidPath()
    this.spawnFn = spawnFn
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
    if (isRunning) return

    if (fs.existsSync(this.socketPath)) {
      try {
        fs.unlinkSync(this.socketPath)
      } catch {
        // ignore
      }
    }

    let binPath = targetBinPath !== undefined ? targetBinPath : (process.argv[1] || '')
    const isTypeScript = binPath.endsWith('.ts')
    let spawnArgs: string[] = []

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

    const spawner = this.spawnFn || spawn
    const child = spawner(process.execPath, spawnArgs, {
      detached: true,
      stdio: 'ignore',
      env: { ...process.env }
    })
    child.unref()

    const start = Date.now()
    while (Date.now() - start < maxWaitMs) {
      await new Promise((r) => setTimeout(r, 200))
      if (await this.isDaemonRunning()) {
        return
      }
    }

    throw new Error('Timed out waiting for Hal Voice Daemon to start')
  }

  public async ensureDaemonRunning(): Promise<void> {
    const running = await this.isDaemonRunning()
    if (!running) {
      await this.startDaemon()
    }
  }

  private sendRequest<T = unknown>(request: VoiceRequest, timeoutMs = 30000): Promise<VoiceResponse<T>> {
    return new Promise((resolve, reject) => {
      let resolved = false
      const socket = net.createConnection(this.socketPath)

      const timer = setTimeout(() => {
        if (!resolved) {
          resolved = true
          socket.destroy()
          reject(new Error(`Voice daemon request timed out after ${timeoutMs}ms`))
        }
      }, timeoutMs)

      let buffer = ''

      socket.on('connect', () => {
        socket.write(JSON.stringify(request) + '\n')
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
                resolved = true
                clearTimeout(timer)
                socket.destroy()
                resolve(response)
              }
              return
            }
          } catch (err) {
            if (!resolved) {
              resolved = true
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
          resolved = true
          clearTimeout(timer)
          reject(err)
        }
      })

      socket.on('close', () => {
        if (!resolved) {
          resolved = true
          clearTimeout(timer)
          reject(new Error('Connection closed before response received'))
        }
      })
    })
  }

  public async speak(text: string, options: { voice?: string, speed?: number, interrupt?: boolean } = {}): Promise<VoiceResponse> {
    await this.ensureDaemonRunning()
    const payload: SpeakPayload = {
      text,
      voice: options.voice,
      speed: options.speed,
      interrupt: options.interrupt
    }
    return this.sendRequest({
      id: uuidv4(),
      action: 'speak',
      payload
    })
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
