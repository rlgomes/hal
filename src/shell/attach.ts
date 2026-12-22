import * as fs from 'fs'
import * as net from 'net'
import * as path from 'path'
import chalk from 'chalk'

import { ProcessTerminalTransport, TerminalTransport } from './transport'

export const DETACH_KEY = '\x1d' // Ctrl+]

export type AttachClientMessage =
  | { type: 'hello', cols: number, rows: number, isTTY: boolean, isInputTTY: boolean, colorLevel?: 0 | 1 | 2 | 3 }
  | { type: 'data', data: string }
  | { type: 'resize', cols: number, rows: number }
  | { type: 'detach' }

export type AttachHostMessage =
  | { type: 'output', data: string }
  | { type: 'rawMode', enabled: boolean }
  | { type: 'inputState', active: boolean }
  | { type: 'detached', reason?: string }
  | { type: 'exit', code?: number }

export interface AttachResult {
  detached: boolean
  reason?: string
  exitCode?: number
}

export interface AttachOptions {
  detachKey?: string
  onBeforeExitCleanup?: () => string
}

export interface AttachStream {
  input: NodeJS.ReadableStream
  output: NodeJS.WritableStream
  close?: () => void
  onClose?: (listener: () => void) => void
  onError?: (listener: (err: Error) => void) => void
}

function createLineParser<T>(onMessage: (msg: T) => void): (chunk: string | Buffer) => void {
  let buffer = ''
  return (chunk: string | Buffer) => {
    buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    let newlineIndex = buffer.indexOf('\n')
    while (newlineIndex !== -1) {
      const line = buffer.slice(0, newlineIndex).trim()
      buffer = buffer.slice(newlineIndex + 1)
      if (line) {
        try {
          onMessage(JSON.parse(line) as T)
        } catch {
          // Ignore malformed JSON frames
        }
      }
      newlineIndex = buffer.indexOf('\n')
    }
  }
}

function writeFrame(output: NodeJS.WritableStream, message: AttachClientMessage | AttachHostMessage): void {
  const maybeDestroyed = output as NodeJS.WritableStream & {
    destroyed?: boolean
    writableEnded?: boolean
    closed?: boolean
  }
  if (maybeDestroyed.destroyed || maybeDestroyed.writableEnded || maybeDestroyed.closed || !output.writable) {
    return
  }
  output.write(`${JSON.stringify(message)}\n`, (err) => {
    // Ignore async write errors (e.g., EPIPE) when the peer/child closes mid-write;
    // stream 'error'/'close' handlers settle the bridge lifecycle.
    void err
  })
}

export class RemoteClientTransport implements TerminalTransport {
  private socket: net.Socket
  private _cols: number
  private _rows: number
  private _isTTY: boolean
  private _isInputTTY: boolean
  private _colorLevel: 0 | 1 | 2 | 3
  private _isRaw = false
  private dataListeners = new Set<(data: string) => void>()
  private resizeListeners = new Set<(cols: number, rows: number) => void>()
  private closed = false

  constructor(
    socket: net.Socket,
    hello: { cols: number, rows: number, isTTY: boolean, isInputTTY: boolean, colorLevel?: 0 | 1 | 2 | 3 }
  ) {
    this.socket = socket
    this._cols = hello.cols || 80
    this._rows = hello.rows || 24
    this._isTTY = Boolean(hello.isTTY)
    this._isInputTTY = Boolean(hello.isInputTTY)
    this._colorLevel = hello.colorLevel ?? (this._isTTY ? 3 : 0)
  }

  get cols(): number {
    return this._cols
  }

  get rows(): number {
    return this._rows
  }

  get isTTY(): boolean {
    return this._isTTY
  }

  get isInputTTY(): boolean {
    return this._isInputTTY
  }

  get colorLevel(): 0 | 1 | 2 | 3 {
    return this._colorLevel
  }

  get isRaw(): boolean {
    return this._isRaw
  }

  get isClosed(): boolean {
    return this.closed || this.socket.destroyed
  }

  write(data: string): boolean {
    if (this.isClosed) {
      return false
    }
    writeFrame(this.socket, { type: 'output', data })
    return true
  }

  setRawMode(enabled: boolean): void {
    this._isRaw = enabled
    if (!this.isClosed) {
      writeFrame(this.socket, { type: 'rawMode', enabled })
    }
  }

  resumeInput(): void {
    if (!this.isClosed) {
      writeFrame(this.socket, { type: 'inputState', active: true })
    }
  }

  pauseInput(): void {
    if (!this.isClosed) {
      writeFrame(this.socket, { type: 'inputState', active: false })
    }
  }

  onData(listener: (data: string) => void): () => void {
    this.dataListeners.add(listener)
    return () => {
      this.dataListeners.delete(listener)
    }
  }

  onResize(listener: (cols: number, rows: number) => void): () => void {
    this.resizeListeners.add(listener)
    return () => {
      this.resizeListeners.delete(listener)
    }
  }

  handleMessage(msg: AttachClientMessage): void {
    if (msg.type === 'data') {
      for (const listener of Array.from(this.dataListeners)) {
        listener(msg.data)
      }
    } else if (msg.type === 'resize') {
      this._cols = msg.cols || 80
      this._rows = msg.rows || 24
      for (const listener of Array.from(this.resizeListeners)) {
        listener(this._cols, this._rows)
      }
    }
  }

  sendDetached(reason?: string): void {
    if (!this.isClosed) {
      writeFrame(this.socket, { type: 'detached', ...(reason ? { reason } : {}) })
      this.socket.end()
    }
    this.closed = true
  }

  sendExit(code = 0): void {
    if (!this.isClosed) {
      writeFrame(this.socket, { type: 'exit', code })
      this.socket.end()
    }
    this.closed = true
  }

  dispose(): void {
    this.closed = true
    this.dataListeners.clear()
    this.resizeListeners.clear()
    if (!this.socket.destroyed) {
      this.socket.destroy()
    }
  }
}

export interface AttachServerHandlers {
  onClientAttach: (client: RemoteClientTransport) => void
  onClientDetach: (client: RemoteClientTransport, reason?: string) => void
}

export class AttachServer {
  private server: net.Server
  private socketPath: string
  private handlers: AttachServerHandlers
  private clients = new Set<RemoteClientTransport>()

  constructor(socketPath: string, handlers: AttachServerHandlers) {
    this.socketPath = socketPath
    this.handlers = handlers
    this.server = net.createServer((socket) => this.handleConnection(socket))
  }

  async start(): Promise<void> {
    const dir = path.dirname(this.socketPath)
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    }
    if (fs.existsSync(this.socketPath)) {
      fs.unlinkSync(this.socketPath)
    }

    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(this.socketPath, () => {
        this.server.off('error', reject)
        try {
          fs.chmodSync(this.socketPath, 0o600)
        } catch {
          // Ignore chmod failures on platforms that don't support socket modes
        }
        resolve()
      })
    })
  }

  private handleConnection(socket: net.Socket): void {
    let client: RemoteClientTransport | null = null
    let detachNotified = false

    const notifyDetach = (reason?: string) => {
      if (!client || detachNotified) return
      detachNotified = true
      this.clients.delete(client)
      this.handlers.onClientDetach(client, reason)
    }

    const parse = createLineParser<AttachClientMessage>((msg) => {
      if (msg.type === 'hello' && !client) {
        client = new RemoteClientTransport(socket, msg)
        this.clients.add(client)
        this.handlers.onClientAttach(client)
        return
      }
      if (!client) {
        return
      }
      if (msg.type === 'detach') {
        client.sendDetached('Detached by client')
        notifyDetach('Detached by client')
        return
      }
      client.handleMessage(msg)
    })

    socket.on('data', parse)
    socket.on('close', () => notifyDetach('Connection closed'))
    socket.on('error', () => notifyDetach('Connection error'))
  }

  close(exitCode = 0): void {
    for (const client of Array.from(this.clients)) {
      client.sendExit(exitCode)
    }
    this.clients.clear()
    this.server.close()
    if (fs.existsSync(this.socketPath)) {
      try {
        fs.unlinkSync(this.socketPath)
      } catch {
        // Ignore if already removed
      }
    }
  }
}

export async function attachToStream(
  stream: AttachStream,
  localTransport: TerminalTransport = new ProcessTerminalTransport(),
  options: AttachOptions = {}
): Promise<AttachResult> {
  const detachKey = options.detachKey ?? DETACH_KEY
  const wasRaw = localTransport.isRaw

  return await new Promise<AttachResult>((resolve, reject) => {
    let settled = false
    let offData: (() => void) | null = null
    let offResize: (() => void) | null = null

    const cleanupLocal = () => {
      offData?.()
      offData = null
      offResize?.()
      offResize = null
      try {
        if (localTransport.isTTY) {
          const resetSeq = options.onBeforeExitCleanup?.() ?? '\x1b[?2004l\x1b[?1004l\x1b[?2031l\x1b[=0u\x1b[<u\x1b[<2u\x1b[>4;0m\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1049l\x1b[?25h'
          localTransport.write(resetSeq)
        }
        if (localTransport.isInputTTY) {
          localTransport.setRawMode(wasRaw)
          localTransport.pauseInput()
        }
      } catch {
        // Ignore cleanup errors
      }
    }

    const finish = (result: AttachResult) => {
      if (settled) return
      settled = true
      stream.input.off('data', parse)
      cleanupLocal()
      stream.close?.()
      resolve(result)
    }

    const fail = (err: Error) => {
      if (settled) return
      settled = true
      stream.input.off('data', parse)
      cleanupLocal()
      stream.close?.()
      reject(err)
    }

    const parse = createLineParser<AttachHostMessage>((msg) => {
      if (msg.type === 'output') {
        localTransport.write(msg.data)
      } else if (msg.type === 'rawMode') {
        localTransport.setRawMode(msg.enabled)
      } else if (msg.type === 'inputState') {
        if (msg.active) {
          localTransport.resumeInput()
        } else {
          localTransport.pauseInput()
        }
      } else if (msg.type === 'detached') {
        finish({ detached: true, reason: msg.reason })
      } else if (msg.type === 'exit') {
        finish({ detached: false, exitCode: msg.code ?? 0 })
      }
    })

    const onStreamError = (err: Error) => {
      if (settled) return
      fail(err)
    }
    stream.input.on('error', onStreamError)
    stream.output.on('error', onStreamError)
    if (stream.onError) {
      stream.onError(fail)
    }

    if (stream.onClose) {
      stream.onClose(() => {
        finish({ detached: false, reason: 'Session closed' })
      })
    } else {
      stream.input.once('end', () => {
        finish({ detached: false, reason: 'Session closed' })
      })
      stream.input.once('close', () => {
        finish({ detached: false, reason: 'Session closed' })
      })
    }

    stream.input.on('data', parse)

    writeFrame(stream.output, {
      type: 'hello',
      cols: localTransport.cols,
      rows: localTransport.rows,
      isTTY: localTransport.isTTY,
      isInputTTY: localTransport.isInputTTY,
      colorLevel: chalk.level
    })

    offData = localTransport.onData((data) => {
      if (detachKey && data === detachKey) {
        writeFrame(stream.output, { type: 'detach' })
        finish({ detached: true, reason: 'Detached by user' })
        return
      }
      writeFrame(stream.output, { type: 'data', data })
    })

    offResize = localTransport.onResize((cols, rows) => {
      writeFrame(stream.output, { type: 'resize', cols, rows })
    })
  })
}

export async function attachToSession(
  socketPath: string,
  localTransport: TerminalTransport = new ProcessTerminalTransport(),
  options: AttachOptions = {}
): Promise<AttachResult> {
  const socket = await new Promise<net.Socket>((resolve, reject) => {
    const conn = net.createConnection(socketPath)
    const onError = (err: Error) => {
      conn.off('connect', onConnect)
      reject(err)
    }
    const onConnect = () => {
      conn.off('error', onError)
      resolve(conn)
    }
    conn.once('error', onError)
    conn.once('connect', onConnect)
  })

  return await attachToStream(
    {
      input: socket,
      output: socket,
      close: () => {
        if (!socket.destroyed) {
          socket.end()
        }
      },
      onClose: (listener) => {
        socket.once('close', listener)
      },
      onError: (listener) => {
        socket.once('error', listener)
      }
    },
    localTransport,
    options
  )
}

export async function bridgeSessionToStdio(
  socketPath: string,
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout
): Promise<void> {
  const socket = await new Promise<net.Socket>((resolve, reject) => {
    const conn = net.createConnection(socketPath)
    const onError = (err: Error) => {
      conn.off('connect', onConnect)
      reject(err)
    }
    const onConnect = () => {
      conn.off('error', onError)
      resolve(conn)
    }
    conn.once('error', onError)
    conn.once('connect', onConnect)
  })

  await new Promise<void>((resolve, reject) => {
    let settled = false

    const cleanup = () => {
      input.off('data', onInputData)
      input.off('end', onInputEnd)
      input.off('close', onInputEnd)
      socket.off('data', onSocketData)
      socket.off('close', onSocketClose)
      socket.off('error', onSocketError)
    }

    const onInputData = (chunk: Buffer | string) => {
      if (!socket.destroyed && socket.writable) {
        socket.write(chunk)
      }
    }

    const onInputEnd = () => {
      if (!socket.destroyed) {
        socket.end()
      }
    }

    const onSocketData = (chunk: Buffer | string) => {
      if (output.writable) {
        output.write(chunk)
      }
    }

    const onSocketClose = () => {
      if (settled) return
      settled = true
      cleanup()
      resolve()
    }

    const onSocketError = (err: Error) => {
      if (settled) return
      settled = true
      cleanup()
      reject(err)
    }

    input.on('data', onInputData)
    input.once('end', onInputEnd)
    input.once('close', onInputEnd)
    socket.on('data', onSocketData)
    socket.once('close', onSocketClose)
    socket.once('error', onSocketError)
    input.resume()
  })
}
