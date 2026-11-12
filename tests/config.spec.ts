import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach
} from 'vitest'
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
    expect(fs.existsSync(path.join(customDir, 'settings.yaml'))).toBe(true)
  })

  it('correctly extracts auto-run commands from various permissions formats', async () => {
    const { getAutoRunCommands } = await import('../src/config')

    expect(getAutoRunCommands(undefined)).toEqual([])
    expect(getAutoRunCommands({})).toEqual([])

    // Standard auto_run array
    expect(getAutoRunCommands({ auto_run: ['ls', 'whoami'] })).toEqual(['ls', 'whoami'])

    // CamelCase autoRun array
    expect(getAutoRunCommands({ autoRun: ['ls', 'pwd'] })).toEqual(['ls', 'pwd'])

    // allowed_commands array
    expect(getAutoRunCommands({ allowed_commands: ['date'] })).toEqual(['date'])

    // Nested commands object
    expect(getAutoRunCommands({
      commands: {
        auto_run: ['ls'],
        allow: ['whoami']
      }
    })).toEqual(['ls', 'whoami'])

    // Array under commands key
    expect(getAutoRunCommands({ commands: ['echo', 'pwd'] })).toEqual(['echo', 'pwd'])

    // Deduplication and empty string filtering
    expect(getAutoRunCommands({
      auto_run: ['ls', '', 123 as unknown as string],
      commands: { auto_run: ['ls', 'whoami', null as unknown as string] }
    })).toEqual(['ls', 'whoami'])
  })

  it('validates allowed commands and rejects unsafe commands or shell injections', async () => {
    const { isCommandAllowed } = await import('../src/config')
    const permissions = {
      auto_run: ['ls', 'whoami', 'pwd', 'git status']
    }

    // Exact matches
    expect(isCommandAllowed('ls', permissions)).toBe(true)
    expect(isCommandAllowed('whoami', permissions)).toBe(true)
    expect(isCommandAllowed('pwd', permissions)).toBe(true)

    // With flags and arguments
    expect(isCommandAllowed('ls -la', permissions)).toBe(true)
    expect(isCommandAllowed('ls -lah /tmp', permissions)).toBe(true)
    expect(isCommandAllowed('/bin/ls -la', permissions)).toBe(true)
    expect(isCommandAllowed('/usr/bin/whoami', permissions)).toBe(true)

    // Multi-word prefix
    expect(isCommandAllowed('git status', permissions)).toBe(true)
    expect(isCommandAllowed('git status --short', permissions)).toBe(true)
    expect(isCommandAllowed('git commit -m "test"', permissions)).toBe(false)

    // Disallowed commands
    expect(isCommandAllowed('rm -rf /', permissions)).toBe(false)
    expect(isCommandAllowed('cat /etc/passwd', permissions)).toBe(false)
    expect(isCommandAllowed('lsof', permissions)).toBe(false)

    // Malicious shell chaining or substitution attempts
    expect(isCommandAllowed('ls; rm -rf /', permissions)).toBe(false)
    expect(isCommandAllowed('ls && rm -rf /', permissions)).toBe(false)
    expect(isCommandAllowed('ls || rm -rf /', permissions)).toBe(false)
    expect(isCommandAllowed('ls | bash', permissions)).toBe(false)
    expect(isCommandAllowed('ls & evil', permissions)).toBe(false)
    expect(isCommandAllowed('ls > /tmp/out', permissions)).toBe(false)
    expect(isCommandAllowed('ls < /tmp/in', permissions)).toBe(false)
    expect(isCommandAllowed('ls `whoami`', permissions)).toBe(false)
    expect(isCommandAllowed('ls $(whoami)', permissions)).toBe(false)
    expect(isCommandAllowed('ls\nrm -rf /', permissions)).toBe(false)

    // Empty or invalid inputs
    expect(isCommandAllowed('', permissions)).toBe(false)
    expect(isCommandAllowed('   ', permissions)).toBe(false)
    expect(isCommandAllowed('ls', undefined)).toBe(false)
    expect(isCommandAllowed('ls', {})).toBe(false)
  })

  it('ensureSettingsFile creates settings.yaml with default template when missing', async () => {
    const { ensureSettingsFile, DEFAULT_SETTINGS_TEMPLATE } = await import('../src/config')
    const testDir = path.join(tempDir, 'ensure-test')
    const createdPath = ensureSettingsFile(testDir)

    expect(fs.existsSync(createdPath)).toBe(true)
    const content = fs.readFileSync(createdPath, 'utf-8')
    expect(content).toBe(DEFAULT_SETTINGS_TEMPLATE)
    expect(content).toContain('auto_run:')
    expect(content).toContain('- ls')
    expect(content).toContain('- whoami')

    // Calling again does not overwrite existing content
    fs.writeFileSync(createdPath, 'custom: true\n')
    ensureSettingsFile(testDir)
    expect(fs.readFileSync(createdPath, 'utf-8')).toBe('custom: true\n')

    // Calling ensureSettingsFile without arguments uses getHalDir()
    process.env.HAL_CONFIG = path.join(tempDir, 'default-hal-dir')
    const defaultEnsurePath = ensureSettingsFile()
    expect(fs.existsSync(defaultEnsurePath)).toBe(true)
    delete process.env.HAL_CONFIG
  })

  it('parses shortcuts correctly and supports alt+h default', async () => {
    const { parseShortcutToSequence } = await import('../src/config')
    expect(parseShortcutToSequence('alt+h')).toBe('\x1bh')
    expect(parseShortcutToSequence('Alt+H')).toBe('\x1bh')
    expect(parseShortcutToSequence('ctrl+a')).toBe('\x01')
    expect(parseShortcutToSequence('ctrl+z')).toBe('\x1a')
    expect(parseShortcutToSequence('none')).toBeNull()
    expect(parseShortcutToSequence('')).toBeNull()
    expect(parseShortcutToSequence(undefined)).toBeNull()
    expect(parseShortcutToSequence('unknown')).toBeNull()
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

  it('resolves security config with defaults and custom options', async () => {
    const { getSecurityConfig } = await import('../src/config')
    const defaults = getSecurityConfig()
    expect(defaults.enabled).toBe(true)
    expect(defaults.alertOnHarmful).toBe(true)
    expect(defaults.detectHomoglyphs).toBe(true)
    expect(defaults.detectInvisible).toBe(true)
    expect(defaults.detectPastejacking).toBe(true)
    expect(defaults.blockedCommands).toEqual([])
    expect(defaults.dangerousPatterns).toEqual([])

    const custom = getSecurityConfig({
      security: {
        enabled: false,
        alert_on_harmful: false,
        blocked_commands: ['npm publish'],
        dangerous_patterns: ['DROP TABLE']
      }
    })
    expect(custom.enabled).toBe(false)
    expect(custom.alertOnHarmful).toBe(false)
    expect(custom.blockedCommands).toEqual(['npm publish'])
    expect(custom.dangerousPatterns).toEqual(['DROP TABLE'])
  })

  it('resolves routines config with defaults and custom options', async () => {
    const { getRoutinesConfig } = await import('../src/config')
    const defaults = getRoutinesConfig()
    expect(defaults.logRetentionDays).toBe(7)

    const customSnake = getRoutinesConfig({
      routines: {
        log_retention_days: 14
      }
    })
    expect(customSnake.logRetentionDays).toBe(14)

    const customCamel = getRoutinesConfig({
      routines: {
        logRetentionDays: 3
      }
    })
    expect(customCamel.logRetentionDays).toBe(3)

    const invalid = getRoutinesConfig({
      routines: {
        log_retention_days: -5
      }
    })
    expect(invalid.logRetentionDays).toBe(7)
  })
})
