import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import { spawnSync } from 'child_process'
import { Command } from 'commander'
import { PassThrough } from 'stream'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {
  getSigningSecurityConfig,
  loadConfig,
  setConfigValue
} from '../src/config'
import {
  describeSecurityPolicyChanges,
  extractCanonicalSecurityPolicy,
  initSecuritySigning,
  isKeyPassphraseProtected,
  promptAndSignSecurityState,
  registerSecuritySigningCommands,
  resolveSigningPublicKey,
  signSecurityState,
  verifySecurityState
} from '../src/signing'
import {
  ConsoleInteractionHandler,
  NoopInteractionHandler
} from '../src/interaction'
import { getPermissionTools } from '../src/tools/permissions'
import { getConfigTools } from '../src/tools/config'
import { getSecurityTools } from '../src/tools/security'
import type { ToolContext } from '../src/tools'
import { runWatchSweep } from '../src/watch'
import { ignoreWatchFingerprint } from '../src/watch/state'
import { Spinner } from '../src/shell/spinner'

describe('Security Policy Signing', () => {
  let fixtureDir: string
  let fixtureUnencKey: string
  let tmpDir: string
  let configPath: string
  let prevHalConfig: string | undefined

  beforeAll(() => {
    fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-signing-fixture-'))
    fixtureUnencKey = path.join(fixtureDir, 'id_ed25519_unenc')
    spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-f', fixtureUnencKey, '-N', ''], { encoding: 'utf8' })
  })

  afterAll(() => {
    fs.rmSync(fixtureDir, { recursive: true, force: true })
  })

  beforeEach(() => {
    prevHalConfig = process.env.HAL_CONFIG
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-signing-test-'))
    process.env.HAL_CONFIG = tmpDir
    configPath = path.join(tmpDir, 'config.yaml')
    fs.writeFileSync(configPath, 'security:\n  enabled: true\npermissions:\n  auto_run: []\n', 'utf8')
  })

  afterEach(() => {
    if (prevHalConfig !== undefined) process.env.HAL_CONFIG = prevHalConfig
    else delete process.env.HAL_CONFIG
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('parses signing config defaults, snake_case, and camelCase', () => {
    expect(getSigningSecurityConfig({})).toEqual({
      enabled: false,
      mode: 'enforce',
      requirePassphrase: true
    })

    expect(getSigningSecurityConfig({
      security: {
        signing: {
          enabled: true,
          mode: 'warn',
          key_path: '~/.hal/security/signing_key',
          public_key: 'ssh-ed25519 AAAA',
          require_passphrase: false
        }
      }
    })).toEqual({
      enabled: true,
      mode: 'warn',
      keyPath: '~/.hal/security/signing_key',
      publicKey: 'ssh-ed25519 AAAA',
      requirePassphrase: false
    })
  })

  it('initializes a passphrase-protected signing key, signs state, and detects tampering', () => {
    const keyPath = path.join(tmpDir, 'security', 'signing_key')
    const initRes = initSecuritySigning({
      halDir: tmpDir,
      configPath,
      keyPath,
      passphrase: 'correct-horse-battery-staple'
    })

    expect(initRes.keyPath).toBe(keyPath)
    expect(initRes.publicKey).toContain('ssh-ed25519 ')
    expect(initRes.signed).toEqual(['policy'])
    expect(isKeyPassphraseProtected(keyPath)).toBe(true)

    const verifyClean = verifySecurityState({ halDir: tmpDir, configPath })
    expect(verifyClean.enabled).toBe(true)
    expect(verifyClean.allValid).toBe(true)
    expect(verifyClean.tampered).toBe(false)

    // Tamper with auto_run permissions directly without re-signing
    setConfigValue('permissions.auto_run', ['curl'], configPath)
    const verifyTampered = verifySecurityState({ halDir: tmpDir, configPath })
    expect(verifyTampered.allValid).toBe(false)
    expect(verifyTampered.tampered).toBe(true)
    expect(verifyTampered.summary).toContain('policy')
    const diffs = describeSecurityPolicyChanges({ halDir: tmpDir, configPath })
    expect(diffs.some(d => d.includes('policy.permissions.auto_run'))).toBe(true)
    expect(describeSecurityPolicyChanges({ halDir: tmpDir, config: {} })).toEqual([])

    // Corrupt policy snapshot JSON fallback + non-policy tampered artifact
    fs.writeFileSync(path.join(tmpDir, 'security', 'signatures', 'policy.json'), '{not-json', 'utf8')
    const corruptDiffs = describeSecurityPolicyChanges({ halDir: tmpDir, configPath })
    expect(corruptDiffs.some(d => d.startsWith('policy:'))).toBe(true)

    // Re-sign with wrong passphrase fails
    expect(() => signSecurityState({
      halDir: tmpDir,
      configPath,
      passphrase: 'wrong-passphrase'
    })).toThrow(/Failed to sign/)

    // Re-sign with correct passphrase restores valid state
    signSecurityState({
      halDir: tmpDir,
      configPath,
      passphrase: 'correct-horse-battery-staple'
    })
    expect(verifySecurityState({ halDir: tmpDir, configPath }).allValid).toBe(true)
  })

  it('rejects empty passphrase or unencrypted existing signing key', () => {
    expect(() => initSecuritySigning({
      halDir: tmpDir,
      configPath,
      passphrase: ''
    })).toThrow(/non-empty passphrase/)

    const unencryptedKey = path.join(tmpDir, 'unencrypted_key')
    spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-f', unencryptedKey, '-N', ''], { encoding: 'utf8' })
    expect(isKeyPassphraseProtected(unencryptedKey)).toBe(false)
    expect(() => initSecuritySigning({
      halDir: tmpDir,
      configPath,
      keyPath: unencryptedKey,
      passphrase: 'some-passphrase'
    })).toThrow(/has no passphrase/)
  })

  it('enforces signed watch ignores and alerts on tampered ignored.json during runWatchSweep', async () => {
    const keyPath = path.join(tmpDir, 'security', 'signing_key')
    initSecuritySigning({
      halDir: tmpDir,
      configPath,
      keyPath,
      passphrase: 'watch-passphrase'
    })

    const runner = (cmd: string) => {
      if (cmd === 'ss') {
        return { status: 0, stdout: 'tcp LISTEN 0 128 0.0.0.0:4444 0.0.0.0:* users:(("nc",pid=2,fd=3))\n', stderr: '' }
      }
      return { status: 1, stdout: '', stderr: '' }
    }

    // Initialize baseline with no ports
    await runWatchSweep({
      halDir: tmpDir,
      configPath,
      homeDir: tmpDir,
      platform: 'linux',
      runner: () => ({ status: 1, stdout: '', stderr: '' }),
      notify: false
    })

    // Legitimately sign baseline
    signSecurityState({ halDir: tmpDir, configPath, passphrase: 'watch-passphrase' })

    // Maliciously add ignore fingerprint without signing
    ignoreWatchFingerprint('ports:tcp:0.0.0.0:4444:nc', 'tamper', tmpDir)

    const sweep = await runWatchSweep({
      halDir: tmpDir,
      configPath,
      homeDir: tmpDir,
      platform: 'linux',
      runner,
      notify: false
    })

    expect(sweep.events.some(e => e.fingerprint === 'watch:signing-tamper' && e.severity === 'critical')).toBe(true)
    expect(sweep.events.some(e => e.fingerprint === 'ports:tcp:0.0.0.0:4444:nc')).toBe(true)
  })

  it('prompts via askSecret for promptAndSignSecurityState and renders centered masked modal', async () => {
    const keyPath = path.join(tmpDir, 'security', 'signing_key')
    initSecuritySigning({
      halDir: tmpDir,
      configPath,
      keyPath,
      passphrase: 'modal-passphrase'
    })

    const cancelled = await promptAndSignSecurityState({
      ask: async () => null,
      askSecret: async () => null,
      confirm: async () => false,
      write: () => {},
      writeLine: () => {}
    }, { halDir: tmpDir, configPath })
    expect(cancelled.signed).toBe(false)

    setConfigValue('permissions.auto_run', ['pwd'], configPath)
    const unlocked = await promptAndSignSecurityState({
      ask: async () => null,
      askSecret: async () => 'modal-passphrase',
      confirm: async () => true,
      write: () => {},
      writeLine: () => {}
    }, { halDir: tmpDir, configPath })
    expect(unlocked.signed).toBe(true)
    expect(verifySecurityState({ halDir: tmpDir, configPath }).allValid).toBe(true)

    // Verify centered modal renders asterisks and never leaks plaintext
    const writes: string[] = []
    const spinner = new Spinner('bottom', {
      cols: 80,
      rows: 24,
      isTTY: true,
      write: (s: string) => { writes.push(s) },
      onData: () => () => {},
      onResize: () => () => {}
    } as never)
    spinner.renderCenteredPassphraseModal('Unlock Signing Key', 5)
    const output = writes.join('')
    expect(output).toContain('Unlock Signing Key')
    expect(output).toContain('[*****')
    spinner.clearCenteredPassphraseModal()
    expect(extractCanonicalSecurityPolicy(loadConfig(configPath))).toContain('"pwd"')
  })

  it('covers missing public key, missing signature/snapshot, CLI verify, and askSecret handlers', async () => {
    setConfigValue('security.signing.enabled', true, configPath)
    const noPubRes = verifySecurityState({ halDir: tmpDir, configPath })
    expect(noPubRes.tampered).toBe(true)
    expect(noPubRes.summary).toContain('no public key')

    // Missing policy snapshot with explicit public key
    setConfigValue('security.signing.public_key', 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMockKey', configPath)
    const noSnapRes = verifySecurityState({ halDir: tmpDir, configPath })
    expect(noSnapRes.tampered).toBe(true)
    expect(noSnapRes.targets[0].reason).toContain('missing')

    // Resolve public key from .pub file when publicKey not in config
    const keyPath = path.join(tmpDir, 'security', 'signing_key')
    initSecuritySigning({
      halDir: tmpDir,
      configPath,
      keyPath,
      passphrase: 'cli-test-passphrase'
    })
    expect(resolveSigningPublicKey({ keyPath }, tmpDir)).toContain('ssh-ed25519 ')
    expect(resolveSigningPublicKey({ keyPath: path.join(tmpDir, 'missing_key') }, tmpDir)).toBeNull()

    // Missing .sig file
    fs.unlinkSync(path.join(tmpDir, 'security', 'signatures', 'policy.sig'))
    const missingSigRes = verifySecurityState({ halDir: tmpDir, configPath })
    expect(missingSigRes.tampered).toBe(true)
    expect(missingSigRes.targets[0].reason).toContain('missing signature')

    // CLI registration: init, sign, and --verify (text + json)
    const program = new Command()
    registerSecuritySigningCommands(program)
    const secCmd = program.commands.find(c => c.name() === 'security')!
    const signCmd = secCmd.commands.find(c => c.name() === 'sign')!
    expect(signCmd.commands.some(c => c.name() === 'init')).toBe(true)

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as never)
    const askSecretSpy = vi.spyOn(ConsoleInteractionHandler.prototype, 'askSecret')
      .mockResolvedValueOnce('cli-init-pass')
      .mockResolvedValueOnce('cli-init-pass')
      .mockResolvedValueOnce('cli-init-pass')
      .mockResolvedValueOnce('cli-init-pass')
    const origEnv = process.env.HAL_CONFIG
    const cliHalDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-sign-cli-'))
    fs.writeFileSync(path.join(cliHalDir, 'config.yaml'), 'security:\n  enabled: true\n', 'utf8')
    process.env.HAL_CONFIG = cliHalDir
    try {
      // Missing signing key fails gracefully before prompting
      await signCmd.parseAsync(['node', 'sign'], { from: 'node' })
      expect(exitSpy).toHaveBeenCalledWith(1)

      await signCmd.parseAsync(['node', 'sign', 'init'], { from: 'node' })
      await signCmd.parseAsync(['node', 'sign'], { from: 'node' })
      await signCmd.parseAsync(['node', 'sign', '--json'], { from: 'node' })
      await signCmd.parseAsync(['node', 'sign', '--verify'], { from: 'node' })
      await signCmd.parseAsync(['node', 'sign', '--verify', '--json'], { from: 'node' })
      // Cover mismatch/cancel/tampered/wrong-passphrase CLI paths
      askSecretSpy.mockResolvedValueOnce(null)
      await signCmd.parseAsync(['node', 'sign', 'init'], { from: 'node' })
      askSecretSpy.mockResolvedValueOnce('p1').mockResolvedValueOnce('p2')
      await signCmd.parseAsync(['node', 'sign', 'init'], { from: 'node' })
      askSecretSpy.mockResolvedValueOnce('p1')
      await signCmd.parseAsync(['node', 'sign', 'init', '--key', path.join(cliHalDir, 'missing_key')], { from: 'node' })
      askSecretSpy.mockResolvedValueOnce(null)
      await signCmd.parseAsync(['node', 'sign'], { from: 'node' })
      askSecretSpy.mockResolvedValueOnce('wrong-pass')
      await signCmd.parseAsync(['node', 'sign'], { from: 'node' })
      askSecretSpy.mockResolvedValueOnce('wrong-pass')
      await signCmd.parseAsync(['node', 'sign', '--json'], { from: 'node' })
      // Existing valid passphrase-protected key via --key
      const existingKey = path.join(cliHalDir, 'security', 'signing_key')
      askSecretSpy.mockResolvedValueOnce('cli-init-pass')
      await signCmd.parseAsync(['node', 'sign', 'init', '--key', existingKey], { from: 'node' })
      setConfigValue('permissions.auto_run', ['curl'], path.join(cliHalDir, 'config.yaml'))
      await signCmd.parseAsync(['node', 'sign', '--verify'], { from: 'node' })
      expect(logSpy).toHaveBeenCalled()
    } finally {
      if (origEnv !== undefined) process.env.HAL_CONFIG = origEnv
      else delete process.env.HAL_CONFIG
      fs.rmSync(cliHalDir, { recursive: true, force: true })
      askSecretSpy.mockRestore()
      logSpy.mockRestore()
      exitSpy.mockRestore()
    }

    // ConsoleInteractionHandler.askSecret (TTY raw mode + cancel + backspace) and NoopInteractionHandler
    const noop = new NoopInteractionHandler()
    expect(await noop.askSecret()).toBeNull()

    const input = new PassThrough() as PassThrough & { isTTY?: boolean; isRaw?: boolean; setRawMode?: (m: boolean) => void }
    const output = new PassThrough()
    const outChunks: string[] = []
    output.on('data', d => outChunks.push(d.toString()))
    input.isTTY = true
    input.isRaw = false
    input.setRawMode = () => {}
    const consoleHandler = new ConsoleInteractionHandler({ input, output })

    const secretPromise = consoleHandler.askSecret('Pass: ')
    input.emit('data', Buffer.from('ab\x7fc\r'))
    expect(await secretPromise).toBe('ac')
    expect(outChunks.join('')).toContain('**')
    expect(outChunks.join('')).not.toContain('ac')

    const cancelPromise = consoleHandler.askSecret('Pass: ')
    input.emit('data', Buffer.from('\u001b'))
    expect(await cancelPromise).toBeNull()
    consoleHandler.close()

    // Non-TTY askSecret fallback + missing askSecret handler
    const nonTtyIn = new PassThrough()
    const nonTtyOut = new PassThrough()
    const nonTtyHandler = new ConsoleInteractionHandler({ input: nonTtyIn, output: nonTtyOut })
    const nonTtyPromise = nonTtyHandler.askSecret('Pass: ')
    nonTtyIn.end('plain-pass\n')
    expect(await nonTtyPromise).toBe('plain-pass')
    nonTtyHandler.close()

    const noSecretPrompt = await promptAndSignSecurityState(undefined, { halDir: tmpDir, configPath })
    expect(noSecretPrompt.signed).toBe(false)
    expect(noSecretPrompt.reason).toContain('unavailable')

    // sk- hardware key detection & cve-state signing coverage
    const skKeyPath = path.join(tmpDir, 'id_ed25519_sk')
    fs.writeFileSync(skKeyPath, 'dummy-key', 'utf8')
    fs.writeFileSync(`${skKeyPath}.pub`, 'sk-ssh-ed25519@openssh.com AAAA test', 'utf8')
    expect(isKeyPassphraseProtected(skKeyPath)).toBe(true)

    fs.writeFileSync(path.join(tmpDir, 'security', 'cve-state.json'), '{"version":1,"ignored":[],"targets":{}}\n', 'utf8')
    expect(() => isKeyPassphraseProtected(path.join(tmpDir, 'does-not-exist'))).toThrow(/not found/)

    const warnDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-sign-warn-'))
    try {
      const warnCfg = path.join(warnDir, 'config.yaml')
      fs.writeFileSync(warnCfg, 'security:\n  enabled: true\n', 'utf8')
      const warnInit = initSecuritySigning({
        halDir: warnDir,
        configPath: warnCfg,
        passphrase: 'warn-passphrase',
        mode: 'warn'
      })
      expect(warnInit.signed).toEqual(['policy'])
      expect(getSigningSecurityConfig(loadConfig(warnCfg)).mode).toBe('warn')
    } finally {
      fs.rmSync(warnDir, { recursive: true, force: true })
    }

    const signedAll = signSecurityState({ halDir: tmpDir, configPath, passphrase: 'cli-test-passphrase' })
    expect(signedAll.signed).toContain('cve-ignored')
    expect(verifySecurityState({ halDir: tmpDir, configPath }).allValid).toBe(true)

    // Cover ConsoleInteractionHandler & NoopInteractionHandler helper methods
    expect(await noop.ask()).toBeNull()
    expect(await noop.confirm()).toBe(false)
    noop.write()
    noop.writeLine()
    noop.startProgress?.()
    noop.stopProgress?.()
    noop.close()

    const confirmIn = new PassThrough()
    const confirmOut = new PassThrough()
    const confirmHandler = new ConsoleInteractionHandler({ input: confirmIn, output: confirmOut })
    confirmHandler.write('hi')
    confirmHandler.writeLine(' there')
    confirmHandler.startProgress?.()
    confirmHandler.stopProgress?.()
    const c1 = confirmHandler.confirm('Proceed?', true)
    confirmIn.write('\n')
    expect(await c1).toBe(true)
    const c2 = confirmHandler.confirm('Proceed?', false)
    confirmIn.write('yes\n')
    expect(await c2).toBe(true)
    confirmHandler.close()

    // Cover promptAndSignSecurityState integration in permission, config, and security tools
    // Use unencrypted fixture key for tool-wiring checks to avoid repeated bcrypt-pbkdf keygen/signing overhead
    setConfigValue('security.signing.require_passphrase', false, configPath)
    setConfigValue('security.signing.key_path', fixtureUnencKey, configPath)
    setConfigValue('security.signing.public_key', fs.readFileSync(`${fixtureUnencKey}.pub`, 'utf8').trim(), configPath)
    signSecurityState({ halDir: tmpDir, configPath })

    const toolInteraction = {
      ask: async () => 'y',
      askSecret: async () => 'cli-test-passphrase',
      confirm: async () => true,
      write: () => {},
      writeLine: () => {}
    }
    const permTools = Object.fromEntries(
      getPermissionTools({ configPath, interaction: toolInteraction }).map(t => [t.name, t])
    )
    expect(await permTools.add_allowed_command.invoke({ command: 'ls' })).toContain('Added "ls"')
    expect(await permTools.remove_allowed_command.invoke({ command: 'ls' })).toContain('Removed "ls"')
    expect(await permTools.add_blocked_command.invoke({ command: 'nc' })).toContain('Added "nc"')
    expect(await permTools.remove_blocked_command.invoke({ command: 'nc' })).toContain('Removed "nc"')

    const cfgTools = Object.fromEntries(
      getConfigTools({ configPath, interaction: toolInteraction } as unknown as ToolContext).map(t => [t.name, t])
    )
    const cfgRes = JSON.parse(await cfgTools.set_config.invoke({ key: 'security.alert_on_harmful', value: 'true' }))
    expect(cfgRes.success).toBe(true)

    const prevHalCfg = process.env.HAL_CONFIG
    process.env.HAL_CONFIG = tmpDir
    try {
      const secTools = Object.fromEntries(
        getSecurityTools({ configPath, interaction: toolInteraction }).map(t => [t.name, t])
      )
      const watchIgnoreRes = JSON.parse(await secTools.security_watch_ignore.invoke({ fingerprint: 'ports:tcp:127.0.0.1:9999:node' }))
      expect(watchIgnoreRes.added).toBe(true)
    } finally {
      if (prevHalCfg !== undefined) process.env.HAL_CONFIG = prevHalCfg
      else delete process.env.HAL_CONFIG
    }
  })
})
