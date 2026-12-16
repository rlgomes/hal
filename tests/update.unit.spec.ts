import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { spawnSyncMock } = vi.hoisted(() => ({
  spawnSyncMock: vi.fn(() => ({ status: 0 }))
}))

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>()
  return {
    ...actual,
    spawnSync: spawnSyncMock
  }
})

import {
  checkForHalUpdate,
  compareSemver,
  isDevVersion,
  isNewerVersion,
  normalizeVersion,
  runHalUpdate
} from '../src/update'
import { formatHalBuildInfo } from '../src/build-info'
import { isUpdateCheckQuery } from '../src/shell'

describe('update helpers', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-update-test-'))
    spawnSyncMock.mockReset()
    spawnSyncMock.mockReturnValue({ status: 0 })
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('normalizes and compares semver strings', () => {
    expect(normalizeVersion('v0.1.0')).toBe('0.1.0')
    expect(compareSemver('1.0.0', '0.9.9')).toBe(1)
    expect(compareSemver('0.2.0', '0.1.0')).toBe(1)
    expect(compareSemver('0.1.0', '0.1.0')).toBe(0)
    expect(compareSemver('0.1.0', '0.1.1')).toBe(-1)
    expect(isNewerVersion('v0.2.0', '0.1.0')).toBe(true)
    expect(isNewerVersion('v0.1.0', '0.1.0')).toBe(false)
    expect(isNewerVersion('v0.0.9', '0.1.0')).toBe(false)
  })

  it('fetches latest GitHub release, caches result, and respects force refresh', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        tag_name: 'v0.2.0',
        html_url: 'https://github.com/rlgomes/hal/releases/tag/v0.2.0'
      })
    }) as unknown as typeof fetch

    const first = await checkForHalUpdate({
      halDir: tmpDir,
      currentVersion: '0.1.0',
      now: 1000,
      fetchImpl: fetchMock
    })
    expect(first).toEqual({
      currentVersion: '0.1.0',
      latestVersion: '0.2.0',
      releaseUrl: 'https://github.com/rlgomes/hal/releases/tag/v0.2.0',
      updateAvailable: true
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Subsequent call within TTL uses cache without calling fetch
    const cached = await checkForHalUpdate({
      halDir: tmpDir,
      currentVersion: '0.1.0',
      now: 2000,
      fetchImpl: fetchMock
    })
    expect(cached?.updateAvailable).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Force bypasses cache
    await checkForHalUpdate({
      halDir: tmpDir,
      currentVersion: '0.2.0',
      force: true,
      now: 3000,
      fetchImpl: fetchMock
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('handles invalid cache, missing tag_name, and non-ok responses', async () => {
    fs.writeFileSync(path.join(tmpDir, 'update-check.json'), JSON.stringify({ bad: true }))
    const missingTagFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({})
    }) as unknown as typeof fetch
    expect(await checkForHalUpdate({ halDir: tmpDir, currentVersion: '0.1.0', fetchImpl: missingTagFetch })).toBeNull()

    const failFetch = vi.fn().mockResolvedValue({ ok: false }) as unknown as typeof fetch
    expect(await checkForHalUpdate({ halDir: tmpDir, currentVersion: '0.1.0', fetchImpl: failFetch })).toBeNull()
  })

  it('runs install.sh via runHalUpdate with optional version and repo', () => {
    expect(runHalUpdate({ version: 'v0.2.0', repo: 'acme/hal' })).toBe(0)
    expect(spawnSyncMock).toHaveBeenCalledWith(
      'sh',
      ['-c', 'curl -fsSL "https://raw.githubusercontent.com/acme/hal/main/scripts/install.sh" | sh'],
      expect.objectContaining({
        stdio: 'inherit',
        env: expect.objectContaining({ HAL_REPO: 'acme/hal', HAL_VERSION: 'v0.2.0' })
      })
    )

    spawnSyncMock.mockReturnValue({ status: null as unknown as number })
    expect(runHalUpdate()).toBe(1)
  })

  it('recognizes slash commands and natural prompts for checking updates', () => {
    expect(isUpdateCheckQuery('/update check')).toBe(true)
    expect(isUpdateCheckQuery('/update --check')).toBe(true)
    expect(isUpdateCheckQuery('/check-update')).toBe(true)
    expect(isUpdateCheckQuery('check for updates')).toBe(true)
    expect(isUpdateCheckQuery('Check for Hal updates?')).toBe(true)
    expect(isUpdateCheckQuery('are there any updates available?')).toBe(true)
    expect(isUpdateCheckQuery('is there a newer version?')).toBe(true)
    expect(isUpdateCheckQuery('is hal up to date?')).toBe(true)
    expect(isUpdateCheckQuery('am i running the latest version?')).toBe(true)

    expect(isUpdateCheckQuery('')).toBe(false)
    expect(isUpdateCheckQuery('/update')).toBe(false)
    expect(isUpdateCheckQuery('update my npm packages')).toBe(false)
    expect(isUpdateCheckQuery('what version are you running?')).toBe(false)
  })

  it('identifies dev versions and formats dev build info distinctly from releases', () => {
    expect(isDevVersion('0.1.0-dev+abc1234')).toBe(true)
    expect(isDevVersion('v0.1.0-dev+abc1234')).toBe(true)
    expect(isDevVersion('0.1.0')).toBe(false)

    const devText = formatHalBuildInfo({
      version: '0.1.0-dev+abc1234',
      commit: 'abc1234',
      builtAt: 'dev',
      isDev: true,
      nodeVersion: 'v22.0.0',
      platform: 'darwin-arm64'
    })
    expect(devText).toContain('Hal v0.1.0-dev+abc1234 (dev build)')
    expect(devText).toContain('Commit: abc1234')

    const releaseText = formatHalBuildInfo({
      version: '0.1.0',
      commit: 'abc1234',
      builtAt: '2026-01-01T00:00:00.000Z',
      isDev: false,
      nodeVersion: 'v22.0.0',
      platform: 'darwin-arm64'
    })
    expect(releaseText).toContain('Hal v0.1.0\n')
    expect(releaseText).not.toContain('(dev build)')
  })
})
