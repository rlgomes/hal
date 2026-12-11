import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  checkForHalUpdate,
  compareSemver,
  isNewerVersion,
  normalizeVersion
} from '../src/update'

describe('update helpers', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-update-test-'))
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('normalizes and compares semver strings', () => {
    expect(normalizeVersion('v0.1.0')).toBe('0.1.0')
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

  it('returns null when GitHub releases endpoint fails', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false }) as unknown as typeof fetch
    const result = await checkForHalUpdate({
      halDir: tmpDir,
      currentVersion: '0.1.0',
      fetchImpl: fetchMock
    })
    expect(result).toBeNull()
  })
})
