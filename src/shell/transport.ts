export interface TerminalTransport {
  readonly cols: number
  readonly rows: number
  readonly isTTY: boolean
  readonly isInputTTY: boolean
  readonly isRaw: boolean
  write(data: string): boolean
  setRawMode(enabled: boolean): void
  resumeInput(): void
  pauseInput(): void
  onData(listener: (data: string) => void): () => void
  onResize(listener: (cols: number, rows: number) => void): () => void
  dispose(): void
}

export class ProcessTerminalTransport implements TerminalTransport {
  private dataUnsubscribers = new Set<() => void>()
  private resizeUnsubscribers = new Set<() => void>()

  get cols(): number {
    return process.stdout.columns || 80
  }

  get rows(): number {
    return process.stdout.rows || 24
  }

  get isTTY(): boolean {
    return Boolean(process.stdout.isTTY)
  }

  get isInputTTY(): boolean {
    return Boolean(process.stdin.isTTY)
  }

  get isRaw(): boolean {
    return Boolean(process.stdin.isRaw)
  }

  write(data: string): boolean {
    return process.stdout.write(data)
  }

  setRawMode(enabled: boolean): void {
    if (typeof process.stdin.setRawMode === 'function') {
      process.stdin.setRawMode(enabled)
    }
  }

  resumeInput(): void {
    process.stdin.resume()
    process.stdin.setEncoding('utf8')
  }

  pauseInput(): void {
    process.stdin.pause()
  }

  onData(listener: (data: string) => void): () => void {
    const wrapped = (chunk: string | Buffer) => {
      listener(typeof chunk === 'string' ? chunk : chunk.toString('utf8'))
    }
    process.stdin.on('data', wrapped)
    const unsubscribe = () => {
      process.stdin.off('data', wrapped)
      this.dataUnsubscribers.delete(unsubscribe)
    }
    this.dataUnsubscribers.add(unsubscribe)
    return unsubscribe
  }

  onResize(listener: (cols: number, rows: number) => void): () => void {
    const wrapped = () => {
      listener(this.cols, this.rows)
    }
    process.stdout.on('resize', wrapped)
    const unsubscribe = () => {
      process.stdout.off('resize', wrapped)
      this.resizeUnsubscribers.delete(unsubscribe)
    }
    this.resizeUnsubscribers.add(unsubscribe)
    return unsubscribe
  }

  dispose(): void {
    for (const unsubscribe of Array.from(this.dataUnsubscribers)) {
      unsubscribe()
    }
    for (const unsubscribe of Array.from(this.resizeUnsubscribers)) {
      unsubscribe()
    }
  }
}

export interface MemoryTerminalTransportOptions {
  cols?: number
  rows?: number
  isTTY?: boolean
  isInputTTY?: boolean
  isRaw?: boolean
}

export class MemoryTerminalTransport implements TerminalTransport {
  private _cols: number
  private _rows: number
  private _isTTY: boolean
  private _isInputTTY: boolean
  private _isRaw: boolean
  private dataListeners = new Set<(data: string) => void>()
  private resizeListeners = new Set<(cols: number, rows: number) => void>()
  public readonly writes: string[] = []
  public inputPaused = false
  public inputResumed = false

  constructor(options: MemoryTerminalTransportOptions = {}) {
    this._cols = options.cols ?? 80
    this._rows = options.rows ?? 24
    this._isTTY = options.isTTY ?? true
    this._isInputTTY = options.isInputTTY ?? true
    this._isRaw = options.isRaw ?? false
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

  get isRaw(): boolean {
    return this._isRaw
  }

  write(data: string): boolean {
    this.writes.push(data)
    return true
  }

  getOutput(): string {
    return this.writes.join('')
  }

  clearOutput(): void {
    this.writes.length = 0
  }

  setRawMode(enabled: boolean): void {
    this._isRaw = enabled
  }

  resumeInput(): void {
    this.inputResumed = true
    this.inputPaused = false
  }

  pauseInput(): void {
    this.inputPaused = true
    this.inputResumed = false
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

  emitData(data: string): void {
    for (const listener of Array.from(this.dataListeners)) {
      listener(data)
    }
  }

  emitResize(cols: number, rows: number): void {
    this._cols = cols
    this._rows = rows
    for (const listener of Array.from(this.resizeListeners)) {
      listener(cols, rows)
    }
  }

  dispose(): void {
    this.dataListeners.clear()
    this.resizeListeners.clear()
  }
}

interface AttachedClientEntry {
  unsubData: () => void
  unsubResize: () => void
}

export class AttachableTerminalTransport implements TerminalTransport {
  private clients = new Map<TerminalTransport, AttachedClientEntry>()
  private lastCols = 80
  private lastRows = 24
  private desiredRaw = false
  private desiredInputActive = false
  private dataListeners = new Set<(data: string) => void>()
  private resizeListeners = new Set<(cols: number, rows: number) => void>()

  constructor(initialClient: TerminalTransport | null = null) {
    if (initialClient) {
      this.attach(initialClient)
    }
  }

  private computeDimensions(): { cols: number, rows: number } {
    if (this.clients.size === 0) {
      return { cols: this.lastCols, rows: this.lastRows }
    }
    const allClients = Array.from(this.clients.keys())
    const ttyClients = allClients.filter((client) => client.isTTY)
    const candidates = ttyClients.length > 0 ? ttyClients : allClients
    return {
      cols: Math.min(...candidates.map((client) => client.cols)),
      rows: Math.min(...candidates.map((client) => client.rows))
    }
  }

  private syncDimensionsAndNotify(forceNotify = false): void {
    const next = this.computeDimensions()
    const changed = next.cols !== this.lastCols || next.rows !== this.lastRows
    this.lastCols = next.cols
    this.lastRows = next.rows
    if (forceNotify || changed) {
      for (const listener of Array.from(this.resizeListeners)) {
        listener(this.lastCols, this.lastRows)
      }
    }
  }

  get cols(): number {
    return this.lastCols
  }

  get rows(): number {
    return this.lastRows
  }

  get isTTY(): boolean {
    return Array.from(this.clients.keys()).some((client) => client.isTTY)
  }

  get isInputTTY(): boolean {
    return Array.from(this.clients.keys()).some((client) => client.isInputTTY)
  }

  get isRaw(): boolean {
    return Array.from(this.clients.keys()).some((client) => client.isRaw)
  }

  get isAttached(): boolean {
    return this.clients.size > 0
  }

  get clientCount(): number {
    return this.clients.size
  }

  attach(client: TerminalTransport): void {
    if (this.clients.has(client)) {
      return
    }

    const unsubData = client.onData((data) => {
      for (const listener of Array.from(this.dataListeners)) {
        listener(data)
      }
    })
    const unsubResize = client.onResize(() => {
      this.syncDimensionsAndNotify(this.clients.size === 1)
    })

    this.clients.set(client, { unsubData, unsubResize })

    if (this.desiredRaw) {
      client.setRawMode(true)
    }
    if (this.desiredInputActive) {
      client.resumeInput()
    }

    this.syncDimensionsAndNotify(true)
  }

  detach(client?: TerminalTransport): TerminalTransport | null {
    if (client) {
      const entry = this.clients.get(client)
      if (!entry) {
        return null
      }
      entry.unsubData()
      entry.unsubResize()
      this.clients.delete(client)
      this.syncDimensionsAndNotify(false)
      return client
    }

    if (this.clients.size === 0) {
      return null
    }
    let lastDetached: TerminalTransport | null = null
    for (const [attached, entry] of Array.from(this.clients.entries())) {
      entry.unsubData()
      entry.unsubResize()
      this.clients.delete(attached)
      lastDetached = attached
    }
    return lastDetached
  }

  write(data: string): boolean {
    if (this.clients.size === 0) {
      return false
    }
    let wrote = false
    for (const client of Array.from(this.clients.keys())) {
      if (client.write(data)) {
        wrote = true
      }
    }
    return wrote
  }

  setRawMode(enabled: boolean): void {
    this.desiredRaw = enabled
    for (const client of Array.from(this.clients.keys())) {
      client.setRawMode(enabled)
    }
  }

  resumeInput(): void {
    this.desiredInputActive = true
    for (const client of Array.from(this.clients.keys())) {
      client.resumeInput()
    }
  }

  pauseInput(): void {
    this.desiredInputActive = false
    for (const client of Array.from(this.clients.keys())) {
      client.pauseInput()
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

  dispose(): void {
    this.detach()
    this.dataListeners.clear()
    this.resizeListeners.clear()
  }
}
