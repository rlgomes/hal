import { execFileSync } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import * as YAML from 'yaml'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it
} from 'vitest'

import { getSessionDir, loadSession, markSessionActive, saveSession } from '../../src/sessions'
import { selectToolsForInput } from '../../src/tools/router'
import { getSessionTools } from '../../src/tools/sessions'
import type { ToolContext } from '../../src/tools'

function initBareRepo(dir: string): void {
  fs.mkdirSync(dir, { recursive: true })
  execFileSync('git', ['init', '--bare', dir], { stdio: 'pipe' })
}

function generateTestSshKey(dir: string): { privateKeyPath: string; publicKeyPath: string } {
  const privateKeyPath = path.join(dir, 'id_ed25519')
  const publicKeyPath = `${privateKeyPath}.pub`
  execFileSync('ssh-keygen', ['-t', 'ed25519', '-N', '', '-f', privateKeyPath, '-C', 'test@hal'], { stdio: 'pipe' })
  return { privateKeyPath, publicKeyPath }
}

function createMockAgeBin(dir: string): string {
  const scriptPath = path.join(dir, 'mock-age')
  const script = `#!/usr/bin/env node
const fs = require('fs')
const args = process.argv.slice(2)
const mode = args[0]
const outPath = args[args.indexOf('-o') + 1]
const inPath = args[args.length - 1]
const magic = Buffer.from('age-encryption.org/v1\\nMOCK:', 'utf-8')
if (mode === '-e') {
  fs.writeFileSync(outPath, Buffer.concat([magic, fs.readFileSync(inPath).reverse()]))
} else if (mode === '-d') {
  const raw = fs.readFileSync(inPath)
  fs.writeFileSync(outPath, raw.subarray(magic.length).reverse())
} else {
  process.exit(1)
}
`
  fs.writeFileSync(scriptPath, script, { mode: 0o755 })
  return scriptPath
}

describe('session store LLM tools', () => {
  const origSessionsDir = process.env.HAL_SESSIONS_DIR
  const origAgeBin = process.env.HAL_AGE_BIN
  let tmpDir: string
  let remoteRepo: string
  let cacheDir: string
  let configPath: string
  let identityFile: string
  let publicKeyFile: string
  let context: ToolContext

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-session-tools-'))
    remoteRepo = path.join(tmpDir, 'remote.git')
    cacheDir = path.join(tmpDir, 'cache')
    configPath = path.join(tmpDir, 'config.yaml')
    initBareRepo(remoteRepo)
    const keypair = generateTestSshKey(tmpDir)
    identityFile = keypair.privateKeyPath
    publicKeyFile = keypair.publicKeyPath
    process.env.HAL_AGE_BIN = createMockAgeBin(tmpDir)
    fs.writeFileSync(configPath, YAML.stringify({}))
    process.env.HAL_SESSIONS_DIR = path.join(tmpDir, 'sessions')
    context = {
      configPath
    } as ToolContext
  })

  afterEach(() => {
    if (origSessionsDir === undefined) delete process.env.HAL_SESSIONS_DIR
    else process.env.HAL_SESSIONS_DIR = origSessionsDir
    if (origAgeBin === undefined) delete process.env.HAL_AGE_BIN
    else process.env.HAL_AGE_BIN = origAgeBin
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  function toolByName(name: string) {
    const found = getSessionTools(context).find(t => t.name === name)
    if (!found) {
      throw new Error(`Missing tool ${name}`)
    }
    return found
  }

  it('configures, lists, pushes, pulls, deletes, and unsets sessions through tools', async () => {
    const configure = toolByName('configure_session_store')
    const listSaved = toolByName('list_saved_sessions')
    const getInfo = toolByName('get_session_info')
    const listRemote = toolByName('list_remote_sessions')
    const push = toolByName('push_session')
    const pull = toolByName('pull_session')
    const del = toolByName('delete_remote_session')
    const delLocal = toolByName('delete_local_session')
    const renameLocal = toolByName('rename_local_session')
    const renameRemote = toolByName('rename_remote_session')

    // Unconfigured inspection and error on remote ops
    expect(JSON.parse(await configure.invoke({}))).toEqual({
      configured: false,
      store: null
    })
    await expect(listRemote.invoke({})).rejects.toThrow(/No remote session store configured/)

    // Configure git store
    const configured = JSON.parse(await configure.invoke({
      url: remoteRepo,
      branch: 'main',
      path: cacheDir,
      identityFile,
      publicKey: publicKeyFile
    }))
    expect(configured.configured).toBe(true)
    expect(configured.store.url).toBe(remoteRepo)

    // Save local session and list saved
    saveSession({
      id: 'tool-sess',
      cwd: '/tmp/tool',
      promptHistory: ['ls'],
      runningCommand: 'vim app.ts',
      screen: 'tool screen'
    })
    const saved = JSON.parse(await listSaved.invoke({}))
    expect(saved.sessions).toHaveLength(1)
    expect(saved.sessions[0].id).toBe('tool-sess')
    expect(saved.sessions[0].runningCommands).toEqual(['vim app.ts'])

    const localInfo = JSON.parse(await getInfo.invoke({ id: 'tool-sess' }))
    expect(localInfo.source).toBe('local')
    expect(localInfo.session.cwd).toBe('/tmp/tool')
    await expect(getInfo.invoke({})).rejects.toThrow(/No session id provided/)
    await expect(getInfo.invoke({ id: 'missing-sess' })).rejects.toThrow(/not found/)

    // Push using explicit id & list remote
    const pushed = JSON.parse(await push.invoke({ id: 'tool-sess' }))
    expect(pushed.pushed).toBe(true)
    expect(pushed.session.id).toBe('tool-sess')

    // Push without id errors when no active sessionId is present
    await expect(push.invoke({})).rejects.toThrow(/No session id provided/)

    // Push without id defaults to context.sessionId when active
    const pushCurrent = getSessionTools({ configPath, sessionId: 'tool-sess' } as ToolContext)
      .find(t => t.name === 'push_session')!
    expect(JSON.parse(await pushCurrent.invoke({})).session.id).toBe('tool-sess')

    // Rename remote session and rename it back
    const renamedRemote = JSON.parse(await renameRemote.invoke({ oldId: 'tool-sess', newId: 'tool-sess-remote' }))
    expect(renamedRemote.renamed).toBe(true)
    expect(renamedRemote.newId).toBe('tool-sess-remote')
    await renameRemote.invoke({ oldId: 'tool-sess-remote', newId: 'tool-sess' })

    const remote = JSON.parse(await listRemote.invoke({}))
    expect(remote.sessions).toHaveLength(1)
    expect(remote.sessions[0].id).toBe('tool-sess')

    const remoteInfo = JSON.parse(await getInfo.invoke({ id: 'tool-sess', remote: true }))
    expect(remoteInfo.source).toBe('remote')
    expect(remoteInfo.session.id).toBe('tool-sess')
    await expect(getInfo.invoke({ id: 'missing-sess', remote: true })).rejects.toThrow(/not found/)

    // Pull after removing local copy
    fs.rmSync(getSessionDir('tool-sess'), { recursive: true, force: true })
    const pulled = JSON.parse(await pull.invoke({ id: 'tool-sess' }))
    expect(pulled.pulled).toBe(true)
    expect(pulled.id).toBe('tool-sess')

    // Delete remote
    const deleted = JSON.parse(await del.invoke({ id: 'tool-sess' }))
    expect(deleted.deleted).toBe(true)

    // Delete local (refuses active session, succeeds when inactive, returns false when missing)
    markSessionActive('tool-sess', process.pid)
    await expect(delLocal.invoke({ id: 'tool-sess' })).rejects.toThrow(/currently active/)
    fs.unlinkSync(path.join(getSessionDir('tool-sess'), 'active.pid'))
    // Rename local session and delete it
    const renamedLocal = JSON.parse(await renameLocal.invoke({ oldId: 'tool-sess', newId: 'tool-sess-renamed' }))
    expect(renamedLocal.renamed).toBe(true)
    expect(renamedLocal.newId).toBe('tool-sess-renamed')
    expect(JSON.parse(await delLocal.invoke({ id: 'tool-sess-renamed' }))).toEqual({
      deleted: true,
      id: 'tool-sess-renamed'
    })
    expect(loadSession('tool-sess-renamed')).toBeNull()
    expect(JSON.parse(await delLocal.invoke({ id: 'tool-sess' }))).toEqual({
      deleted: false,
      id: 'tool-sess'
    })

    // Unset store config
    const unset = JSON.parse(await configure.invoke({ unset: true }))
    expect(unset).toEqual({ configured: false, removed: true })
  })

  it('purges old local and remote sessions via purge_sessions with dryRun and active-session protection', async () => {
    const tools = getSessionTools(context)
    const configure = tools.find(t => t.name === 'configure_session_store')!
    const push = tools.find(t => t.name === 'push_session')!
    const purge = tools.find(t => t.name === 'purge_sessions')!

    // Configure remote store
    await configure.invoke({
      url: remoteRepo,
      path: cacheDir,
      identityFile,
      publicKey: publicKeyFile
    })

    // Create an old local session (40 days ago), an active old session, and a recent session
    const oldDate = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString()
    const recentDate = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString()

    saveSession({ id: 'old-inactive', activeTabIndex: 0, tabs: [{ id: 't1', cwd: tmpDir, promptHistory: [] }] })
    saveSession({ id: 'old-active', activeTabIndex: 0, tabs: [{ id: 't2', cwd: tmpDir, promptHistory: [] }] })
    saveSession({ id: 'recent-sess', activeTabIndex: 0, tabs: [{ id: 't3', cwd: tmpDir, promptHistory: [] }] })

    const setUpdatedAt = (id: string, iso: string) => {
      const metaPath = path.join(getSessionDir(id), 'session.json')
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'))
      meta.createdAt = iso
      meta.updatedAt = iso
      fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2))
    }

    setUpdatedAt('old-inactive', oldDate)
    setUpdatedAt('old-active', oldDate)
    setUpdatedAt('recent-sess', recentDate)
    markSessionActive('old-active', process.pid)

    // Push old-inactive and recent-sess to remote before purging locally
    await push.invoke({ id: 'old-inactive' })
    await push.invoke({ id: 'recent-sess' })

    // Local dry-run (days: 7)
    const dryLocal = JSON.parse(await purge.invoke({ days: 7, dryRun: true }))
    expect(dryLocal.source).toBe('local')
    expect(dryLocal.dryRun).toBe(true)
    expect(dryLocal.purged).toEqual(['old-inactive'])
    expect(dryLocal.skippedActive).toEqual(['old-active'])
    expect(loadSession('old-inactive')).not.toBeNull()

    // Local purge (days: 7)
    const purgedLocal = JSON.parse(await purge.invoke({ days: 7 }))
    expect(purgedLocal.purged).toEqual(['old-inactive'])
    expect(purgedLocal.skippedActive).toEqual(['old-active'])
    expect(loadSession('old-inactive')).toBeNull()
    expect(loadSession('recent-sess')).not.toBeNull()

    // Local purge --all (should purge recent-sess, still skip old-active)
    const purgedAll = JSON.parse(await purge.invoke({ all: true }))
    expect(purgedAll.purged).toEqual(['recent-sess'])
    expect(purgedAll.skippedActive).toEqual(['old-active'])
    expect(loadSession('recent-sess')).toBeNull()

    // Remote dry-run and purge (days: 7)
    const dryRemote = JSON.parse(await purge.invoke({ days: 7, dryRun: true, remote: true }))
    expect(dryRemote.source).toBe('remote')
    expect(dryRemote.purged).toEqual(['old-inactive'])

    const purgedRemote = JSON.parse(await purge.invoke({ days: 7, remote: true }))
    expect(purgedRemote.source).toBe('remote')
    expect(purgedRemote.purged).toEqual(['old-inactive'])

    await expect(purge.invoke({ days: 0, remote: true })).rejects.toThrow(/positive number/)

    // Cleanup active lock
    fs.unlinkSync(path.join(getSessionDir('old-active'), 'active.pid'))
    await configure.invoke({ unset: true })
  })

  it('routes session store tools only for relevant prompts and excludes peer tools', () => {
    const tools = [
      ...getSessionTools(context),
      { name: 'list_peer_sessions' },
      { name: 'inspect_peer_session' }
    ]
    const namesForPush = selectToolsForInput(tools, { input: 'push my saved session to the git store' }).map(t => t.name)
    const namesForRemoteList = selectToolsForInput(tools, { input: 'list remote sessions' }).map(t => t.name)
    const namesForLocalList = selectToolsForInput(tools, { input: 'list local sessions' }).map(t => t.name)
    const namesForDelete = selectToolsForInput(tools, { input: 'delete session foo' }).map(t => t.name)
    const namesForPurge = selectToolsForInput(tools, { input: 'purge old sessions' }).map(t => t.name)
    const namesForCleanup = selectToolsForInput(tools, { input: 'clean up sessions older than 7 days' }).map(t => t.name)
    const namesForRename = selectToolsForInput(tools, { input: 'rename session foo to bar' }).map(t => t.name)
    const namesForInfo = selectToolsForInput(tools, { input: 'show session info for foo' }).map(t => t.name)
    const namesForConfig = selectToolsForInput(tools, { input: 'configure session store git@github.com:me/hal.git' }).map(t => t.name)
    const namesForUnrelated = selectToolsForInput(tools, { input: 'what files are in this directory' }).map(t => t.name)

    expect(namesForPush).toContain('push_session')
    expect(namesForPush).toContain('list_saved_sessions')
    expect(namesForPush).not.toContain('list_peer_sessions')
    expect(namesForRemoteList).toContain('list_remote_sessions')
    expect(namesForRemoteList).not.toContain('list_peer_sessions')
    expect(namesForLocalList).toContain('list_saved_sessions')
    expect(namesForLocalList).not.toContain('list_peer_sessions')
    expect(namesForDelete).toContain('delete_local_session')
    expect(namesForDelete).toContain('delete_remote_session')
    expect(namesForPurge).toContain('purge_sessions')
    expect(namesForPurge).not.toContain('list_peer_sessions')
    expect(namesForCleanup).toContain('purge_sessions')
    expect(namesForCleanup).not.toContain('list_peer_sessions')
    expect(namesForRename).toContain('rename_local_session')
    expect(namesForRename).toContain('rename_remote_session')
    expect(namesForInfo).toContain('get_session_info')
    expect(namesForInfo).not.toContain('list_peer_sessions')
    expect(namesForConfig).toContain('configure_session_store')
    expect(namesForUnrelated).toEqual([])
  })
})
