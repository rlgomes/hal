import { execFileSync } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { Command } from 'commander'
import * as YAML from 'yaml'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest'

import {
  getSessionStoreConfig,
  getSessionsConfig
} from '../../src/config'
import {
  getLastSessionId,
  getSessionDir,
  getSessionTabDir,
  loadSession,
  markSessionActive,
  renameLocalSession,
  saveSession
} from '../../src/sessions'
import { registerSessionCommands } from '../../src/sessions/cli'
import {
  GitSessionStore,
  buildGitSshCommand,
  normalizeGitRepoUrl
} from '../../src/sessions/git-store'
import { createSessionStore } from '../../src/sessions/store'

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

describe('session store config', () => {
  it('returns null when store url is missing or not configured', () => {
    expect(getSessionStoreConfig(undefined)).toBeNull()
    expect(getSessionStoreConfig({})).toBeNull()
    expect(getSessionStoreConfig({ sessions: {} })).toBeNull()
    expect(getSessionStoreConfig({ sessions: { store: { type: 'git' } } })).toBeNull()
    expect(getSessionsConfig({}).store).toBeUndefined()
  })

  it('parses snake_case and camelCase store options with defaults', () => {
    const config = getSessionStoreConfig({
      sessions: {
        store: {
          url: 'git+ssh://git@github.com/user/hal-sessions.git',
          branch: 'sync',
          path: '~/my-session-store',
          identity_file: '~/.ssh/hal_key',
          ssh_options: ['-o', 'StrictHostKeyChecking=accept-new']
        }
      }
    })
    const camelConfig = getSessionStoreConfig({
      store: {
        type: 'GIT',
        url: 'git@github.com:user/hal-sessions.git',
        identityFile: '/tmp/key',
        sshOptions: ['-o', 'BatchMode=yes']
      }
    })

    expect(config).toEqual({
      type: 'git',
      url: 'git+ssh://git@github.com/user/hal-sessions.git',
      branch: 'sync',
      cachePath: path.join(os.homedir(), 'my-session-store'),
      identityFile: path.join(os.homedir(), '.ssh/hal_key'),
      sshOptions: ['-o', 'StrictHostKeyChecking=accept-new']
    })
    expect(camelConfig).toEqual({
      type: 'git',
      url: 'git@github.com:user/hal-sessions.git',
      branch: 'main',
      identityFile: '/tmp/key',
      sshOptions: ['-o', 'BatchMode=yes']
    })
    expect(getSessionsConfig({
      sessions: {
        store: {
          url: 'git@github.com:user/hal-sessions.git'
        }
      }
    }).store).toEqual({
      type: 'git',
      url: 'git@github.com:user/hal-sessions.git',
      branch: 'main',
      sshOptions: []
    })
  })
})

describe('session store factory and git helpers', () => {
  it('creates a git store and rejects unsupported store types', () => {
    const store = createSessionStore({
      type: 'git',
      url: 'git@github.com:user/hal-sessions.git',
      branch: 'main',
      sshOptions: []
    })

    expect(store).toBeInstanceOf(GitSessionStore)
    expect(store.type).toBe('git')
    expect(store.location).toBe('git@github.com:user/hal-sessions.git')
    expect(() => createSessionStore({
      type: 's3',
      url: 's3://my-bucket',
      branch: 'main',
      sshOptions: []
    })).toThrow(/Unsupported session store type "s3"/)
  })

  it('normalizes git+ssh URLs and builds GIT_SSH_COMMAND', () => {
    expect(normalizeGitRepoUrl('git+ssh://git@github.com/org/repo.git'))
      .toBe('ssh://git@github.com/org/repo.git')
    expect(normalizeGitRepoUrl('git@github.com:org/repo.git'))
      .toBe('git@github.com:org/repo.git')
    expect(buildGitSshCommand({ sshOptions: [] })).toBeUndefined()
    expect(buildGitSshCommand({
      identityFile: '/home/me/.ssh/id ed25519',
      sshOptions: ['-o', 'BatchMode=yes']
    })).toBe('ssh -i \'/home/me/.ssh/id ed25519\' -o BatchMode=yes')
  })
})

describe('GitSessionStore', () => {
  const origSessionsDir = process.env.HAL_SESSIONS_DIR
  const origHalConfig = process.env.HAL_CONFIG
  const origHalConfigFile = process.env.HAL_CONFIG_FILE
  const origAgeBin = process.env.HAL_AGE_BIN
  let tmpDir: string
  let remoteRepo: string
  let localSessionsDir: string
  let cacheDir: string
  let halConfigDir: string
  let identityFile: string
  let publicKeyFile: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-git-store-'))
    remoteRepo = path.join(tmpDir, 'remote.git')
    localSessionsDir = path.join(tmpDir, 'sessions')
    cacheDir = path.join(tmpDir, 'cache')
    halConfigDir = path.join(tmpDir, 'hal-config')
    initBareRepo(remoteRepo)
    const keypair = generateTestSshKey(tmpDir)
    identityFile = keypair.privateKeyPath
    publicKeyFile = keypair.publicKeyPath
    process.env.HAL_AGE_BIN = createMockAgeBin(tmpDir)
    fs.mkdirSync(localSessionsDir, { recursive: true })
    fs.mkdirSync(halConfigDir, { recursive: true })
    process.env.HAL_SESSIONS_DIR = localSessionsDir
    process.env.HAL_CONFIG = halConfigDir
    delete process.env.HAL_CONFIG_FILE
  })

  afterEach(() => {
    vi.restoreAllMocks()
    if (origSessionsDir === undefined) delete process.env.HAL_SESSIONS_DIR
    else process.env.HAL_SESSIONS_DIR = origSessionsDir
    if (origHalConfig === undefined) delete process.env.HAL_CONFIG
    else process.env.HAL_CONFIG = origHalConfig
    if (origHalConfigFile === undefined) delete process.env.HAL_CONFIG_FILE
    else process.env.HAL_CONFIG_FILE = origHalConfigFile
    if (origAgeBin === undefined) delete process.env.HAL_AGE_BIN
    else process.env.HAL_AGE_BIN = origAgeBin
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  function makeStore(overrideUrl?: string, overrideCache?: string): GitSessionStore {
    return new GitSessionStore({
      type: 'git',
      url: overrideUrl ?? remoteRepo,
      branch: 'main',
      cachePath: overrideCache ?? cacheDir,
      identityFile,
      publicKey: publicKeyFile,
      sshOptions: []
    })
  }

  it('lists empty remote repo, pushes a session excluding ephemeral files, pulls on another machine, and deletes', async () => {
    const storeA = makeStore(remoteRepo, path.join(tmpDir, 'cache-a'))
    const storeB = makeStore(remoteRepo, path.join(tmpDir, 'cache-b'))

    expect(await storeA.list()).toEqual([])

    saveSession({
      id: 'work-session',
      cwd: '/tmp/project',
      activeTabIndex: 0,
      tabs: [
        {
          id: 'tab-1',
          cwd: '/tmp/project',
          name: 'editor',
          promptHistory: ['ls', 'npm test'],
          runningCommand: 'vim src/index.ts',
          screen: 'hello screen'
        },
        {
          id: 'tab-2',
          cwd: '/tmp/project/sub',
          promptHistory: ['git status'],
          screen: 'second tab'
        }
      ]
    })
    fs.writeFileSync(path.join(getSessionDir('work-session'), 'active.pid'), String(process.pid))
    fs.writeFileSync(path.join(getSessionTabDir('work-session', 'tab-1'), 'note.tmp.1234'), 'temp')

    const pushed = await storeA.push('work-session')
    expect(pushed.id).toBe('work-session')
    expect(pushed.tabs).toBe(2)
    expect(pushed.runningCommands).toEqual(['vim src/index.ts'])

    // Second push with no changes is a no-op
    const pushedAgain = await storeA.push('work-session')
    expect(pushedAgain.id).toBe('work-session')

    // Only standard age-encrypted tar.gz archive is stored in git (no plaintext session files)
    const repoSessionDir = path.join(tmpDir, 'cache-a', 'sessions', 'work-session')
    const encPath = path.join(repoSessionDir, 'session.tar.gz.age')
    expect(fs.existsSync(encPath)).toBe(true)
    expect(fs.existsSync(path.join(repoSessionDir, 'session.json'))).toBe(false)
    expect(fs.existsSync(path.join(repoSessionDir, 'tabs', 'tab-1', 'screen.ansi'))).toBe(false)
    expect(fs.readFileSync(encPath, 'utf-8')).toContain('age-encryption.org/v1')
    expect(fs.readFileSync(encPath, 'utf-8')).not.toContain('hello screen')

    // Another machine lists, inspects info, and pulls into a separate sessions directory
    const otherSessionsDir = path.join(tmpDir, 'sessions-machine-b')
    process.env.HAL_SESSIONS_DIR = otherSessionsDir
    const remoteList = await storeB.list()
    expect(remoteList).toHaveLength(1)
    expect(remoteList[0].id).toBe('work-session')
    expect(remoteList[0].tabs).toBe(2)

    const remoteInfo = await storeB.info('work-session')
    expect(remoteInfo?.id).toBe('work-session')
    expect(remoteInfo?.tabs).toHaveLength(2)
    expect(remoteInfo?.tabs[0].runningCommand).toBe('vim src/index.ts')
    expect(await storeB.info('missing-session')).toBeNull()

    const pulled = await storeB.pull('work-session')
    expect(pulled.id).toBe('work-session')
    expect(pulled.tabs).toHaveLength(2)
    const loaded = loadSession('work-session')
    expect(loaded?.screen).toBe('hello screen')
    expect(loaded?.tabs[1].screen).toBe('second tab')
    expect(fs.existsSync(path.join(getSessionDir('work-session'), 'active.pid'))).toBe(false)
    expect(fs.existsSync(path.join(getSessionTabDir('work-session', 'tab-1'), 'note.tmp.1234'))).toBe(false)

    // Pull without --force rejects existing local session
    await expect(storeB.pull('work-session')).rejects.toThrow(/already exists/)

    // Pull with --force overwrites existing local session
    const forcePulled = await storeB.pull('work-session', { force: true })
    expect(forcePulled.id).toBe('work-session')

    // Pull refuses active session
    markSessionActive('work-session', process.pid)
    await expect(storeB.pull('work-session', { force: true })).rejects.toThrow(/currently active/)

    // Delete removes from remote and returns false if already absent
    expect(await storeA.delete('work-session')).toBe(true)
    expect(await storeA.delete('work-session')).toBe(false)
    expect(await storeB.list()).toEqual([])
  })

  it('validates session ids and missing local/remote sessions', async () => {
    const store = makeStore()

    await expect(store.push('../bad')).rejects.toThrow(/Invalid session id/)
    await expect(store.push('does-not-exist')).rejects.toThrow(/not found/)
    await expect(store.pull('does-not-exist')).rejects.toThrow(/Remote session "does-not-exist" not found/)
  })

  it('renames local and remote sessions cleanly and enforces conflict/active guards', async () => {
    const storeA = makeStore(remoteRepo, path.join(tmpDir, 'cache-rename-a'))
    const storeB = makeStore(remoteRepo, path.join(tmpDir, 'cache-rename-b'))

    saveSession({
      id: 'existing-dest',
      cwd: '/tmp/dest',
      promptHistory: [],
      screen: 'dest'
    })
    saveSession({
      id: 'auto-1234',
      cwd: '/tmp/auto',
      promptHistory: ['pwd'],
      screen: 'auto screen'
    })

    // Local rename guards
    expect(() => renameLocalSession('missing', 'new-name')).toThrow(/not found/)
    expect(() => renameLocalSession('auto-1234', 'existing-dest')).toThrow(/already exists/)
    markSessionActive('auto-1234', process.pid)
    expect(() => renameLocalSession('auto-1234', 'blah')).toThrow(/currently active/)
    fs.unlinkSync(path.join(getSessionDir('auto-1234'), 'active.pid'))

    // Local rename updates id, screen, and last pointer
    const localRenamed = renameLocalSession('auto-1234', 'blah')
    expect(localRenamed.id).toBe('blah')
    expect(loadSession('auto-1234')).toBeNull()
    expect(loadSession('blah')?.screen).toBe('auto screen')
    expect(getLastSessionId()).toBe('blah')

    // Push under renamed id, then rename remotely
    await storeA.push('blah')
    const remoteRenamed = await storeA.rename('blah', 'blah-v2')
    expect(remoteRenamed.id).toBe('blah-v2')

    const remoteList = await storeB.list()
    expect(remoteList.map(s => s.id)).toEqual(['blah-v2'])

    const pulled = await storeB.pull('blah-v2', { force: true })
    expect(pulled.id).toBe('blah-v2')
    expect(loadSession('blah-v2')?.screen).toBe('auto screen')

    // Remote rename guards
    await expect(storeA.rename('missing', 'x')).rejects.toThrow(/not found/)
    await storeA.push('existing-dest')
    await expect(storeA.rename('blah-v2', 'existing-dest')).rejects.toThrow(/already exists/)
  })

  it('updates origin url if the configured remote changes', async () => {
    const otherRemote = path.join(tmpDir, 'other.git')
    initBareRepo(otherRemote)
    const store1 = makeStore(remoteRepo, cacheDir)
    await store1.list()

    const store2 = makeStore(otherRemote, cacheDir)
    expect(await store2.list()).toEqual([])
    const origin = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: cacheDir, encoding: 'utf-8' }).trim()
    expect(origin).toBe(otherRemote)
  })

  it('supports CLI commands: local list, push, remote, pull, delete, and errors', async () => {
    const configPath = path.join(halConfigDir, 'config.yaml')
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`EXIT:${code}`)
    }) as never)
    const program = new Command()

    fs.writeFileSync(configPath, YAML.stringify({
      sessions: {
        store: {
          type: 'git',
          url: remoteRepo,
          branch: 'main',
          path: cacheDir,
          identity_file: identityFile,
          public_key: publicKeyFile
        }
      }
    }))
    process.env.HAL_CONFIG_FILE = configPath
    registerSessionCommands(program)

    // Empty local and remote listings
    await program.parseAsync(['node', 'hal', 'sessions'])
    expect(logSpy).toHaveBeenCalledWith('No saved Hal sessions.')
    logSpy.mockClear()
    await program.parseAsync(['node', 'hal', 'sessions', 'remote'])
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('No remote Hal sessions found'))

    saveSession({
      id: 'cli-sess',
      cwd: '/tmp/cli',
      promptHistory: ['echo hi'],
      runningCommand: 'vim index.ts',
      screen: 'cli output'
    })

    // Populated local list (name, date, tab count only) & session alias + --json
    logSpy.mockClear()
    await program.parseAsync(['node', 'hal', 'sessions'])
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('cli-sess'))
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('(1 tab)'))
    expect(logSpy).not.toHaveBeenCalledWith(expect.stringContaining('/tmp/cli'))
    expect(logSpy).not.toHaveBeenCalledWith(expect.stringContaining('vim index.ts'))

    logSpy.mockClear()
    await program.parseAsync(['node', 'hal', 'session', '--json'])
    const localJson = logSpy.mock.calls.find(call => String(call[0]).startsWith('['))
    expect(JSON.parse(String(localJson![0]))[0].id).toBe('cli-sess')

    logSpy.mockClear()
    await program.parseAsync(['node', 'hal', 'sessions', 'push', 'cli-sess'])
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Pushed session'))

    // Human-readable remote list (name, date, tab count only)
    logSpy.mockClear()
    await program.parseAsync(['node', 'hal', 'sessions', 'remote'])
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('cli-sess'))
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('(1 tab)'))
    expect(logSpy).not.toHaveBeenCalledWith(expect.stringContaining('/tmp/cli'))
    expect(logSpy).not.toHaveBeenCalledWith(expect.stringContaining('vim index.ts'))

    // JSON remote list
    logSpy.mockClear()
    await program.parseAsync(['node', 'hal', 'sessions', 'remote', '--json'])
    const jsonCall = logSpy.mock.calls.find(call => String(call[0]).startsWith('['))
    expect(jsonCall).toBeDefined()
    expect(JSON.parse(String(jsonCall![0]))[0].id).toBe('cli-sess')

    fs.rmSync(getSessionDir('cli-sess'), { recursive: true, force: true })
    logSpy.mockClear()
    await program.parseAsync(['node', 'hal', 'sessions', 'pull', 'cli-sess'])
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Pulled session'))
    expect(loadSession('cli-sess')?.screen).toBe('cli output')

    // Human-readable and JSON session info (local and remote)
    logSpy.mockClear()
    await program.parseAsync(['node', 'hal', 'sessions', 'info', 'cli-sess'])
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('/tmp/cli'))
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('vim index.ts'))

    logSpy.mockClear()
    await program.parseAsync(['node', 'hal', 'sessions', 'info', 'cli-sess', '--json'])
    const infoJson = logSpy.mock.calls.find(call => String(call[0]).startsWith('{'))
    expect(JSON.parse(String(infoJson![0])).id).toBe('cli-sess')

    logSpy.mockClear()
    await program.parseAsync(['node', 'hal', 'sessions', 'info', 'cli-sess', '--remote'])
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('/tmp/cli'))

    await expect(program.parseAsync(['node', 'hal', 'sessions', 'info', 'missing-sess']))
      .rejects.toThrow('EXIT:1')
    await expect(program.parseAsync(['node', 'hal', 'sessions', 'info', 'missing-sess', '--remote']))
      .rejects.toThrow('EXIT:1')

    // Error paths on push and pull
    await expect(program.parseAsync(['node', 'hal', 'sessions', 'push']))
      .rejects.toThrow('EXIT:1')
    await expect(program.parseAsync(['node', 'hal', 'sessions', 'push', 'missing-sess']))
      .rejects.toThrow('EXIT:1')
    await expect(program.parseAsync(['node', 'hal', 'sessions', 'pull', 'missing-sess']))
      .rejects.toThrow('EXIT:1')

    // Push current HAL_SESSION_ID without args
    const origHalSessionId = process.env.HAL_SESSION_ID
    process.env.HAL_SESSION_ID = 'cli-sess'
    logSpy.mockClear()
    try {
      await program.parseAsync(['node', 'hal', 'sessions', 'push'])
    } finally {
      if (origHalSessionId === undefined) delete process.env.HAL_SESSION_ID
      else process.env.HAL_SESSION_ID = origHalSessionId
    }
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('cli-sess'))

    // Rename local and remote via CLI (local first so Commander --remote flag isn't sticky on reused Command)
    logSpy.mockClear()
    await program.parseAsync(['node', 'hal', 'sessions', 'rename', 'cli-sess', 'cli-local-2'])
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Renamed local session'))
    expect(loadSession('cli-local-2')?.screen).toBe('cli output')
    await program.parseAsync(['node', 'hal', 'sessions', 'rename', 'cli-local-2', 'cli-sess'])

    logSpy.mockClear()
    await program.parseAsync(['node', 'hal', 'sessions', 'rename', 'cli-sess', 'cli-remote-2', '--remote'])
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Renamed remote session'))
    await program.parseAsync(['node', 'hal', 'sessions', 'rename', 'cli-remote-2', 'cli-sess', '--remote'])

    await expect(program.parseAsync(['node', 'hal', 'sessions', 'rename', 'missing', 'nope']))
      .rejects.toThrow('EXIT:1')

    logSpy.mockClear()
    await program.parseAsync(['node', 'hal', 'sessions', 'delete', 'cli-sess'])
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Deleted remote session'))

    await expect(program.parseAsync(['node', 'hal', 'sessions', 'delete', 'cli-sess']))
      .rejects.toThrow('EXIT:1')
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('not found'))
    expect(exitSpy).toHaveBeenCalledWith(1)

    // Purge remote sessions via CLI (no matches, dry-run, and --all)
    await program.parseAsync(['node', 'hal', 'sessions', 'push', 'cli-sess'])
    logSpy.mockClear()
    await program.parseAsync(['node', 'hal', 'sessions', 'purge', '--remote', '--days', '7'])
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('No remote sessions matched purge criteria'))

    logSpy.mockClear()
    await program.parseAsync(['node', 'hal', 'sessions', 'purge', '--remote', '--all', '--dry-run'])
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Would purge'))

    // Purge with --days 0 rejects invalid days
    await expect(program.parseAsync(['node', 'hal', 'sessions', 'purge', '--days', '0']))
      .rejects.toThrow('EXIT:1')

    // sessions info error paths & JSON output
    await expect(program.parseAsync(['node', 'hal', 'sessions', 'info']))
      .rejects.toThrow('EXIT:1')
    await expect(program.parseAsync(['node', 'hal', 'sessions', 'info', 'missing-local']))
      .rejects.toThrow('EXIT:1')
    await expect(program.parseAsync(['node', 'hal', 'sessions', 'info', 'missing-remote', '--remote']))
      .rejects.toThrow('EXIT:1')
    logSpy.mockClear()
    await program.parseAsync(['node', 'hal', 'sessions', 'info', 'cli-sess', '--json'])
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('"id":"cli-sess"'))
    logSpy.mockClear()
    await program.parseAsync(['node', 'hal', 'sessions', 'info', 'cli-sess', '--remote'])
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('cli-sess'))
    await expect(program.parseAsync(['node', 'hal', 'sessions', 'store', 'set', '   ']))
      .rejects.toThrow('EXIT:1')
    await expect(program.parseAsync(['node', 'hal', 'sessions', 'store', 'set', 'git@example.com:a/b.git', '--type', 's3']))
      .rejects.toThrow('EXIT:1')

    // Delete local session via --local
    logSpy.mockClear()
    await program.parseAsync(['node', 'hal', 'sessions', 'delete', 'cli-sess', '--local'])
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Deleted local session'))
    expect(loadSession('cli-sess')).toBeNull()
    await expect(program.parseAsync(['node', 'hal', 'sessions', 'delete', 'cli-sess', '--local']))
      .rejects.toThrow('EXIT:1')
  })

  it('reports clear error when no remote store is configured in CLI', async () => {
    const configPath = path.join(halConfigDir, 'config.yaml')
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`EXIT:${code}`)
    }) as never)
    const program = new Command()

    fs.writeFileSync(configPath, YAML.stringify({}))
    process.env.HAL_CONFIG_FILE = configPath
    registerSessionCommands(program)

    await expect(program.parseAsync(['node', 'hal', 'sessions', 'remote']))
      .rejects.toThrow('EXIT:1')
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('No remote session store configured'))
  })

  it('supports CLI commands to configure, show, and unset the session store', async () => {
    const configPath = path.join(halConfigDir, 'config.yaml')
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`EXIT:${code}`)
    }) as never)
    const program = new Command()

    fs.writeFileSync(configPath, YAML.stringify({}))
    process.env.HAL_CONFIG_FILE = configPath
    registerSessionCommands(program)

    await program.parseAsync(['node', 'hal', 'sessions', 'store'])
    expect(logSpy).toHaveBeenCalledWith('No remote session store configured.')

    logSpy.mockClear()
    await program.parseAsync([
      'node',
      'hal',
      'sessions',
      'store',
      'set',
      remoteRepo,
      '--branch',
      'sessions',
      '--path',
      cacheDir,
      '--identity-file',
      identityFile,
      '--public-key',
      publicKeyFile,
      '--ssh-option',
      '-o',
      '--ssh-option',
      'BatchMode=yes'
    ])
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Configured git session store'))

    logSpy.mockClear()
    await program.parseAsync(['node', 'hal', 'sessions', 'store', 'show'])
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining(remoteRepo))
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('sessions'))
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining(cacheDir))
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining(identityFile))
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining(publicKeyFile))
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('BatchMode=yes'))

    await expect(program.parseAsync([
      'node',
      'hal',
      'sessions',
      'store',
      'set',
      remoteRepo,
      '--type',
      's3'
    ])).rejects.toThrow('EXIT:1')
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('Unsupported session store type'))

    logSpy.mockClear()
    await program.parseAsync(['node', 'hal', 'sessions', 'store', 'unset'])
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Removed remote session store configuration'))

    logSpy.mockClear()
    await program.parseAsync(['node', 'hal', 'sessions', 'store'])
    expect(logSpy).toHaveBeenCalledWith('No remote session store configured.')
  })
})
