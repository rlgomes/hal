import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { getMessagesConfig } from '../../src/config'
import {
  appendHalMessage,
  clearHalMessages,
  pruneHalMessages,
  readHalMessages
} from '../../src/shell/messages'
import { Spinner } from '../../src/shell/spinner'
import { ShellSession } from '../../src/shell'
import { TerminalTransport } from '../../src/shell/transport'
import { getShellControlTools } from '../../src/tools/shell'
import { selectToolsForInput } from '../../src/tools/router'

function makeNullTransport(): TerminalTransport {
  return {
    isTTY: false,
    isInputTTY: false,
    isRaw: false,
    cols: 80,
    rows: 24,
    write: () => {},
    setRawMode: () => {},
    resumeInput: () => {},
    pauseInput: () => {},
    onData: () => () => {},
    onResize: () => () => {}
  }
}

describe('Hal Messages & State Log', () => {
  let tmpDir: string
  let logPath: string
  let origLogEnv: string | undefined

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-messages-test-'))
    logPath = path.join(tmpDir, 'logs', 'hal-messages.jsonl')
    origLogEnv = process.env.HAL_MESSAGES_LOG_PATH
    process.env.HAL_MESSAGES_LOG_PATH = logPath
  })

  afterEach(() => {
    if (origLogEnv === undefined) {
      delete process.env.HAL_MESSAGES_LOG_PATH
    } else {
      process.env.HAL_MESSAGES_LOG_PATH = origLogEnv
    }
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('resolves messages config defaults and snake_case / camelCase overrides', () => {
    expect(getMessagesConfig({}).retentionHours).toBe(24)
    expect(getMessagesConfig({ messages: { retention_hours: 48 } }).retentionHours).toBe(48)
    expect(getMessagesConfig({ messages: { retentionHours: 0 } }).retentionHours).toBe(0)
    expect(getMessagesConfig({ messages: { retention_hours: -5 } }).retentionHours).toBe(24)
  })

  it('appends, reads, filters, prunes by retentionHours, and clears messages', () => {
    const now = Date.parse('2026-12-26T12:00:00.000Z')
    const oldTs = new Date(now - 26 * 3600 * 1000).toISOString()
    const recentTs = new Date(now - 2 * 3600 * 1000).toISOString()

    appendHalMessage({ timestamp: oldTs, kind: 'message', message: 'stale-msg' }, { logPath, retentionHours: 0 })
    appendHalMessage({ timestamp: recentTs, kind: 'state', status: 'Working', color: 'orange', message: 'Running npm test' }, { logPath, retentionHours: 0 })
    appendHalMessage({ timestamp: new Date(now).toISOString(), kind: 'message', color: 'green', message: 'Tests passed.' }, { logPath, retentionHours: 0 })

    const onlyMessages = readHalMessages({ logPath, retentionHours: 24, kind: 'message', nowMs: now })
    expect(onlyMessages.map(e => e.message)).toEqual(['Tests passed.'])

    const allRecent = readHalMessages({ logPath, retentionHours: 24, nowMs: now })
    expect(allRecent).toHaveLength(2)

    const pruned = pruneHalMessages(1, { logPath, nowMs: now })
    expect(pruned).toBe(1)

    // Append malformed line + older entry, then test olderThanHours and limit
    fs.appendFileSync(logPath, 'not-valid-json\n', 'utf8')
    appendHalMessage({ timestamp: new Date(now - 5 * 3600 * 1000).toISOString(), kind: 'alert', message: 'older-alert' }, { logPath, retentionHours: 24, nowMs: now })
    appendHalMessage({ timestamp: new Date(now).toISOString(), kind: 'message', message: 'newest-msg' }, { logPath, retentionHours: 24, nowMs: now })

    const limited = readHalMessages({ logPath, retentionHours: 0, limit: 2 })
    expect(limited.map(e => e.message)).toEqual(['older-alert', 'newest-msg'])

    const partialClear = clearHalMessages({ logPath, olderThanHours: 3, nowMs: now })
    expect(partialClear.removed).toBe(1)
    expect(partialClear.remaining).toBe(2)

    const cleared = clearHalMessages({ logPath })
    expect(cleared).toEqual({ removed: 2, remaining: 0 })
    expect(readHalMessages({ logPath, retentionHours: 24, nowMs: now })).toEqual([])
    expect(clearHalMessages({ logPath: path.join(tmpDir, 'missing.jsonl') })).toEqual({ removed: 0, remaining: 0 })
    expect(pruneHalMessages(24, { logPath: path.join(tmpDir, 'missing.jsonl') })).toBe(0)
  })

  it('captures Spinner say() messages and deduplicated state transitions', () => {
    const spinner = new Spinner('bottom', makeNullTransport())
    const captured: Array<{ kind: string, status?: string, message: string }> = []
    spinner.setMessageLogHandler((entry) => {
      captured.push({ kind: entry.kind, status: entry.status, message: entry.message })
    })

    spinner.idle()
    spinner.idle()
    spinner.running('npm test')
    spinner.say('Tests passed.', { color: 'green', ttlMs: 0 })
    spinner.say('   ', { ttlMs: 0 })
    spinner.error('Command failed')
    spinner.idle(true)
    spinner.start('Thinking deeply')
    spinner.waiting('Waiting for input', true)

    expect(captured).toEqual([
      { kind: 'state', status: 'Watching', message: 'Watching' },
      { kind: 'state', status: 'Working', message: "Running 'npm test'" },
      { kind: 'message', status: undefined, message: 'Tests passed.' },
      { kind: 'state', status: 'Failed', message: 'Command failed' },
      { kind: 'state', status: 'Watching', message: 'Watching' },
      { kind: 'state', status: 'Thinking', message: 'Thinking deeply' },
      { kind: 'state', status: 'Waiting', message: 'Waiting for input' }
    ])
  })

  it('logs spinner messages from ShellSession when HAL_LOG_MESSAGES=1', () => {
    const prevLogFlag = process.env.HAL_LOG_MESSAGES
    process.env.HAL_LOG_MESSAGES = '1'
    const session = new ShellSession({
      cwd: tmpDir,
      transport: makeNullTransport(),
      managed: true
    })
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const raw = session as any
      raw.spinner.say('Session banner test', { color: 'green', ttlMs: 0 })
      const entries = readHalMessages({ logPath, retentionHours: 24 })
      expect(entries.some(e => e.message === 'Session banner test')).toBe(true)
    } finally {
      session.terminate()
      if (prevLogFlag === undefined) delete process.env.HAL_LOG_MESSAGES
      else process.env.HAL_LOG_MESSAGES = prevLogFlag
    }
  })

  it('exposes hal_messages tool and routes message-log intents cleanly', async () => {
    const tools = getShellControlTools({})
    const routed = selectToolsForInput(tools, { input: 'show my recent hal messages and state changes' }).map(t => t.name)
    expect(routed).toContain('hal_messages')

    const unrelated = selectToolsForInput(tools, { input: 'list files in src' }).map(t => t.name)
    expect(unrelated).not.toContain('hal_messages')

    appendHalMessage({
      timestamp: new Date().toISOString(),
      kind: 'message',
      color: 'yellow',
      message: 'Tip: save that workflow as a recipe'
    }, { logPath, retentionHours: 24 })

    const msgTool = tools.find(t => t.name === 'hal_messages')!
    const readRes = JSON.parse(await msgTool.invoke({ action: 'read', limit: 10 }))
    expect(readRes.count).toBe(1)
    expect(readRes.entries[0].message).toContain('recipe')

    const clearRes = JSON.parse(await msgTool.invoke({ action: 'clear' }))
    expect(clearRes.removed).toBe(1)
  })
})
