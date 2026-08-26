import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { jarvis } from './util'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'

describe('config', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-test-config-'))
  const tempConfigFile = path.join(tempDir, '.jarvisrc')

  beforeEach(() => {
    fs.writeFileSync(tempConfigFile, 'model: "test-model"\nshowThinking: true\nshortcut: "j"\n')
  })

  afterEach(() => {
    if (fs.existsSync(tempConfigFile)) fs.unlinkSync(tempConfigFile)
  })

  it('loads config from JARVIS_CONFIG_FILE', async () => {
    const { output } = await jarvis({
      args: ['--debug', 'echo', 'test'],
      env: { ...process.env, JARVIS_CONFIG_FILE: tempConfigFile }
    })

    expect(output).toContain('test-model')
    expect(output).toContain('showThinking')
  })

  it('uses getJarvisDir and setJarvisDir via --config flag', async () => {
    const customDir = path.join(tempDir, 'custom-jarvis-dir')
    const { output } = await jarvis({
      args: ['--config', customDir, 'init'],
    })

    expect(output).toContain(`Initialized default skills and configuration in ${customDir}`)
    expect(fs.existsSync(customDir)).toBe(true)
    expect(fs.existsSync(path.join(customDir, 'brainstem.md'))).toBe(true)
  })

  // To achieve accurate coverage reports in Vitest, we also test the functions
  // in the current process, since the v8 provider cannot track subprocesses.
  it('loads config and manages dirs directly for coverage', async () => {
    // Dynamic import to avoid caching issues during tests
    process.env.JARVIS_CONFIG_FILE = tempConfigFile
    process.env.JARVIS_CONFIG = tempDir
    const { loadConfig, getJarvisDir, setJarvisDir } = await import('../src/config')

    const conf = loadConfig()
    expect(conf.model).toBe('test-model')

    expect(getJarvisDir()).toBe(tempDir)
    setJarvisDir('/another/dir')
    expect(getJarvisDir()).toBe('/another/dir')

    // Test branch where config file doesn't exist
    fs.unlinkSync(tempConfigFile)
    const emptyConf = loadConfig()
    expect(emptyConf).toEqual({})
  })
})
