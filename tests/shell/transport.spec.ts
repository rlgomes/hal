import { describe, expect, it, vi } from 'vitest'
import {
  AttachableTerminalTransport,
  MemoryTerminalTransport,
  ProcessTerminalTransport
} from '../../src/shell/transport'

describe('TerminalTransport', () => {
  describe('MemoryTerminalTransport', () => {
    it('tracks writes, raw mode, input state, data, and resize events', () => {
      const transport = new MemoryTerminalTransport({ cols: 100, rows: 40 })
      expect(transport.cols).toBe(100)
      expect(transport.rows).toBe(40)
      expect(transport.isTTY).toBe(true)
      expect(transport.isInputTTY).toBe(true)
      expect(transport.isRaw).toBe(false)

      transport.setRawMode(true)
      expect(transport.isRaw).toBe(true)

      transport.resumeInput()
      expect(transport.inputResumed).toBe(true)
      expect(transport.inputPaused).toBe(false)

      transport.pauseInput()
      expect(transport.inputPaused).toBe(true)
      expect(transport.inputResumed).toBe(false)

      expect(transport.write('hello ')).toBe(true)
      expect(transport.write('world')).toBe(true)
      expect(transport.getOutput()).toBe('hello world')
      transport.clearOutput()
      expect(transport.getOutput()).toBe('')

      const received: string[] = []
      const resizes: Array<[number, number]> = []
      const offData = transport.onData((d) => received.push(d))
      const offResize = transport.onResize((c, r) => resizes.push([c, r]))

      transport.emitData('abc')
      transport.emitResize(120, 50)
      expect(received).toEqual(['abc'])
      expect(resizes).toEqual([[120, 50]])
      expect(transport.cols).toBe(120)
      expect(transport.rows).toBe(50)

      offData()
      offResize()
      transport.emitData('ignored')
      transport.emitResize(80, 24)
      expect(received).toEqual(['abc'])
      expect(resizes).toEqual([[120, 50]])

      transport.dispose()
    })
  })

  describe('AttachableTerminalTransport', () => {
    it('no-ops writes when detached, broadcasts to multiple clients, and uses smallest dimensions', () => {
      const attachable = new AttachableTerminalTransport()
      expect(attachable.isAttached).toBe(false)
      expect(attachable.isTTY).toBe(false)
      expect(attachable.isInputTTY).toBe(false)
      expect(attachable.isRaw).toBe(false)
      expect(attachable.cols).toBe(80)
      expect(attachable.rows).toBe(24)
      expect(attachable.write('dropped')).toBe(false)

      const received: string[] = []
      const resizes: Array<[number, number]> = []
      attachable.onData((d) => received.push(d))
      attachable.onResize((c, r) => resizes.push([c, r]))

      attachable.setRawMode(true)
      attachable.resumeInput()

      const client1 = new MemoryTerminalTransport({ cols: 110, rows: 35 })
      attachable.attach(client1)
      expect(attachable.isAttached).toBe(true)
      expect(attachable.clientCount).toBe(1)
      expect(attachable.isTTY).toBe(true)
      expect(client1.isRaw).toBe(true)
      expect(client1.inputResumed).toBe(true)
      expect(resizes).toEqual([[110, 35]])

      expect(attachable.write('to-all-1')).toBe(true)
      expect(client1.getOutput()).toBe('to-all-1')

      client1.emitData('from-1')
      expect(received).toEqual(['from-1'])

      // Larger client2 joins: effective size stays smallest (110x35)
      const client2 = new MemoryTerminalTransport({ cols: 140, rows: 45 })
      attachable.attach(client2)
      expect(attachable.clientCount).toBe(2)
      expect(attachable.cols).toBe(110)
      expect(attachable.rows).toBe(35)
      expect(client2.isRaw).toBe(true)
      expect(client2.inputResumed).toBe(true)

      // Both clients receive writes and can send input
      client1.emitData('also-1')
      client2.emitData('from-2')
      expect(received).toEqual(['from-1', 'also-1', 'from-2'])

      attachable.write('|shared')
      expect(client1.getOutput()).toBe('to-all-1|shared')
      expect(client2.getOutput()).toBe('|shared')

      // Smaller client3 joins: effective size shrinks to 90x30
      const client3 = new MemoryTerminalTransport({ cols: 90, rows: 30 })
      attachable.attach(client3)
      expect(attachable.cols).toBe(90)
      expect(attachable.rows).toBe(30)

      // Detaching client3 expands effective size back to 110x35
      expect(attachable.detach(client3)).toBe(client3)
      expect(attachable.cols).toBe(110)
      expect(attachable.rows).toBe(35)

      // Detaching client1 expands effective size to client2's 140x45
      expect(attachable.detach(client1)).toBe(client1)
      expect(attachable.cols).toBe(140)
      expect(attachable.rows).toBe(45)

      // Stale client1 input is ignored after detach
      client1.emitData('stale-1')
      expect(received).toEqual(['from-1', 'also-1', 'from-2'])

      attachable.pauseInput()
      expect(client2.inputPaused).toBe(true)

      const detached = attachable.detach()
      expect(detached).toBe(client2)
      expect(attachable.isAttached).toBe(false)
      expect(attachable.clientCount).toBe(0)
      expect(attachable.cols).toBe(140)
      expect(attachable.rows).toBe(45)
      expect(attachable.write('dropped-again')).toBe(false)

      attachable.dispose()
    })
  })

  describe('ProcessTerminalTransport', () => {
    it('delegates to process.stdin and process.stdout and cleans up listeners on dispose', () => {
      const transport = new ProcessTerminalTransport()
      const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
      const dataListener = vi.fn()
      const resizeListener = vi.fn()

      const offData = transport.onData(dataListener)
      const offResize = transport.onResize(resizeListener)

      transport.write('ping')
      expect(writeSpy).toHaveBeenCalledWith('ping')

      process.stdin.emit('data', Buffer.from('key'))
      expect(dataListener).toHaveBeenCalledWith('key')

      process.stdout.emit('resize')
      expect(resizeListener).toHaveBeenCalledWith(transport.cols, transport.rows)

      offData()
      offResize()
      transport.dispose()
      writeSpy.mockRestore()
    })
  })
})
