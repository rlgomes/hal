import { execFile } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const DEFAULT_SSH_KEY_NAMES = ['id_ed25519', 'id_rsa']
const AGE_INSTALL_MESSAGE =
  'The "age" CLI is required for encrypted session storage. Install it with: brew install age'

export interface SshKeyLookupOptions {
  identityFile?: string
  publicKeyFile?: string
  sshDir?: string
}

export interface AgeCommandOptions {
  ageBin?: string
  tarBin?: string
}

function getAgeBin(options?: AgeCommandOptions): string {
  return options?.ageBin || process.env.HAL_AGE_BIN || 'age'
}

function getTarBin(options?: AgeCommandOptions): string {
  return options?.tarBin || process.env.HAL_TAR_BIN || 'tar'
}

function runCommand(bin: string, args: string[], installHint?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      args,
      {
        encoding: 'utf-8',
        maxBuffer: 10 * 1024 * 1024
      },
      (error, stdout, stderr) => {
        if (error) {
          const errnoError = error as NodeJS.ErrnoException
          if (errnoError.code === 'ENOENT' && installHint) {
            reject(new Error(installHint))
            return
          }
          const detail = (stderr || stdout || error.message).trim()
          reject(new Error(`${path.basename(bin)} failed: ${detail}`))
          return
        }
        resolve(stdout ?? '')
      }
    )
  })
}

export function resolveSshPublicKeyPath(options: SshKeyLookupOptions = {}): string {
  const sshDir = options.sshDir || path.join(os.homedir(), '.ssh')
  const candidates: string[] = []

  if (options.publicKeyFile) {
    candidates.push(options.publicKeyFile)
  }
  if (options.identityFile) {
    candidates.push(`${options.identityFile}.pub`)
  }
  if (candidates.length === 0) {
    for (const name of DEFAULT_SSH_KEY_NAMES) {
      candidates.push(path.join(sshDir, `${name}.pub`))
    }
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate
    }
  }

  throw new Error(
    `No SSH public key found (checked: ${candidates.join(', ')}). Configure sessions.store.public_key or sessions.store.identity_file.`
  )
}

export function resolveSshPrivateKeyPath(options: SshKeyLookupOptions = {}): string {
  const sshDir = options.sshDir || path.join(os.homedir(), '.ssh')
  const candidates: string[] = []

  if (options.identityFile) {
    candidates.push(options.identityFile)
  } else {
    for (const name of DEFAULT_SSH_KEY_NAMES) {
      candidates.push(path.join(sshDir, name))
    }
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate
    }
  }

  throw new Error(
    `No SSH private key found (checked: ${candidates.join(', ')}). Configure sessions.store.identity_file.`
  )
}

export async function encryptFileWithAge(
  inputPath: string,
  outputPath: string,
  publicKeyPath: string,
  options?: AgeCommandOptions
): Promise<void> {
  await runCommand(
    getAgeBin(options),
    ['-e', '-R', publicKeyPath, '-o', outputPath, inputPath],
    AGE_INSTALL_MESSAGE
  )
}

export async function decryptFileWithAge(
  inputPath: string,
  outputPath: string,
  privateKeyPath: string,
  options?: AgeCommandOptions
): Promise<void> {
  await runCommand(
    getAgeBin(options),
    ['-d', '-i', privateKeyPath, '-o', outputPath, inputPath],
    AGE_INSTALL_MESSAGE
  )
}

export async function createTarGzArchive(
  sourceDir: string,
  outputPath: string,
  options?: AgeCommandOptions
): Promise<void> {
  await runCommand(getTarBin(options), ['-czf', outputPath, '-C', sourceDir, '.'])
}

export async function extractTarGzArchive(
  archivePath: string,
  targetDir: string,
  options?: AgeCommandOptions
): Promise<void> {
  fs.mkdirSync(targetDir, { recursive: true, mode: 0o700 })
  await runCommand(getTarBin(options), ['-xzf', archivePath, '-C', targetDir])
}
