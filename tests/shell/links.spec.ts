import { EventEmitter } from 'events'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import headless from '@xterm/headless'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest'

const mockSpawn = vi.fn(() => {
  const emitter = new EventEmitter() as EventEmitter & { unref: ReturnType<typeof vi.fn> }
  emitter.unref = vi.fn()
  return emitter
})

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>()
  return {
    ...actual,
    spawn: (...args: unknown[]) => mockSpawn(...args)
  }
})

import {
  OSC_22_POINTER_CURSOR,
  OSC_22_TEXT_CURSOR,
  findLinkTargetAtBufferPoint,
  findLinkTargetInTextAtCol,
  findUrlAtBufferPoint,
  findUrlInTextAtCol,
  openExternalTarget,
  openExternalUrl
} from '../../src/tools/screen'
import { ShellSession } from '../../src/shell'
import { TabManager } from '../../src/shell/tabs'
import { MemoryTerminalTransport } from '../../src/shell/transport'

const { Terminal } = headless

function writeTerminal(terminal: InstanceType<typeof Terminal>, data: string): Promise<void> {
  return new Promise(resolve => terminal.write(data, resolve))
}

describe('clickable links and hover pointer cursor', () => {
  beforeEach(() => {
    mockSpawn.mockClear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('extracts URLs at column positions and strips unbalanced trailing punctuation', () => {
    const line = 'See (https://example.com/path?a=1), or https://en.wikipedia.org/wiki/Foo_(bar).'
    expect(findUrlInTextAtCol(line, 10)).toBe('https://example.com/path?a=1')
    expect(findUrlInTextAtCol(line, 33)).toBeNull()
    expect(findUrlInTextAtCol(line, 45)).toBe('https://en.wikipedia.org/wiki/Foo_(bar)')
    expect(findUrlInTextAtCol(line, -1)).toBeNull()
    expect(findUrlInTextAtCol(line, 500)).toBeNull()
  })

  it('finds wrapped URLs across terminal buffer lines', async () => {
    const terminal = new Terminal({ cols: 30, rows: 10, allowProposedApi: true })
    await writeTerminal(terminal, 'Open https://example.com/very/long/wrapped/path/to/page now')

    expect(findUrlAtBufferPoint(terminal, 0, 10)).toBe('https://example.com/very/long/wrapped/path/to/page')
    expect(findUrlAtBufferPoint(terminal, 1, 5)).toBe('https://example.com/very/long/wrapped/path/to/page')
    expect(findUrlAtBufferPoint(terminal, 0, 1)).toBeNull()
    expect(findUrlAtBufferPoint(terminal, -1, 0)).toBeNull()
  })

  it('opens http/https URLs using the platform launcher and ignores non-http schemes', () => {
    openExternalUrl('file:///etc/passwd', 'linux')
    expect(mockSpawn).not.toHaveBeenCalled()

    openExternalUrl('https://github.com/rlgomes/hal', 'linux')
    expect(mockSpawn).toHaveBeenCalledWith('xdg-open', ['https://github.com/rlgomes/hal'], {
      detached: true,
      stdio: 'ignore'
    })

    openExternalUrl('https://github.com/rlgomes/hal', 'darwin')
    expect(mockSpawn).toHaveBeenCalledWith('open', ['https://github.com/rlgomes/hal'], {
      detached: true,
      stdio: 'ignore'
    })

    openExternalUrl('https://github.com/rlgomes/hal', 'win32')
    expect(mockSpawn).toHaveBeenCalledWith('cmd', ['/c', 'start', '', 'https://github.com/rlgomes/hal'], {
      detached: true,
      stdio: 'ignore'
    })
  })

  it('detects existing file paths (including :line:col) and ignores missing paths', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-file-links-'))
    const nestedDir = path.join(tmpDir, 'src')
    const filePath = path.join(nestedDir, 'app.ts')
    fs.mkdirSync(nestedDir, { recursive: true })
    fs.writeFileSync(filePath, 'export const ok = true\n')

    try {
      const line = `Check src/app.ts:42:5 or missing/nope.ts and/or 12/20 or ${filePath}`
      expect(findLinkTargetInTextAtCol(line, 10, tmpDir)).toBe(filePath)
      expect(findLinkTargetInTextAtCol(line, 28, tmpDir)).toBeNull()
      expect(findLinkTargetInTextAtCol(line, 43, tmpDir)).toBeNull()
      expect(findLinkTargetInTextAtCol(line, 51, tmpDir)).toBeNull()
      expect(findLinkTargetInTextAtCol(line, line.indexOf(filePath) + 3, tmpDir)).toBe(filePath)

      const terminal = new Terminal({ cols: 80, rows: 10, allowProposedApi: true })
      await writeTerminal(terminal, 'Error at src/app.ts:12:3')
      expect(findLinkTargetAtBufferPoint(terminal, 0, 12, tmpDir)).toBe(filePath)
      expect(findLinkTargetAtBufferPoint(terminal, 99, 0, tmpDir)).toBeNull()

      openExternalTarget('', 'linux')
      openExternalTarget(path.join(tmpDir, 'does-not-exist.txt'), 'linux')
      expect(mockSpawn).not.toHaveBeenCalled()

      openExternalTarget(filePath, 'darwin')
      expect(mockSpawn).toHaveBeenCalledWith('open', [filePath], {
        detached: true,
        stdio: 'ignore'
      })

      openExternalTarget(filePath, 'win32')
      expect(mockSpawn).toHaveBeenCalledWith('cmd', ['/c', 'start', '', filePath], {
        detached: true,
        stdio: 'ignore'
      })

      openExternalTarget(filePath, 'linux')
      expect(mockSpawn).toHaveBeenCalledWith('xdg-open', [filePath], {
        detached: true,
        stdio: 'ignore'
      })

      openExternalTarget('https://example.com', 'linux')
      expect(mockSpawn).toHaveBeenCalledWith('xdg-open', ['https://example.com'], {
        detached: true,
        stdio: 'ignore'
      })

      // ~/... path resolution
      const homeFile = path.join(os.tmpdir(), 'hal-home-link-test.txt')
      const origHome = process.env.HOME
      process.env.HOME = os.tmpdir()
      fs.writeFileSync(homeFile, 'hi\n')
      try {
        expect(findLinkTargetInTextAtCol('Open ~/hal-home-link-test.txt now', 10, tmpDir)).toBe(homeFile)
      } finally {
        if (origHome === undefined) delete process.env.HOME
        else process.env.HOME = origHome
        fs.rmSync(homeFile, { force: true })
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('switches cursor to OSC 22 pointer on hover over tabs and links, and opens links on click', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-links-test-'))
    const halConfigDir = path.join(tmpDir, 'cfg')
    fs.mkdirSync(halConfigDir, { recursive: true })
    fs.writeFileSync(path.join(halConfigDir, 'config.yaml'), 'hide_for_apps: []\n')
    const origHalConfig = process.env.HAL_CONFIG
    process.env.HAL_CONFIG = halConfigDir

    const transport = new MemoryTerminalTransport({
      cols: 80,
      rows: 24,
      isTTY: true,
      isInputTTY: true
    })
    const writeSpy = vi.spyOn(transport, 'write')
    const startSpy = vi.spyOn(ShellSession.prototype, 'start').mockResolvedValue(undefined)
    const manager = new TabManager({
      cwd: tmpDir,
      transport,
      scrollMode: 'managed',
      statusBarPosition: 'top'
    })

    try {
      await manager.start()
      const active = manager.getSessions()[0] as unknown as {
        terminal: InstanceType<typeof Terminal>
        isActive: boolean
        isPtyMouseTrackingEnabled: () => boolean
        getTabIndexAt: (col: number, row: number) => number | null
        getLinkAtScreenPoint: (col: number, row: number) => string | null
        handleInput: (chunk: string) => Promise<void>
      }
      active.isActive = true
      await writeTerminal(active.terminal, 'Visit https://example.com/docs for details')

      // Hover over tab header -> pointer; clicking tab header keeps pointer (no OSC_22_TEXT_CURSOR reset)
      vi.spyOn(active, 'getTabIndexAt').mockImplementation((col, row) => (row === 2 && col === 3 ? 0 : null))
      writeSpy.mockClear()
      await (manager as unknown as { handleInput: (c: string) => Promise<void> }).handleInput('\x1b[<35;3;2M')
      expect(writeSpy).toHaveBeenCalledWith(OSC_22_POINTER_CURSOR)

      writeSpy.mockClear()
      await (manager as unknown as { handleInput: (c: string) => Promise<void> }).handleInput('\x1b[<0;3;2M')
      await (manager as unknown as { handleInput: (c: string) => Promise<void> }).handleInput('\x1b[<0;3;2m')
      expect(writeSpy).toHaveBeenCalledWith(`${OSC_22_TEXT_CURSOR}${OSC_22_POINTER_CURSOR}`)

      writeSpy.mockClear()
      await (manager as unknown as { handleInput: (c: string) => Promise<void> }).handleInput('\x1b[<35;50;10M')
      expect(writeSpy).toHaveBeenCalledWith(OSC_22_TEXT_CURSOR)

      // Plain hover over URL does NOT switch to pointer; Ctrl/Alt hover DOES
      writeSpy.mockClear()
      await (manager as unknown as { handleInput: (c: string) => Promise<void> }).handleInput('\x1b[<35;12;4M')
      expect(writeSpy).not.toHaveBeenCalledWith(OSC_22_POINTER_CURSOR)

      // Ctrl+hover (35 | 16 = 51) over URL on row 4 -> pointer
      writeSpy.mockClear()
      await (manager as unknown as { handleInput: (c: string) => Promise<void> }).handleInput('\x1b[<51;12;4M')
      expect(writeSpy).toHaveBeenCalledWith(OSC_22_POINTER_CURSOR)
      expect(active.getLinkAtScreenPoint(12, 4)).toBe('https://example.com/docs')

      // Plain click & release on URL -> does NOT open URL
      mockSpawn.mockClear()
      await active.handleInput('\x1b[<0;12;4M')
      await active.handleInput('\x1b[<0;12;4m')
      expect(mockSpawn).not.toHaveBeenCalled()

      // Ctrl+click & release on URL (0 | 16 = 16) at col 13 -> opens URL
      await active.handleInput('\x1b[<16;13;4M')
      await active.handleInput('\x1b[<16;13;4m')
      expect(mockSpawn).toHaveBeenCalledWith(
        expect.any(String),
        expect.arrayContaining(['https://example.com/docs']),
        expect.objectContaining({ detached: true, stdio: 'ignore' })
      )

      // Ctrl+drag across URL -> does NOT open URL
      mockSpawn.mockClear()
      await active.handleInput('\x1b[<16;12;4M')
      await active.handleInput('\x1b[<48;20;4M')
      await active.handleInput('\x1b[<16;20;4m')
      expect(mockSpawn).not.toHaveBeenCalled()

      // Alt+hover (35 | 8 = 43) and Alt+click (0 | 8 = 8) on an existing file path in cwd -> pointer cursor & OS open
      const sampleFile = path.join(tmpDir, 'notes.txt')
      fs.writeFileSync(sampleFile, 'hello\n')
      await writeTerminal(active.terminal, '\r\nEdit notes.txt:3 now')
      await (manager as unknown as { handleInput: (c: string) => Promise<void> }).handleInput('\x1b[<35;50;10M')
      writeSpy.mockClear()
      await (manager as unknown as { handleInput: (c: string) => Promise<void> }).handleInput('\x1b[<43;8;5M')
      expect(writeSpy).toHaveBeenCalledWith(OSC_22_POINTER_CURSOR)
      await active.handleInput('\x1b[<8;8;5M')
      await active.handleInput('\x1b[<8;8;5m')
      expect(mockSpawn).toHaveBeenCalledWith(
        expect.any(String),
        expect.arrayContaining([sampleFile]),
        expect.objectContaining({ detached: true, stdio: 'ignore' })
      )
      // Tab switch while hovering re-applies OSC 22 pointer via reapplyHoverCursor
      await manager.createTab()
      manager.switchToTab(0)
      await (manager as unknown as { handleInput: (c: string) => Promise<void> }).handleInput('\x1b[<35;3;2M')
      writeSpy.mockClear()
      manager.switchToTab(1)
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(writeSpy).toHaveBeenCalledWith(`${OSC_22_TEXT_CURSOR}${OSC_22_POINTER_CURSOR}`)

      // Wheel, middle-button, and PTY mouse-tracking pass-through branches
      await (manager as unknown as { handleInput: (c: string) => Promise<void> }).handleInput('\x1b[<64;3;2M')
      await (manager as unknown as { handleInput: (c: string) => Promise<void> }).handleInput('\x1b[<1;3;2M')
      const tab1 = manager.getSessions()[1] as unknown as { isPtyMouseTrackingEnabled: () => boolean }
      vi.spyOn(tab1, 'isPtyMouseTrackingEnabled').mockReturnValue(true)
      await (manager as unknown as { handleInput: (c: string) => Promise<void> }).handleInput('\x1b[<35;3;2M')
    } finally {
      startSpy.mockRestore()
      ;(manager as unknown as { cleanup: () => void }).cleanup()
      if (origHalConfig === undefined) delete process.env.HAL_CONFIG
      else process.env.HAL_CONFIG = origHalConfig
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
