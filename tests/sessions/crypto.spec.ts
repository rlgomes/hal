import { execFileSync } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it
} from 'vitest'

import {
  createTarGzArchive,
  decryptFileWithAge,
  encryptFileWithAge,
  extractTarGzArchive,
  resolveSshPrivateKeyPath,
  resolveSshPublicKeyPath
} from '../../src/sessions/crypto'

function createMockAgeBin(dir: string): string {
  const scriptPath = path.join(dir, 'mock-age')
  const script = `#!/usr/bin/env node
const fs = require('fs')
const args = process.argv.slice(2)
const mode = args[0]
const outIdx = args.indexOf('-o')
const outPath = args[outIdx + 1]
const inPath = args[args.length - 1]
const magic = Buffer.from('age-encryption.org/v1\\nMOCK:', 'utf-8')
if (mode === '-e') {
  const pubIdx = args.indexOf('-R')
  if (pubIdx === -1 || !fs.existsSync(args[pubIdx + 1])) {
    console.error('missing recipient public key')
    process.exit(1)
  }
  const data = fs.readFileSync(inPath)
  fs.writeFileSync(outPath, Buffer.concat([magic, data.reverse()]))
} else if (mode === '-d') {
  const privIdx = args.indexOf('-i')
  if (privIdx === -1 || !fs.existsSync(args[privIdx + 1])) {
    console.error('missing identity private key')
    process.exit(1)
  }
  const raw = fs.readFileSync(inPath)
  if (!raw.subarray(0, magic.length).equals(magic)) {
    console.error('not a valid age file')
    process.exit(1)
  }
  fs.writeFileSync(outPath, raw.subarray(magic.length).reverse())
} else {
  console.error('unexpected mode: ' + mode)
  process.exit(1)
}
`
  fs.writeFileSync(scriptPath, script, { mode: 0o755 })
  return scriptPath
}

function generateSshKey(dir: string, name: string): { privateKeyPath: string; publicKeyPath: string } {
  const privateKeyPath = path.join(dir, name)
  const publicKeyPath = `${privateKeyPath}.pub`
  execFileSync('ssh-keygen', ['-t', 'ed25519', '-N', '', '-f', privateKeyPath, '-C', 'test@hal'], { stdio: 'pipe' })
  return { privateKeyPath, publicKeyPath }
}

describe('age CLI session encryption helpers', () => {
  let tmpDir: string
  let mockAgeBin: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-age-crypto-'))
    mockAgeBin = createMockAgeBin(tmpDir)
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('archives, encrypts, decrypts, and extracts a session directory', async () => {
    const keypair = generateSshKey(tmpDir, 'id_ed25519')
    const sourceDir = path.join(tmpDir, 'src')
    const archivePath = path.join(tmpDir, 'session.tar.gz')
    const encPath = path.join(tmpDir, 'session.tar.gz.age')
    const decArchivePath = path.join(tmpDir, 'dec.tar.gz')
    const outDir = path.join(tmpDir, 'out')

    fs.mkdirSync(sourceDir, { recursive: true })
    fs.writeFileSync(path.join(sourceDir, 'session.json'), JSON.stringify({ id: 's1' }))
    fs.writeFileSync(path.join(sourceDir, 'screen.ansi'), 'secret terminal output')

    await createTarGzArchive(sourceDir, archivePath)
    await encryptFileWithAge(archivePath, encPath, keypair.publicKeyPath, { ageBin: mockAgeBin })
    expect(fs.readFileSync(encPath).toString('utf-8')).toContain('age-encryption.org/v1')

    await decryptFileWithAge(encPath, decArchivePath, keypair.privateKeyPath, { ageBin: mockAgeBin })
    await extractTarGzArchive(decArchivePath, outDir)
    expect(fs.readFileSync(path.join(outDir, 'screen.ansi'), 'utf-8')).toBe('secret terminal output')
  })

  it('suggests brew install age when age binary is not found', async () => {
    const keypair = generateSshKey(tmpDir, 'id_ed25519')
    const inFile = path.join(tmpDir, 'in.tar.gz')
    const outFile = path.join(tmpDir, 'out.age')
    const missingBin = path.join(tmpDir, 'does-not-exist-age')

    fs.writeFileSync(inFile, 'data')
    await expect(encryptFileWithAge(inFile, outFile, keypair.publicKeyPath, { ageBin: missingBin }))
      .rejects.toThrow(/brew install age/)
    await expect(decryptFileWithAge(inFile, outFile, keypair.privateKeyPath, { ageBin: missingBin }))
      .rejects.toThrow(/brew install age/)
  })

  it('bubbles up age CLI errors on failure', async () => {
    const badFile = path.join(tmpDir, 'bad.age')
    const outFile = path.join(tmpDir, 'out.tar.gz')
    const keypair = generateSshKey(tmpDir, 'id_ed25519')

    fs.writeFileSync(badFile, 'not-age-content')
    await expect(decryptFileWithAge(badFile, outFile, keypair.privateKeyPath, { ageBin: mockAgeBin }))
      .rejects.toThrow(/not a valid age file/)
  })

  it('resolves explicit and default SSH key paths and reports missing keys', () => {
    const ed = generateSshKey(tmpDir, 'id_ed25519')

    expect(resolveSshPublicKeyPath({ sshDir: tmpDir })).toBe(ed.publicKeyPath)
    expect(resolveSshPrivateKeyPath({ sshDir: tmpDir })).toBe(ed.privateKeyPath)
    expect(resolveSshPublicKeyPath({ identityFile: ed.privateKeyPath })).toBe(ed.publicKeyPath)
    expect(resolveSshPrivateKeyPath({ identityFile: ed.privateKeyPath })).toBe(ed.privateKeyPath)
    expect(() => resolveSshPublicKeyPath({ sshDir: path.join(tmpDir, 'missing') }))
      .toThrow(/No SSH public key found/)
    expect(() => resolveSshPrivateKeyPath({ sshDir: path.join(tmpDir, 'missing') }))
      .toThrow(/No SSH private key found/)
  })
})
