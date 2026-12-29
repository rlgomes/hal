import { spawnSync } from 'child_process'
import { Command } from 'commander'
import chalk from 'chalk'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {
  Config,
  getHalDir,
  getSigningSecurityConfig,
  loadConfig,
  setConfigValue,
  SigningMode
} from './config'
import {
  ConsoleInteractionHandler,
  InteractionHandler
} from './interaction'

const SIGNING_NAMESPACE = 'hal-policy'
const SIGNING_IDENTITY = 'hal-owner'

export interface SigningTargetResult {
  id: 'policy' | 'watch-baseline' | 'watch-ignored' | 'cve-ignored'
  filePath: string
  sigPath: string
  present: boolean
  valid: boolean
  reason?: string
}

export interface SecuritySigningVerificationResult {
  enabled: boolean
  mode: SigningMode
  allValid: boolean
  tampered: boolean
  targets: SigningTargetResult[]
  summary: string
}

function expandHome(filePath: string): string {
  if (filePath.startsWith('~/') || filePath === '~') {
    return path.join(os.homedir(), filePath.slice(2))
  }
  return filePath
}

export function getDefaultSigningKeyPath(halDir?: string): string {
  return path.join(halDir || getHalDir(), 'security', 'signing_key')
}

export function getSignaturesDir(halDir?: string): string {
  return path.join(halDir || getHalDir(), 'security', 'signatures')
}

export function getSignedPolicyPath(halDir?: string): string {
  return path.join(getSignaturesDir(halDir), 'policy.json')
}

function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortJsonValue)
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(record).sort()) {
      const v = record[key]
      if (v !== undefined) {
        sorted[key] = sortJsonValue(v)
      }
    }
    return sorted
  }
  return value
}

export function extractCanonicalSecurityPolicy(config: Config): string {
  const sessions = config.sessions as Record<string, unknown> | undefined
  const policyObj = sortJsonValue({
    security: config.security ?? {},
    permissions: config.permissions ?? {},
    sessionsStore: sessions?.store ?? null,
    sessionsStoreConfig: sessions?.storeConfig ?? sessions?.store_config ?? null
  })
  return `${JSON.stringify(policyObj, null, 2)}\n`
}

function withAskpassEnv<T>(
  passphrase: string,
  fn: (env: NodeJS.ProcessEnv) => T
): T {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-askpass-'))
  const scriptPath = path.join(tmpDir, 'askpass.sh')
  fs.writeFileSync(
    scriptPath,
    '#!/bin/sh\nprintf "%s\\n" "$HAL_SIGN_PASSPHRASE"\n',
    { mode: 0o700 }
  )
  try {
    return fn({
      ...process.env,
      SSH_ASKPASS: scriptPath,
      SSH_ASKPASS_REQUIRE: 'force',
      DISPLAY: process.env.DISPLAY || 'hal-askpass:0',
      HAL_SIGN_PASSPHRASE: passphrase
    })
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

export function isKeyPassphraseProtected(keyPath: string): boolean {
  const resolved = expandHome(keyPath)
  if (!fs.existsSync(resolved)) {
    throw new Error(`Signing key not found: ${resolved}`)
  }
  const pubPath = `${resolved}.pub`
  if (fs.existsSync(pubPath)) {
    const pubContent = fs.readFileSync(pubPath, 'utf8')
    if (pubContent.startsWith('sk-')) {
      return true
    }
  }
  const res = spawnSync('ssh-keygen', ['-y', '-P', '', '-f', resolved], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  })
  return res.status !== 0
}

export function extractCanonicalWatchBaseline(baselinePath: string): string | null {
  if (!fs.existsSync(baselinePath)) return null
  try {
    const parsed = JSON.parse(fs.readFileSync(baselinePath, 'utf8')) as {
      ports?: unknown
      persistence?: unknown
    }
    return `${JSON.stringify(sortJsonValue({
      ports: Array.isArray(parsed.ports) ? parsed.ports : [],
      persistence: Array.isArray(parsed.persistence) ? parsed.persistence : []
    }), null, 2)}\n`
  } catch {
    return null
  }
}

export function extractCanonicalCveIgnored(cveStatePath: string): string | null {
  if (!fs.existsSync(cveStatePath)) return null
  try {
    const parsed = JSON.parse(fs.readFileSync(cveStatePath, 'utf8')) as { ignored?: unknown }
    return `${JSON.stringify(sortJsonValue({
      ignored: Array.isArray(parsed.ignored) ? parsed.ignored : []
    }), null, 2)}\n`
  } catch {
    return null
  }
}

function getTargetDefinitions(halDir: string): Array<{
  id: SigningTargetResult['id']
  filePath: string
  sigPath: string
  alwaysSign?: boolean
}> {
  const sigDir = getSignaturesDir(halDir)
  return [
    {
      id: 'policy',
      filePath: getSignedPolicyPath(halDir),
      sigPath: path.join(sigDir, 'policy.sig'),
      alwaysSign: true
    },
    {
      id: 'watch-baseline',
      filePath: path.join(sigDir, 'watch-baseline.json'),
      sigPath: path.join(sigDir, 'watch-baseline.sig')
    },
    {
      id: 'watch-ignored',
      filePath: path.join(halDir, 'security', 'watch', 'ignored.json'),
      sigPath: path.join(sigDir, 'watch-ignored.sig')
    },
    {
      id: 'cve-ignored',
      filePath: path.join(sigDir, 'cve-ignored.json'),
      sigPath: path.join(sigDir, 'cve-ignored.sig')
    }
  ]
}

function signSingleFile(
  keyPath: string,
  filePath: string,
  sigPath: string,
  passphrase: string
): void {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-sign-'))
  const stageFile = path.join(tmpDir, path.basename(filePath))
  const stageSig = `${stageFile}.sig`
  try {
    fs.copyFileSync(filePath, stageFile)
    const res = withAskpassEnv(passphrase, (env) =>
      spawnSync('ssh-keygen', ['-Y', 'sign', '-f', keyPath, '-n', SIGNING_NAMESPACE, stageFile], {
        encoding: 'utf8',
        env,
        stdio: ['ignore', 'pipe', 'pipe']
      })
    )
    if (res.status !== 0 || !fs.existsSync(stageSig)) {
      const detail = (res.stderr || res.stdout || '').trim() || `exit code ${res.status}`
      throw new Error(`Failed to sign ${path.basename(filePath)}: ${detail}`)
    }
    fs.mkdirSync(path.dirname(sigPath), { recursive: true })
    fs.copyFileSync(stageSig, sigPath)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

function verifySingleFile(
  publicKey: string,
  filePath: string,
  sigPath: string
): { valid: boolean; reason?: string } {
  if (!fs.existsSync(sigPath)) {
    return { valid: false, reason: 'missing signature file' }
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-verify-'))
  const allowedSignersPath = path.join(tmpDir, 'allowed_signers')
  try {
    fs.writeFileSync(allowedSignersPath, `${SIGNING_IDENTITY} ${publicKey.trim()}\n`, { mode: 0o600 })
    const fileContent = fs.readFileSync(filePath)
    const res = spawnSync(
      'ssh-keygen',
      ['-Y', 'verify', '-f', allowedSignersPath, '-I', SIGNING_IDENTITY, '-n', SIGNING_NAMESPACE, '-s', sigPath],
      {
        input: fileContent,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe']
      }
    )
    if (res.status !== 0) {
      const detail = (res.stderr || res.stdout || '').trim() || 'signature verification failed'
      return { valid: false, reason: detail }
    }
    return { valid: true }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

export function resolveSigningPublicKey(
  signingConfig: { publicKey?: string; keyPath?: string },
  halDir?: string
): string | null {
  if (signingConfig.publicKey?.trim()) {
    return signingConfig.publicKey.trim()
  }
  const keyPath = expandHome(signingConfig.keyPath || getDefaultSigningKeyPath(halDir))
  const pubPath = `${keyPath}.pub`
  if (fs.existsSync(pubPath)) {
    return fs.readFileSync(pubPath, 'utf8').trim()
  }
  return null
}

export function signSecurityState(options: {
  halDir?: string
  config?: Config
  configPath?: string
  passphrase: string
  keyPath?: string
}): { signed: SigningTargetResult['id'][]; policyPath: string } {
  const halDir = options.halDir || getHalDir()
  const config = options.config ?? loadConfig(options.configPath)
  const signingCfg = getSigningSecurityConfig(config)
  const keyPath = expandHome(options.keyPath || signingCfg.keyPath || getDefaultSigningKeyPath(halDir))

  if (signingCfg.requirePassphrase && !isKeyPassphraseProtected(keyPath)) {
    throw new Error(`Signing key "${keyPath}" must be protected with a passphrase.`)
  }

  const sigDir = getSignaturesDir(halDir)
  fs.mkdirSync(sigDir, { recursive: true })
  const policyPath = getSignedPolicyPath(halDir)
  fs.writeFileSync(policyPath, extractCanonicalSecurityPolicy(config), 'utf8')

  const watchBaselineRaw = path.join(halDir, 'security', 'watch', 'baseline.json')
  const canonicalWatchBaseline = extractCanonicalWatchBaseline(watchBaselineRaw)
  if (canonicalWatchBaseline !== null) {
    fs.writeFileSync(path.join(sigDir, 'watch-baseline.json'), canonicalWatchBaseline, 'utf8')
  }

  const cveStateRaw = path.join(halDir, 'security', 'cve-state.json')
  const canonicalCveIgnored = extractCanonicalCveIgnored(cveStateRaw)
  if (canonicalCveIgnored !== null) {
    fs.writeFileSync(path.join(sigDir, 'cve-ignored.json'), canonicalCveIgnored, 'utf8')
  }

  const signed: SigningTargetResult['id'][] = []
  for (const target of getTargetDefinitions(halDir)) {
    if (!target.alwaysSign && !fs.existsSync(target.filePath)) {
      continue
    }
    signSingleFile(keyPath, target.filePath, target.sigPath, options.passphrase)
    signed.push(target.id)
  }

  return { signed, policyPath }
}

export function verifySecurityState(options: {
  halDir?: string
  config?: Config
  configPath?: string
} = {}): SecuritySigningVerificationResult {
  const halDir = options.halDir || getHalDir()
  const config = options.config ?? loadConfig(options.configPath)
  const signingCfg = getSigningSecurityConfig(config)

  if (!signingCfg.enabled) {
    return {
      enabled: false,
      mode: signingCfg.mode,
      allValid: true,
      tampered: false,
      targets: [],
      summary: 'Policy signing is not enabled.'
    }
  }

  const publicKey = resolveSigningPublicKey(signingCfg, halDir)
  const targets: SigningTargetResult[] = []

  if (!publicKey) {
    const policyPath = getSignedPolicyPath(halDir)
    targets.push({
      id: 'policy',
      filePath: policyPath,
      sigPath: path.join(getSignaturesDir(halDir), 'policy.sig'),
      present: fs.existsSync(policyPath),
      valid: false,
      reason: 'No pinned public key configured for verification.'
    })
    return {
      enabled: true,
      mode: signingCfg.mode,
      allValid: false,
      tampered: true,
      targets,
      summary: 'Policy signing is enabled, but no public key is available for verification.'
    }
  }

  const canonicalNow = extractCanonicalSecurityPolicy(config)
  const canonicalWatchNow = extractCanonicalWatchBaseline(path.join(halDir, 'security', 'watch', 'baseline.json'))
  const canonicalCveNow = extractCanonicalCveIgnored(path.join(halDir, 'security', 'cve-state.json'))
  for (const target of getTargetDefinitions(halDir)) {
    const present = fs.existsSync(target.filePath)
    if (!present) {
      if (target.alwaysSign) {
        targets.push({
          id: target.id,
          filePath: target.filePath,
          sigPath: target.sigPath,
          present: false,
          valid: false,
          reason: 'signed policy snapshot missing'
        })
      }
      continue
    }

    if (target.id === 'policy') {
      const signedSnapshot = fs.readFileSync(target.filePath, 'utf8')
      if (signedSnapshot !== canonicalNow) {
        targets.push({
          id: target.id,
          filePath: target.filePath,
          sigPath: target.sigPath,
          present: true,
          valid: false,
          reason: 'config security/permissions changed without re-signing'
        })
        continue
      }
    } else if (target.id === 'watch-baseline' && canonicalWatchNow !== null) {
      const signedSnapshot = fs.readFileSync(target.filePath, 'utf8')
      if (signedSnapshot !== canonicalWatchNow) {
        targets.push({
          id: target.id,
          filePath: target.filePath,
          sigPath: target.sigPath,
          present: true,
          valid: false,
          reason: 'watch baseline changed without re-signing'
        })
        continue
      }
    } else if (target.id === 'cve-ignored' && canonicalCveNow !== null) {
      const signedSnapshot = fs.readFileSync(target.filePath, 'utf8')
      if (signedSnapshot !== canonicalCveNow) {
        targets.push({
          id: target.id,
          filePath: target.filePath,
          sigPath: target.sigPath,
          present: true,
          valid: false,
          reason: 'ignored CVEs changed without re-signing'
        })
        continue
      }
    }

    const res = verifySingleFile(publicKey, target.filePath, target.sigPath)
    targets.push({
      id: target.id,
      filePath: target.filePath,
      sigPath: target.sigPath,
      present: true,
      valid: res.valid,
      ...(res.reason ? { reason: res.reason } : {})
    })
  }

  const invalid = targets.filter(t => !t.valid)
  const allValid = invalid.length === 0
  const summary = allValid
    ? `All ${targets.length} signed security artifact(s) verified.`
    : `Security signature check failed for: ${invalid.map(t => `${t.id} (${t.reason || 'invalid'})`).join(', ')}`

  return {
    enabled: true,
    mode: signingCfg.mode,
    allValid,
    tampered: !allValid,
    targets,
    summary
  }
}

function collectObjectDiffs(
  prev: unknown,
  curr: unknown,
  prefix: string,
  diffs: string[]
): void {
  if (JSON.stringify(prev) === JSON.stringify(curr)) return
  if (
    prev && curr &&
    typeof prev === 'object' && typeof curr === 'object' &&
    !Array.isArray(prev) && !Array.isArray(curr)
  ) {
    const prevRec = prev as Record<string, unknown>
    const currRec = curr as Record<string, unknown>
    const keys = Array.from(new Set([...Object.keys(prevRec), ...Object.keys(currRec)])).sort()
    for (const key of keys) {
      collectObjectDiffs(prevRec[key], currRec[key], prefix ? `${prefix}.${key}` : key, diffs)
    }
    return
  }
  diffs.push(`${prefix}: ${JSON.stringify(prev)} -> ${JSON.stringify(curr)}`)
}

export function describeSecurityPolicyChanges(options: {
  halDir?: string
  config?: Config
  configPath?: string
} = {}): string[] {
  const halDir = options.halDir || getHalDir()
  const config = options.config ?? loadConfig(options.configPath)
  const verification = verifySecurityState({ halDir, config, configPath: options.configPath })
  if (!verification.enabled || !verification.tampered) {
    return []
  }

  const changes: string[] = []
  for (const target of verification.targets) {
    if (target.valid) continue
    if (target.id === 'policy' && target.present) {
      try {
        const prevObj = JSON.parse(fs.readFileSync(target.filePath, 'utf8'))
        const currObj = JSON.parse(extractCanonicalSecurityPolicy(config))
        const diffs: string[] = []
        collectObjectDiffs(prevObj, currObj, '', diffs)
        if (diffs.length > 0) {
          changes.push(...diffs.map(d => `policy.${d}`))
          continue
        }
      } catch {
        // Fall through to generic target reason
      }
    }
    changes.push(`${target.id}: ${target.reason || 'signature invalid'}`)
  }
  return changes
}

export function initSecuritySigning(options: {
  halDir?: string
  configPath?: string
  keyPath?: string
  passphrase: string
  mode?: SigningMode
}): { keyPath: string; publicKey: string; signed: SigningTargetResult['id'][] } {
  const halDir = options.halDir || getHalDir()
  if (!options.passphrase) {
    throw new Error('A non-empty passphrase is required to initialize security signing.')
  }

  const keyPath = expandHome(options.keyPath || getDefaultSigningKeyPath(halDir))
  fs.mkdirSync(path.dirname(keyPath), { recursive: true })

  if (!fs.existsSync(keyPath)) {
    const kdfArgs = (process.env.VITEST === 'true' || process.env.HAL_TEST_FAST_KDF === '1') ? ['-a', '1'] : []
    const genRes = withAskpassEnv(options.passphrase, (env) =>
      spawnSync(
        'ssh-keygen',
        ['-q', '-t', 'ed25519', ...kdfArgs, '-f', keyPath, '-C', 'hal-security-signing', '-N', options.passphrase],
        {
          encoding: 'utf8',
          env,
          stdio: ['ignore', 'pipe', 'pipe']
        }
      )
    )
    if (genRes.status !== 0 || !fs.existsSync(keyPath)) {
      const detail = (genRes.stderr || genRes.stdout || '').trim() || `exit code ${genRes.status}`
      throw new Error(`Failed to generate signing key: ${detail}`)
    }
    fs.chmodSync(keyPath, 0o600)
  } else if (!isKeyPassphraseProtected(keyPath)) {
    throw new Error(`Existing signing key "${keyPath}" has no passphrase; passphrase-protected key required.`)
  }

  const pubPath = `${keyPath}.pub`
  if (!fs.existsSync(pubPath)) {
    throw new Error(`Public key not found at ${pubPath}`)
  }
  const publicKey = fs.readFileSync(pubPath, 'utf8').trim()
  const mode: SigningMode = options.mode === 'warn' ? 'warn' : 'enforce'

  setConfigValue('security.signing.enabled', true, options.configPath)
  setConfigValue('security.signing.mode', mode, options.configPath)
  setConfigValue('security.signing.key_path', keyPath, options.configPath)
  setConfigValue('security.signing.public_key', publicKey, options.configPath)
  setConfigValue('security.signing.require_passphrase', true, options.configPath)

  const updatedConfig = loadConfig(options.configPath)
  const { signed } = signSecurityState({
    halDir,
    config: updatedConfig,
    configPath: options.configPath,
    passphrase: options.passphrase,
    keyPath
  })

  return { keyPath, publicKey, signed }
}

export async function promptAndSignSecurityState(
  interaction: InteractionHandler | undefined,
  options: { halDir?: string; configPath?: string } = {}
): Promise<{ signed: boolean; reason?: string }> {
  const config = loadConfig(options.configPath)
  const signingCfg = getSigningSecurityConfig(config)
  if (!signingCfg.enabled) {
    return { signed: false, reason: 'signing disabled' }
  }
  if (!interaction?.askSecret) {
    return { signed: false, reason: 'passphrase prompt unavailable; run "hal security sign"' }
  }
  const passphrase = await interaction.askSecret('Unlock Signing Key (passphrase)')
  if (passphrase === null || passphrase === '') {
    return { signed: false, reason: 'passphrase entry cancelled; run "hal security sign"' }
  }
  const resolvedHalDir = options.halDir || (options.configPath ? path.dirname(path.resolve(options.configPath)) : undefined)
  signSecurityState({
    halDir: resolvedHalDir,
    config,
    configPath: options.configPath,
    passphrase
  })
  return { signed: true }
}

export function registerSecuritySigningCommands(program: Command): void {
  const securityCmd = program.commands.find(c => c.name() === 'security')
    || program.command('security').description('Security checks and background monitoring')

  const signCmd = securityCmd
    .command('sign')
    .description('Sign or verify Hal security policy, watch baseline/ignores, and CVE state')
    .option('--verify', 'Verify all security signatures without prompting for passphrase')
    .option('--json', 'Output machine-readable JSON')
    .action(async (opts: { verify?: boolean; json?: boolean }) => {
      if (opts.verify) {
        const result = verifySecurityState()
        if (opts.json) {
          console.log(JSON.stringify(result, null, 2))
        } else {
          console.log(result.allValid ? chalk.green(result.summary) : chalk.red(result.summary))
          for (const t of result.targets) {
            const badge = t.valid ? chalk.green('OK') : chalk.red('FAIL')
            console.log(`  ${badge} ${t.id}${t.reason ? ` (${t.reason})` : ''}`)
          }
        }
        if (result.enabled && !result.allValid) {
          process.exit(1)
        }
        return
      }

      const config = loadConfig()
      const signingCfg = getSigningSecurityConfig(config)
      const resolvedKeyPath = expandHome(signingCfg.keyPath || getDefaultSigningKeyPath())
      if (!fs.existsSync(resolvedKeyPath)) {
        const msg = `Signing key not found at ${resolvedKeyPath}. Run "hal security sign init" first.`
        if (opts.json) {
          console.log(JSON.stringify({ error: msg }, null, 2))
        } else {
          console.error(chalk.yellow(msg))
        }
        process.exit(1)
        return
      }

      const interaction = new ConsoleInteractionHandler()
      try {
        const passphrase = await interaction.askSecret('Signing key passphrase: ')
        if (!passphrase) {
          console.log(chalk.yellow('Cancelled: no passphrase provided.'))
          process.exit(1)
          return
        }
        const res = signSecurityState({ config, passphrase, keyPath: resolvedKeyPath })
        if (opts.json) {
          console.log(JSON.stringify(res, null, 2))
        } else {
          console.log(chalk.green(`Signed ${res.signed.length} security artifact(s): ${res.signed.join(', ')}`))
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err)
        if (opts.json) {
          console.log(JSON.stringify({ error: msg }, null, 2))
        } else {
          console.error(chalk.red(msg))
        }
        process.exit(1)
      } finally {
        interaction.close()
      }
    })

  signCmd
    .command('init')
    .description('Initialize passphrase-protected security policy signing')
    .option('--key <path>', 'Path to an existing passphrase-protected SSH key (or new key destination)')
    .option('--mode <mode>', 'Verification failure mode: enforce | warn', 'enforce')
    .action(async (opts: { key?: string; mode?: string }) => {
      const mode: SigningMode = opts.mode === 'warn' ? 'warn' : 'enforce'
      const interaction = new ConsoleInteractionHandler()
      try {
        const passphrase = await interaction.askSecret('Enter signing key passphrase: ')
        if (!passphrase) {
          console.log(chalk.yellow('Cancelled: passphrase is required.'))
          process.exit(1)
          return
        }
        if (!opts.key) {
          const confirmPass = await interaction.askSecret('Confirm signing key passphrase: ')
          if (confirmPass !== passphrase) {
            console.error(chalk.red('Passphrases do not match.'))
            process.exit(1)
            return
          }
        }
        const res = initSecuritySigning({
          keyPath: opts.key,
          passphrase,
          mode
        })
        console.log(chalk.green(`Security signing initialized (mode: ${mode}).`))
        console.log(`  Key:    ${res.keyPath}`)
        console.log(`  Signed: ${res.signed.join(', ')}`)
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err)
        console.error(chalk.red(msg))
        process.exit(1)
      } finally {
        interaction.close()
      }
    })
}
