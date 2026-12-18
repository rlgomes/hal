import * as fs from 'fs'
import * as net from 'net'
import * as os from 'os'
import * as path from 'path'
import chalk from 'chalk'
import { afterEach, describe, expect, it } from 'vitest'

import {
  AttachServer,
  DETACH_KEY,
  RemoteClientTransport,
  attachToSession
} from '../../src/shell/attach'
import {
  AttachableTerminalTransport,
  MemoryTerminalTransport
} from '../../src/shell/transport'
import {
  getSessionAttachSocketPath,
  isAttachSocketActive,
  markSessionActive,
  saveSession
} from '../../src/sessions'

describe('AttachServer and attachToSession', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  function makeSocketPath(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-attach-'))
    tempDirs.push(dir)
    return path.join(dir, 'a.sock')
  }

  it('streams I/O, resize, rawMode, and detaches cleanly on DETACH_KEY', async () => {
    const socketPath = makeSocketPath()
    const hostTransport = new AttachableTerminalTransport()
    const receivedOnHost: string[] = []
    const hostResizes: Array<[number, number]> = []

    hostTransport.onData((data) => receivedOnHost.push(data))
    hostTransport.onResize((cols, rows) => hostResizes.push([cols, rows]))

    let currentClient: RemoteClientTransport | null = null
    let detachCount = 0

    const server = new AttachServer(socketPath, {
      onClientAttach: (client) => {
        currentClient = client
        hostTransport.attach(client)
        hostTransport.setRawMode(true)
        hostTransport.resumeInput()
        hostTransport.write('welcome\n')
      },
      onClientDetach: (client) => {
        detachCount++
        if (currentClient === client) {
          currentClient = null
          hostTransport.detach()
        }
      }
    })

    await server.start()
    expect(fs.existsSync(socketPath)).toBe(true)

    const localClient = new MemoryTerminalTransport({ cols: 100, rows: 30 })
    const attachPromise = attachToSession(socketPath, localClient)

    // Wait for welcome frame to arrive at client
    await new Promise<void>((resolve) => {
      const check = () => {
        if (localClient.getOutput().includes('welcome\n')) {
          resolve()
          return
        }
        setTimeout(check, 10)
      }
      check()
    })

    expect(localClient.isRaw).toBe(true)
    expect(localClient.inputResumed).toBe(true)
    expect(hostResizes).toContainEqual([100, 30])

    localClient.emitData('ls -la\r')
    localClient.emitResize(132, 42)

    await new Promise<void>((resolve) => {
      const check = () => {
        if (receivedOnHost.includes('ls -la\r') && hostTransport.cols === 132 && hostTransport.rows === 42) {
          resolve()
          return
        }
        setTimeout(check, 10)
      }
      check()
    })

    // Trigger detach via Ctrl+]
    localClient.emitData(DETACH_KEY)
    const result = await attachPromise
    expect(result.detached).toBe(true)

    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(detachCount).toBe(1)
    expect(hostTransport.isAttached).toBe(false)
    expect(localClient.isRaw).toBe(false)
    expect(localClient.inputPaused).toBe(true)

    server.close(0)
    expect(fs.existsSync(socketPath)).toBe(false)
  })

  it('supports client takeover and notifies previous client, and closes cleanly on host exit', async () => {
    const socketPath = makeSocketPath()
    const hostTransport = new AttachableTerminalTransport()
    let activeClient: RemoteClientTransport | null = null

    const server = new AttachServer(socketPath, {
      onClientAttach: (client) => {
        if (activeClient && activeClient !== client) {
          activeClient.sendDetached('Attached from another client')
        }
        activeClient = client
        hostTransport.attach(client)
        hostTransport.write('hello-client')
      },
      onClientDetach: (client) => {
        if (activeClient === client) {
          activeClient = null
          hostTransport.detach()
        }
      }
    })

    await server.start()

    const client1 = new MemoryTerminalTransport({ cols: 90, rows: 25 })
    const attach1 = attachToSession(socketPath, client1)

    await new Promise<void>((resolve) => {
      const check = () => {
        if (client1.getOutput().includes('hello-client')) {
          resolve()
          return
        }
        setTimeout(check, 10)
      }
      check()
    })

    const client2 = new MemoryTerminalTransport({ cols: 120, rows: 40 })
    const attach2 = attachToSession(socketPath, client2)

    const res1 = await attach1
    expect(res1.detached).toBe(true)
    expect(res1.reason).toBe('Attached from another client')

    await new Promise<void>((resolve) => {
      const check = () => {
        if (client2.getOutput().includes('hello-client')) {
          resolve()
          return
        }
        setTimeout(check, 10)
      }
      check()
    })

    server.close(0)
    const res2 = await attach2
    expect(res2.detached).toBe(false)
    expect(res2.exitCode).toBe(0)
  })

  it('reports active attach socket status via session helpers', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-sess-attach-'))
    tempDirs.push(dir)
    const prevEnv = process.env.HAL_SESSIONS_DIR
    process.env.HAL_SESSIONS_DIR = dir

    try {
      saveSession({ id: 'test-attach-sess', cwd: dir })
      expect(isAttachSocketActive('test-attach-sess')).toBe(false)

      markSessionActive('test-attach-sess', process.pid)
      expect(isAttachSocketActive('test-attach-sess')).toBe(false)

      const sockPath = getSessionAttachSocketPath('test-attach-sess')
      fs.writeFileSync(sockPath, '')
      expect(isAttachSocketActive('test-attach-sess')).toBe(true)
    } finally {
      if (prevEnv === undefined) {
        delete process.env.HAL_SESSIONS_DIR
      } else {
        process.env.HAL_SESSIONS_DIR = prevEnv
      }
    }
  })

  it('handles connection errors, pauseInput, unsubscribe, and dispose on RemoteClientTransport', async () => {
    const missingSocket = makeSocketPath()
    await expect(attachToSession(missingSocket, new MemoryTerminalTransport())).rejects.toThrow()

    const socketPath = makeSocketPath()
    let capturedClient: RemoteClientTransport | null = null
    const received: string[] = []
    const resizes: Array<[number, number]> = []

    const server = new AttachServer(socketPath, {
      onClientAttach: (client) => {
        capturedClient = client
        const offData = client.onData((d) => received.push(d))
        const offResize = client.onResize((c, r) => resizes.push([c, r]))
        client.pauseInput()
        offData()
        offResize()
      },
      onClientDetach: () => {}
    })

    await server.start()
    const localClient = new MemoryTerminalTransport({ cols: 80, rows: 24 })
    const attachPromise = attachToSession(socketPath, localClient)

    await new Promise<void>((resolve) => {
      const check = () => {
        if (capturedClient && localClient.inputPaused) {
          resolve()
          return
        }
        setTimeout(check, 10)
      }
      check()
    })

    expect(capturedClient!.isTTY).toBe(true)
    expect(capturedClient!.isInputTTY).toBe(true)
    expect(capturedClient!.isRaw).toBe(false)
    expect(capturedClient!.isClosed).toBe(false)

    capturedClient!.dispose()
    expect(capturedClient!.isClosed).toBe(true)
    expect(capturedClient!.write('ignored')).toBe(false)

    const res = await attachPromise
    expect(res.detached).toBe(false)
    server.close(0)
  })

  it('propagates client colorLevel in hello and defaults based on isTTY', async () => {
    const dummySocket = new net.Socket()
    const ttyDefault = new RemoteClientTransport(dummySocket, {
      cols: 80,
      rows: 24,
      isTTY: true,
      isInputTTY: true
    })
    expect(ttyDefault.colorLevel).toBe(3)

    const nonTtyDefault = new RemoteClientTransport(dummySocket, {
      cols: 80,
      rows: 24,
      isTTY: false,
      isInputTTY: false
    })
    expect(nonTtyDefault.colorLevel).toBe(0)
    dummySocket.destroy()

    const socketPath = makeSocketPath()
    let capturedClient: RemoteClientTransport | null = null
    const server = new AttachServer(socketPath, {
      onClientAttach: (client) => {
        capturedClient = client
      },
      onClientDetach: () => {}
    })

    await server.start()
    const origLevel = chalk.level
    chalk.level = 2
    try {
      const localClient = new MemoryTerminalTransport({ cols: 80, rows: 24 })
      const attachPromise = attachToSession(socketPath, localClient)

      await new Promise<void>((resolve) => {
        const check = () => {
          if (capturedClient) {
            resolve()
            return
          }
          setTimeout(check, 10)
        }
        check()
      })

      expect(capturedClient!.colorLevel).toBe(2)
      server.close(0)
      await attachPromise
    } finally {
      chalk.level = origLevel
    }
  })

  it('supports multiple simultaneously attached clients sharing input and output', async () => {
    const socketPath = makeSocketPath()
    const hostTransport = new AttachableTerminalTransport()
    const receivedOnHost: string[] = []
    hostTransport.onData((data) => receivedOnHost.push(data))

    const server = new AttachServer(socketPath, {
      onClientAttach: (client) => {
        hostTransport.attach(client)
        hostTransport.write('joined\n')
      },
      onClientDetach: (client) => {
        hostTransport.detach(client)
      }
    })

    await server.start()

    const client1 = new MemoryTerminalTransport({ cols: 100, rows: 30 })
    const client2 = new MemoryTerminalTransport({ cols: 80, rows: 24 })
    const attach1 = attachToSession(socketPath, client1)
    const attach2 = attachToSession(socketPath, client2)

    await new Promise<void>((resolve) => {
      const check = () => {
        if (client1.getOutput().includes('joined\n') && client2.getOutput().includes('joined\n')) {
          resolve()
          return
        }
        setTimeout(check, 10)
      }
      check()
    })

    expect(hostTransport.clientCount).toBe(2)
    expect(hostTransport.cols).toBe(80)
    expect(hostTransport.rows).toBe(24)

    client1.emitData('from-1')
    client2.emitData('from-2')
    hostTransport.write('echo-both\n')

    await new Promise<void>((resolve) => {
      const check = () => {
        if (
          receivedOnHost.includes('from-1') &&
          receivedOnHost.includes('from-2') &&
          client1.getOutput().includes('echo-both\n') &&
          client2.getOutput().includes('echo-both\n')
        ) {
          resolve()
          return
        }
        setTimeout(check, 10)
      }
      check()
    })

    // Detaching client2 leaves client1 connected and restores 100x30
    client2.emitData(DETACH_KEY)
    const res2 = await attach2
    expect(res2.detached).toBe(true)

    await new Promise<void>((resolve) => {
      const check = () => {
        if (hostTransport.clientCount === 1) {
          resolve()
          return
        }
        setTimeout(check, 10)
      }
      check()
    })
    expect(hostTransport.cols).toBe(100)
    expect(hostTransport.rows).toBe(30)

    server.close(0)
    const res1 = await attach1
    expect(res1.detached).toBe(false)
  })
})
