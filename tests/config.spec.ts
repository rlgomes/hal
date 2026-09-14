import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { hal } from './util'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'

describe('config', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-config-'))
  const tempConfigFile = path.join(tempDir, 'settings.yaml')

  beforeEach(() => {
    fs.writeFileSync(tempConfigFile, 'model: "test-model"\nshowThinking: true\nshortcut: "j"\n')
  })

  afterEach(() => {
    if (fs.existsSync(tempConfigFile)) fs.unlinkSync(tempConfigFile)
  })

  it('loads config from HAL_CONFIG_FILE', async () => {
    const { output } = await hal({
      args: ['--debug', 'echo', 'test'],
      env: { ...process.env, HAL_CONFIG_FILE: tempConfigFile }
    })

    expect(output).toContain('test-model')
    expect(output).toContain('showThinking')
  })

  it('loads config from default settings.yaml in hal dir', async () => {
    const env = { ...process.env }
    delete env.HAL_CONFIG_FILE
    delete env.HAL_CONFIG
    const { output } = await hal({
      args: ['--config', tempDir, '--debug', 'echo', 'test'],
      env
    })

    expect(output).toContain('test-model')
    expect(output).toContain('showThinking')
  })

  it('uses getHalDir and setHalDir via --config flag', async () => {
    const customDir = path.join(tempDir, 'custom-hal-dir')
    const { output } = await hal({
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
    process.env.HAL_CONFIG_FILE = tempConfigFile
    process.env.HAL_CONFIG = tempDir
    const { loadConfig, getHalDir, setHalDir, getConfigPath } = await import('../src/config')

    const conf = loadConfig()
    expect(conf.model).toBe('test-model')
    expect(getConfigPath()).toBe(tempConfigFile)

    delete process.env.HAL_CONFIG_FILE
    expect(getConfigPath()).toBe(path.join(tempDir, 'settings.yaml'))

    expect(getHalDir()).toBe(tempDir)
    setHalDir('/another/dir')
    expect(getHalDir()).toBe('/another/dir')
    expect(getConfigPath()).toBe(path.join('/another/dir', 'settings.yaml'))

    // Test branch where config file doesn't exist
    fs.unlinkSync(tempConfigFile)
    const emptyConf = loadConfig()
    expect(emptyConf).toEqual({})
    
    delete process.env.HAL_CONFIG
  })
})
