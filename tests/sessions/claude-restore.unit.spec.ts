import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  clearStoredClaudeSessionId,
  encodeClaudeProjectDir,
  extractClaudeSessionIdFromArgs,
  listClaudeSessionsForCwd,
  normalizeAppState,
  readStoredClaudeSessionId,
  resolveBuiltInAppRestoreCommand,
  selectClaudeSessionForTab,
  writeStoredClaudeSessionId
} from '../../src/sessions/restore'

const UUID_1 = '11111111-1111-4111-8111-111111111111'
const UUID_2 = '22222222-2222-4222-8222-222222222222'
const UUID_3 = '33333333-3333-4333-8333-333333333333'

describe('claude multi-tab session restore', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-claude-restore-'))
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('encodes project directories and extracts claude session IDs from args', () => {
    expect(encodeClaudeProjectDir('/home/user/my_app.v1')).toBe('-home-user-my-app-v1')

    expect(extractClaudeSessionIdFromArgs(['--resume', UUID_1])).toBe(UUID_1)
    expect(extractClaudeSessionIdFromArgs(['-r', UUID_1])).toBe(UUID_1)
    expect(extractClaudeSessionIdFromArgs([`--resume=${UUID_1}`])).toBe(UUID_1)
    expect(extractClaudeSessionIdFromArgs(['--session-id', UUID_2])).toBe(UUID_2)
    expect(extractClaudeSessionIdFromArgs([`--session-id=${UUID_2}`])).toBe(UUID_2)
    expect(extractClaudeSessionIdFromArgs(['--resume', 'not-a-uuid'])).toBeUndefined()
    expect(extractClaudeSessionIdFromArgs(['--', '--resume', UUID_1])).toBeUndefined()
  })

  it('reads, writes, clears, and normalizes stored claude session IDs', () => {
    expect(readStoredClaudeSessionId(undefined)).toBeUndefined()
    expect(readStoredClaudeSessionId(tmpDir)).toBeUndefined()

    writeStoredClaudeSessionId(tmpDir, 'invalid-id')
    expect(readStoredClaudeSessionId(tmpDir)).toBeUndefined()

    writeStoredClaudeSessionId(tmpDir, UUID_1)
    expect(readStoredClaudeSessionId(tmpDir)).toBe(UUID_1)

    expect(normalizeAppState({ claudeSessionId: UUID_1 })).toEqual({ claudeSessionId: UUID_1 })
    expect(normalizeAppState({ claudeSessionId: 'bad' })).toBeUndefined()

    clearStoredClaudeSessionId(undefined)
    clearStoredClaudeSessionId(tmpDir)
    expect(readStoredClaudeSessionId(tmpDir)).toBeUndefined()
  })

  it('lists claude sessions for a cwd and selects distinct unclaimed sessions across tabs', () => {
    const cwd = '/tmp/work/hal-repo'
    expect(listClaudeSessionsForCwd(cwd, tmpDir)).toEqual([])

    const projectDir = path.join(tmpDir, 'projects', encodeClaudeProjectDir(cwd))
    fs.mkdirSync(projectDir, { recursive: true })

    const file1 = path.join(projectDir, `${UUID_1}.jsonl`)
    const file2 = path.join(projectDir, `${UUID_2}.jsonl`)
    fs.writeFileSync(file1, '{}\n')
    fs.writeFileSync(file2, '{}\n')
    fs.writeFileSync(path.join(projectDir, 'not-a-uuid.jsonl'), '{}\n')
    fs.writeFileSync(path.join(projectDir, 'notes.txt'), 'ignore\n')
    fs.utimesSync(file1, new Date(1000), new Date(1000))
    fs.utimesSync(file2, new Date(2000), new Date(2000))

    const entries = listClaudeSessionsForCwd(cwd, tmpDir)
    expect(entries.map(e => e.id)).toEqual([UUID_1, UUID_2])

    // Tab 1 claims UUID_1, Tab 2 gets UUID_2 (newly created)
    expect(selectClaudeSessionForTab(entries, {
      claimedIds: new Set([UUID_1]),
      previousIds: new Set([UUID_1])
    })).toBe(UUID_2)

    // Keeps currentId when still unclaimed
    expect(selectClaudeSessionForTab(entries, {
      claimedIds: new Set([UUID_2]),
      currentId: UUID_1
    })).toBe(UUID_1)

    // Falls back to newest unclaimed entry
    expect(selectClaudeSessionForTab(entries, {
      claimedIds: new Set([UUID_1])
    })).toBe(UUID_2)

    // Returns undefined when all entries are claimed
    expect(selectClaudeSessionForTab(entries, {
      claimedIds: new Set([UUID_1, UUID_2])
    })).toBeUndefined()
  })

  it('resolves claude restore commands with per-tab session IDs or --continue fallback', () => {
    expect(resolveBuiltInAppRestoreCommand({
      program: 'claude',
      args: '--model sonnet',
      rawCommand: 'claude --model sonnet',
      appState: { claudeSessionId: UUID_1 }
    })).toBe(`claude --model sonnet --resume ${UUID_1}`)

    writeStoredClaudeSessionId(tmpDir, UUID_2)
    expect(resolveBuiltInAppRestoreCommand({
      program: 'claude',
      args: '--continue',
      rawCommand: 'claude --continue',
      tabStateDir: tmpDir
    })).toBe(`claude --resume ${UUID_2}`)

    expect(resolveBuiltInAppRestoreCommand({
      program: 'claude',
      args: `--session-id ${UUID_3}`,
      rawCommand: `claude --session-id ${UUID_3}`
    })).toBe(`claude --resume ${UUID_3}`)

    expect(resolveBuiltInAppRestoreCommand({
      program: 'claude',
      args: '',
      rawCommand: 'claude'
    })).toBe('claude --continue')

    expect(resolveBuiltInAppRestoreCommand({
      program: 'claude',
      args: '-p "summarize"',
      rawCommand: 'claude -p "summarize"'
    })).toBe('claude -p "summarize"')
  })
})
