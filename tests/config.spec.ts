import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach
} from 'vitest'
import { hal } from './util'
import {
  DEFAULT_RESTORE_PROGRAMS,
  getEffectiveConfig,
  getHiddenApps,
  getMissingConfigOptions,
  getOllamaHost,
  getScrollMode,
  getSessionsConfig,
  matchesHiddenApp,
  syncConfigFile
} from '../src/config'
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
      args: ['--debug', 'config', 'show'],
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
      args: ['--config', tempDir, '--debug', 'config', 'show'],
      env
    })

    expect(output).toContain('test-model')
    expect(output).toContain('showThinking')
  })

  it('loads config from default config.yaml in hal dir', async () => {
    const yamlConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-yaml-config-'))
    fs.writeFileSync(path.join(yamlConfigDir, 'config.yaml'), 'model: "yaml-model"\nshowThinking: false\n')
    const env = { ...process.env }
    delete env.HAL_CONFIG_FILE
    delete env.HAL_CONFIG
    const { output } = await hal({
      args: ['--config', yamlConfigDir, '--debug', 'config', 'show'],
      env
    })

    expect(output).toContain('yaml-model')
    fs.rmSync(yamlConfigDir, { recursive: true, force: true })
  })

  it('uses getHalDir and setHalDir via --config flag', async () => {
    const customDir = path.join(tempDir, 'custom-hal-dir')
    const { output } = await hal({
      args: ['--config', customDir, 'init'],
    })

    expect(output).toContain(`Initialized default skills and configuration in ${customDir}`)
    expect(fs.existsSync(customDir)).toBe(true)
    expect(fs.existsSync(path.join(customDir, 'config.yaml'))).toBe(true)
  })

  it('auto-initializes hal directory on startup when directory does not exist', async () => {
    const autoDir = path.join(tempDir, 'auto-hal-dir')
    const env = { ...process.env }
    delete env.HAL_CONFIG_FILE
    delete env.HAL_CONFIG
    const { output } = await hal({
      args: ['--config', autoDir, '--debug', 'config', 'show'],
      env
    })

    expect(output).toContain(`Initialized default skills and configuration in ${autoDir}`)
    expect(fs.existsSync(autoDir)).toBe(true)
    expect(fs.existsSync(path.join(autoDir, 'config.yaml'))).toBe(true)
  })

  it('initHal initializes directory and config.yaml directly', async () => {
    const { initHal } = await import('../src/config')
    const directDir = path.join(tempDir, 'direct-init-dir')
    const created = initHal(directDir)
    expect(created).toBe(true)
    expect(fs.existsSync(directDir)).toBe(true)
    expect(fs.existsSync(path.join(directDir, 'config.yaml'))).toBe(true)

    // Second call does not re-create
    const createdSecond = initHal(directDir)
    expect(createdSecond).toBe(false)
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
    const { isCommandAllowed, isReadOnlyCommand, splitPipeline } = await import('../src/config')
    const permissions = {
      auto_run: ['ls', 'whoami', 'pwd', 'git status']
    }

    // Direct unit tests for helpers
    expect(isReadOnlyCommand('')).toBe(false)
    expect(splitPipeline('')).toBeNull()
    expect(isCommandAllowed(123 as unknown as string, permissions)).toBe(false)
    expect(isCommandAllowed('mybin arg', { auto_run: ['mybin'] })).toBe(true)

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

    // Disallowed mutating/destructive commands
    expect(isCommandAllowed('rm -rf /', permissions)).toBe(false)
    expect(isCommandAllowed('touch /tmp/test', permissions)).toBe(false)
    expect(isCommandAllowed('mkdir /tmp/newdir', permissions)).toBe(false)
    expect(isCommandAllowed('kill 1234', permissions)).toBe(false)
    expect(isCommandAllowed('chmod 777 /tmp', permissions)).toBe(false)

    // Read-only tools allowed by default (even without explicit permissions)
    expect(isCommandAllowed('cat /etc/passwd', permissions)).toBe(true)
    expect(isCommandAllowed('cat', permissions)).toBe(false)
    expect(isCommandAllowed('cat -n', permissions)).toBe(false)
    expect(isCommandAllowed('cat /dev/tty', permissions)).toBe(false)
    expect(isCommandAllowed('cat /dev/stdin', permissions)).toBe(false)
    expect(isCommandAllowed('lsof', permissions)).toBe(true)
    expect(isCommandAllowed('wc -l', permissions)).toBe(true)
    expect(isCommandAllowed('ls', undefined)).toBe(true)
    expect(isCommandAllowed('ls', {})).toBe(true)

    // Pipelines with read-only commands
    expect(isCommandAllowed('ls /tmp | wc -l', permissions)).toBe(true)
    expect(isCommandAllowed('cat /var/log/syslog | grep error | wc -l', permissions)).toBe(true)
    expect(isCommandAllowed('find /tmp -type f | wc -l', permissions)).toBe(true)

    // Malicious shell chaining, redirection, or substitution attempts
    expect(isCommandAllowed('ls; rm -rf /', permissions)).toBe(false)
    expect(isCommandAllowed('ls && rm -rf /', permissions)).toBe(false)
    expect(isCommandAllowed('ls || rm -rf /', permissions)).toBe(false)
    expect(isCommandAllowed('ls | bash', permissions)).toBe(false)
    expect(isCommandAllowed('ls | rm', permissions)).toBe(false)
    expect(isCommandAllowed('ls & evil', permissions)).toBe(false)
    expect(isCommandAllowed('ls > /tmp/out', permissions)).toBe(false)
    expect(isCommandAllowed('ls < /tmp/in', permissions)).toBe(false)
    expect(isCommandAllowed('ls `whoami`', permissions)).toBe(false)
    expect(isCommandAllowed('ls $(whoami)', permissions)).toBe(false)
    expect(isCommandAllowed('ls\nrm -rf /', permissions)).toBe(false)

    // Dangerous flags on read-only tools
    expect(isCommandAllowed('find . -name "*.tmp" -delete', permissions)).toBe(false)
    expect(isCommandAllowed('find . -exec rm {} \\;', permissions)).toBe(false)
    expect(isCommandAllowed('find . -execdir rm {} \\;', permissions)).toBe(false)
    expect(isCommandAllowed('find . -ok rm {} \\;', permissions)).toBe(false)
    expect(isCommandAllowed('find . -okdir rm {} \\;', permissions)).toBe(false)
    expect(isCommandAllowed('sed -i "s/a/b/" file', permissions)).toBe(false)
    expect(isCommandAllowed('sed --in-place "s/a/b/" file', permissions)).toBe(false)
    expect(isCommandAllowed('awk \'{system("rm -rf /")}\'', permissions)).toBe(false)
    expect(isCommandAllowed('awk \'{print $1 > "out.txt"}\'', permissions)).toBe(false)
    expect(isCommandAllowed('awk \'{print $1}\'', permissions)).toBe(true)

    // Git subcommands
    expect(isCommandAllowed('git', permissions)).toBe(false)
    expect(isCommandAllowed('git -C /tmp status', permissions)).toBe(true)
    expect(isCommandAllowed('git -c core.pager=cat log', permissions)).toBe(true)
    expect(isCommandAllowed('git config --get user.name', permissions)).toBe(true)
    expect(isCommandAllowed('git config --list', permissions)).toBe(true)
    expect(isCommandAllowed('git config -l', permissions)).toBe(true)
    expect(isCommandAllowed('git config user.name "test"', permissions)).toBe(false)

    // Version and help flags
    expect(isCommandAllowed('node -v', permissions)).toBe(true)
    expect(isCommandAllowed('python --version', permissions)).toBe(true)
    expect(isCommandAllowed('docker --help', permissions)).toBe(true)
    expect(isCommandAllowed('cargo -h', permissions)).toBe(true)
    expect(isCommandAllowed('gcc -V', permissions)).toBe(true)
    expect(isCommandAllowed('./payload --version', permissions)).toBe(false)
    expect(isCommandAllowed('/tmp/evil --help', permissions)).toBe(false)

    // Hardened read-only checks against command execution / file-write flags
    expect(isCommandAllowed('git -c core.fsmonitor=id status', permissions)).toBe(false)
    expect(isCommandAllowed('git -c diff.external=id diff', permissions)).toBe(false)
    expect(isCommandAllowed('git -c core.pager="sh -c id" log', permissions)).toBe(false)
    expect(isCommandAllowed('git --exec-path=/tmp/evil status', permissions)).toBe(false)
    expect(isCommandAllowed('sed -n "s/.*/id/e" /etc/hosts', permissions)).toBe(false)
    expect(isCommandAllowed('sed -n "w /tmp/out" file.txt', permissions)).toBe(false)
    expect(isCommandAllowed('sed -f /tmp/script.sed file.txt', permissions)).toBe(false)
    expect(isCommandAllowed('sed "s/foo/bar/g" file.txt', permissions)).toBe(true)
    expect(isCommandAllowed('awk \'BEGIN {"id" | getline x; print x}\'', permissions)).toBe(false)
    expect(isCommandAllowed('awk \'{printf "%s\\n", $1 > "out.txt"}\'', permissions)).toBe(false)
    expect(isCommandAllowed('gawk \'BEGIN {print |& "/inet/tcp/0/127.0.0.1/80"}\'', permissions)).toBe(false)
    expect(isCommandAllowed('awk -f /tmp/script.awk file.txt', permissions)).toBe(false)
    expect(isCommandAllowed('rg --pre sh pattern .', permissions)).toBe(false)
    expect(isCommandAllowed('rg pattern src/', permissions)).toBe(true)

    // Pipeline quoting, escaping, and invalid pipeline edge cases
    expect(isCommandAllowed('grep "hello | world" file.txt | wc -l', permissions)).toBe(true)
    expect(isCommandAllowed("grep 'hello | world' file.txt | wc -l", permissions)).toBe(true)
    expect(isCommandAllowed('ls /tmp |', permissions)).toBe(false)
    expect(isCommandAllowed('| wc -l', permissions)).toBe(false)
    expect(isCommandAllowed('ls /tmp | | wc -l', permissions)).toBe(false)
    expect(isCommandAllowed('ls /tmp || wc -l', permissions)).toBe(false)
    expect(isCommandAllowed("echo 'unclosed | wc -l", permissions)).toBe(false)
    expect(isCommandAllowed('echo "unclosed | wc -l', permissions)).toBe(false)
    expect(isCommandAllowed('echo escaped\\', permissions)).toBe(false)
    expect(isCommandAllowed("grep 'foo\\|bar' file | wc -l", permissions)).toBe(true)

    // Empty or invalid inputs
    expect(isCommandAllowed('', permissions)).toBe(false)
    expect(isCommandAllowed('   ', permissions)).toBe(false)
    expect(isCommandAllowed('nonexistent_custom_cmd', undefined)).toBe(false)
    expect(isCommandAllowed('custom-tool subcmd --opt', { auto_run: ['custom-tool subcmd', '   '] })).toBe(true)
  })

  it('ensureSettingsFile creates config.yaml with default template when missing', async () => {
    const { ensureSettingsFile, DEFAULT_SETTINGS_TEMPLATE } = await import('../src/config')
    const testDir = path.join(tempDir, 'ensure-test')
    const createdPath = ensureSettingsFile(testDir)

    expect(fs.existsSync(createdPath)).toBe(true)
    expect(createdPath.endsWith('config.yaml')).toBe(true)
    const content = fs.readFileSync(createdPath, 'utf-8')
    expect(content).toBe(DEFAULT_SETTINGS_TEMPLATE)
    expect(content).toContain('auto_run:')
    expect(content).toContain('- ls')
    expect(content).toContain('- whoami')

    // Calling again does not overwrite existing content
    fs.writeFileSync(createdPath, 'custom: true\n')
    ensureSettingsFile(testDir)
    expect(fs.readFileSync(createdPath, 'utf-8')).toBe('custom: true\n')

    // Existing legacy settings.yaml gets copied to config.yaml
    const legacyDir = path.join(tempDir, 'legacy-dir')
    fs.mkdirSync(legacyDir, { recursive: true })
    fs.writeFileSync(path.join(legacyDir, 'settings.yaml'), 'model: legacy-model\n')
    const migratedPath = ensureSettingsFile(legacyDir)
    expect(migratedPath.endsWith('config.yaml')).toBe(true)
    expect(fs.readFileSync(migratedPath, 'utf-8')).toBe('model: legacy-model\n')

    // Calling ensureSettingsFile without arguments uses getHalDir()
    process.env.HAL_CONFIG = path.join(tempDir, 'default-hal-dir')
    const defaultEnsurePath = ensureSettingsFile()
    expect(fs.existsSync(defaultEnsurePath)).toBe(true)
    expect(defaultEnsurePath.endsWith('config.yaml')).toBe(true)
    delete process.env.HAL_CONFIG

    // Calling ensureSettingsFile without arguments uses HAL_CONFIG_FILE when set
    const envConfigPath = path.join(tempDir, 'env-config-dir', 'settings.yaml')
    process.env.HAL_CONFIG_FILE = envConfigPath
    const ensuredEnvPath = ensureSettingsFile()
    expect(ensuredEnvPath).toBe(envConfigPath)
    expect(fs.existsSync(envConfigPath)).toBe(true)
    expect(ensureSettingsFile()).toBe(envConfigPath)
    delete process.env.HAL_CONFIG_FILE
  })

  it('locates and copies base config.yaml file', async () => {
    const { getDefaultConfigPath, getDefaultSettingsTemplate, copyDefaultConfigFile } = await import('../src/config')
    const configPath = getDefaultConfigPath()
    expect(fs.existsSync(configPath)).toBe(true)
    expect(configPath.endsWith('config.yaml')).toBe(true)

    const template = getDefaultSettingsTemplate()
    expect(template).toContain('shortcut: ctrl+space')
    expect(template).toContain('permissions:')
    expect(template).toContain('auto_run:')

    const targetPath = path.join(tempDir, 'copied-config.yaml')
    copyDefaultConfigFile(targetPath)
    expect(fs.existsSync(targetPath)).toBe(true)
    expect(fs.readFileSync(targetPath, 'utf-8')).toBe(template)
  })

  it('parses shortcuts correctly and supports ctrl+space and alt+h defaults', async () => {
    const { parseShortcutToSequence } = await import('../src/config')
    expect(parseShortcutToSequence('ctrl+space')).toBe('\x00')
    expect(parseShortcutToSequence('Ctrl+Space')).toBe('\x00')
    expect(parseShortcutToSequence('ctrl+@')).toBe('\x00')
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
    expect(getConfigPath()).toBe(path.join('/another/dir', 'config.yaml'))

    const yamlDir = path.join(tempDir, 'yaml-test-dir')
    fs.mkdirSync(yamlDir, { recursive: true })
    fs.writeFileSync(path.join(yamlDir, 'config.yaml'), 'model: test\n')
    setHalDir(yamlDir)
    expect(getConfigPath()).toBe(path.join(yamlDir, 'config.yaml'))
    setHalDir(tempDir)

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

    const customCamel = getSecurityConfig({
      security: {
        blockedCommands: ['killall'],
        dangerousPatterns: ['DELETE FROM']
      }
    })
    expect(customCamel.blockedCommands).toEqual(['killall'])
    expect(customCamel.dangerousPatterns).toEqual(['DELETE FROM'])
  })

  it('resolves diagnostics config with defaults and custom options', async () => {
    const { getDiagnosticsConfig } = await import('../src/config')
    const defaults = getDiagnosticsConfig()
    expect(defaults.enabled).toBe(true)
    expect(defaults.autoDiagnose).toBe(true)
    expect(defaults.shortcut).toBe('none')

    const custom = getDiagnosticsConfig({
      diagnostics: {
        enabled: false,
        auto_diagnose: false,
        shortcut: 'alt+d'
      }
    })
    expect(custom.enabled).toBe(false)
    expect(custom.autoDiagnose).toBe(false)
    expect(custom.shortcut).toBe('alt+d')

    const direct = getDiagnosticsConfig({
      autoDiagnose: false
    })
    expect(direct.autoDiagnose).toBe(false)
  })

  it('resolves tabs shortcut config with ctrl default and customizable modifiers/shortcuts', async () => {
    const { getTabsConfig } = await import('../src/config')
    const defaults = getTabsConfig()
    expect(defaults.modifiers).toEqual(['ctrl'])
    expect(defaults.shortcuts).toEqual({
      new: { modifiers: ['ctrl'], key: 't' },
      next: { modifiers: ['ctrl'], key: 'n' },
      prev: { modifiers: ['ctrl'], key: 'p' },
      close: { modifiers: ['ctrl'], key: 'w' }
    })

    const altConfig = getTabsConfig({ tabs: { modifier: 'alt' } })
    expect(altConfig.modifiers).toEqual(['alt'])
    expect(altConfig.shortcuts.new).toEqual({ modifiers: ['alt'], key: 't' })

    const cmdAlias = getTabsConfig({ tabs: { modifier: 'command' } })
    expect(cmdAlias.modifiers).toEqual(['cmd'])

    const superAlias = getTabsConfig({ tab_modifier: 'super' })
    expect(superAlias.modifiers).toEqual(['cmd'])

    const optAlias = getTabsConfig({ tabModifier: 'option' })
    expect(optAlias.modifiers).toEqual(['alt'])

    const multi = getTabsConfig({ tabs: { modifiers: ['ctrl', 'alt', 'meta', 'ctrl'] } })
    expect(multi.modifiers).toEqual(['ctrl', 'alt', 'meta'])

    const disabled = getTabsConfig({ tabs: { modifier: 'none' } })
    expect(disabled.modifiers).toEqual([])
    expect(disabled.shortcuts).toEqual({
      new: null,
      next: null,
      prev: null,
      close: null
    })

    const emptyArray = getTabsConfig({ tabs: { modifier: [] } })
    expect(emptyArray.modifiers).toEqual([])

    const invalidOnly = getTabsConfig({ tabs: { modifier: 'bogus' } })
    expect(invalidOnly.modifiers).toEqual(['ctrl'])

    const customShortcuts = getTabsConfig({
      tabs: {
        modifier: 'ctrl',
        shortcuts: {
          new: 'alt+t',
          next: 'cmd+]',
          previous: 'alt+p',
          close: 'none'
        }
      }
    })
    expect(customShortcuts.shortcuts).toEqual({
      new: { modifiers: ['alt'], key: 't' },
      next: { modifiers: ['cmd'], key: ']' },
      prev: { modifiers: ['alt'], key: 'p' },
      close: null
    })

    const directTabs = getTabsConfig({
      modifier: 'meta',
      shortcuts: { new: 'invalid-shortcut' }
    })
    expect(directTabs.modifiers).toEqual(['meta'])
    expect(directTabs.shortcuts.new).toEqual({ modifiers: ['meta'], key: 't' })
  })

  it('formats /shortcuts menu for default and customized configurations', async () => {
    const { formatShortcutsMenu, getTabsConfig } = await import('../src/config')

    const defaultMenu = formatShortcutsMenu({
      shortcut: 'ctrl+space',
      diagnosticsShortcut: 'none',
      tabsConfig: getTabsConfig(),
      configPath: '/tmp/hal/config.yaml'
    })
    expect(defaultMenu).toContain('Ctrl+Space - Open/close Hal chat')
    expect(defaultMenu).toContain('Tabs (modifier: ctrl):')
    expect(defaultMenu).toContain('Ctrl+T - New tab')
    expect(defaultMenu).toContain('Ctrl+N - Next tab')
    expect(defaultMenu).toContain('Ctrl+P - Previous tab')
    expect(defaultMenu).toContain('Ctrl+W - Close current tab')
    expect(defaultMenu).toContain('Ctrl+1..9 - Switch to tab 1-9')
    expect(defaultMenu).toContain('Config: /tmp/hal/config.yaml')
    expect(defaultMenu).not.toContain('Diagnose last failed command')

    const customMenu = formatShortcutsMenu({
      shortcut: 'none',
      diagnosticsShortcut: 'alt+d',
      tabsConfig: getTabsConfig({
        tabs: {
          modifier: ['alt', 'cmd'],
          shortcuts: { close: 'none' }
        }
      }),
      configPath: '/tmp/custom/config.yaml'
    })
    expect(customMenu).toContain('disabled - Open/close Hal chat')
    expect(customMenu).toContain('Alt+D - Diagnose last failed command')
    expect(customMenu).toContain('Tabs (modifier: alt, cmd):')
    expect(customMenu).toContain('Alt+T / Cmd+T - New tab')
    expect(customMenu).toContain('disabled - Close current tab')
    expect(customMenu).toContain('Alt+1..9 / Cmd+1..9 - Switch to tab 1-9')

    const disabledTabsMenu = formatShortcutsMenu({
      shortcut: 'ctrl+k',
      tabsConfig: getTabsConfig({ tabs: { modifier: 'none' } })
    })
    expect(disabledTabsMenu).toContain('Ctrl+K - Open/close Hal chat')
    expect(disabledTabsMenu).toContain('Tabs (modifier: none):')
    expect(disabledTabsMenu).toContain('disabled - Switch to tab 1-9')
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

  it('manages allowed commands in settings.yaml correctly', async () => {
    const {
      addAllowedCommand,
      removeAllowedCommand,
      listAllowedCommands
    } = await import('../src/config')

    const testFile = path.join(tempDir, 'permissions-test.yaml')
    fs.writeFileSync(testFile, 'model: test\n')

    // Empty validation
    expect(addAllowedCommand('', testFile).success).toBe(false)
    expect(removeAllowedCommand('', testFile).success).toBe(false)

    // Non-existent file removal
    expect(removeAllowedCommand('ls', path.join(tempDir, 'nonexistent.yaml')).success).toBe(false)

    // List on non-existent file returns empty configured list and default tools
    const initialList = listAllowedCommands(testFile)
    expect(initialList.configured).toEqual([])
    expect(initialList.defaults.length).toBeGreaterThan(0)

    // Add first command (creates document and list)
    const add1 = addAllowedCommand('git status', testFile)
    expect(add1.success).toBe(true)
    expect(add1.commands).toContain('git status')

    // Add duplicate command
    const addDup = addAllowedCommand('git status', testFile)
    expect(addDup.success).toBe(true)
    expect(addDup.message).toContain('already in the allowed commands list')

    // Add second command to existing list
    const add2 = addAllowedCommand('docker ps', testFile)
    expect(add2.success).toBe(true)
    expect(add2.commands).toEqual(['git status', 'docker ps'])

    // List allowed commands
    const listAfterAdd = listAllowedCommands(testFile)
    expect(listAfterAdd.configured).toEqual(['git status', 'docker ps'])

    // Remove command not in list
    const removeMissing = removeAllowedCommand('nonexistent', testFile)
    expect(removeMissing.success).toBe(false)
    expect(removeMissing.message).toContain('was not found')

    // Remove valid command
    const remove1 = removeAllowedCommand('git status', testFile)
    expect(remove1.success).toBe(true)
    expect(remove1.commands).toEqual(['docker ps'])

    // Remove from file without permissions block
    const emptyFile = path.join(tempDir, 'empty.yaml')
    fs.writeFileSync(emptyFile, 'model: test\n')
    expect(removeAllowedCommand('docker ps', emptyFile).success).toBe(false)
  })

  it('manages blocked commands in settings.yaml correctly', async () => {
    const {
      addBlockedCommand,
      removeBlockedCommand,
      listBlockedCommands
    } = await import('../src/config')

    const testFile = path.join(tempDir, 'blocked-test.yaml')

    // Empty validation
    expect(addBlockedCommand('', testFile).success).toBe(false)
    expect(removeBlockedCommand('', testFile).success).toBe(false)

    // Non-existent file operations
    expect(removeBlockedCommand('rm -rf', path.join(tempDir, 'nonexistent.yaml')).success).toBe(false)
    expect(listBlockedCommands(path.join(tempDir, 'nonexistent.yaml'))).toEqual([])

    // Add first blocked command
    const add1 = addBlockedCommand('rm -rf /', testFile)
    expect(add1.success).toBe(true)
    expect(add1.commands).toContain('rm -rf /')

    // Add duplicate
    const addDup = addBlockedCommand('rm -rf /', testFile)
    expect(addDup.success).toBe(true)
    expect(addDup.message).toContain('already in the blocked commands list')

    // Add second command
    const add2 = addBlockedCommand(':(){ :|:& };:', testFile)
    expect(add2.success).toBe(true)
    expect(add2.commands).toEqual(['rm -rf /', ':(){ :|:& };:'])

    // List blocked commands
    expect(listBlockedCommands(testFile)).toEqual(['rm -rf /', ':(){ :|:& };:'])

    // Remove command not in list
    const removeMissing = removeBlockedCommand('nonexistent', testFile)
    expect(removeMissing.success).toBe(false)

    // Remove valid command
    const remove1 = removeBlockedCommand('rm -rf /', testFile)
    expect(remove1.success).toBe(true)
    expect(remove1.commands).toEqual([':(){ :|:& };:'])

    // Remove from file without blocked_commands block
    const emptyFile = path.join(tempDir, 'empty-blocked.yaml')
    fs.writeFileSync(emptyFile, 'model: test\n')
    expect(removeBlockedCommand('something', emptyFile).success).toBe(false)
  })

  it('supports allow and block subcommands via CLI', async () => {
    const { hal } = await import('./util')
    const cliTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-cli-test-'))
    const settingsFile = path.join(cliTestDir, 'settings.yaml')
    fs.writeFileSync(settingsFile, 'model: test\n')

    // hal allow --list (empty)
    const listEmpty = await hal({
      args: ['allow', '--list'],
      env: { ...process.env, HAL_CONFIG_FILE: settingsFile }
    })
    expect(listEmpty.output).toContain('No custom auto-run commands configured')

    // hal allow <cmd>
    const addAllow = await hal({
      args: ['allow', 'git status'],
      env: { ...process.env, HAL_CONFIG_FILE: settingsFile }
    })
    expect(addAllow.output).toContain('Added "git status" to the allowed commands list.')

    // hal allow --list (now contains git status)
    const listWithCmd = await hal({
      args: ['allow'],
      env: { ...process.env, HAL_CONFIG_FILE: settingsFile }
    })
    expect(listWithCmd.output).toContain('git status')

    // hal allow -r <cmd>
    const removeAllow = await hal({
      args: ['allow', '-r', 'git status'],
      env: { ...process.env, HAL_CONFIG_FILE: settingsFile }
    })
    expect(removeAllow.output).toContain('Removed "git status" from the allowed commands list.')

    // hal block --list (empty)
    const listBlockedEmpty = await hal({
      args: ['block', '--list'],
      env: { ...process.env, HAL_CONFIG_FILE: settingsFile }
    })
    expect(listBlockedEmpty.output).toContain('No blocked commands configured')

    // hal block <cmd>
    const addBlock = await hal({
      args: ['block', 'rm -rf /'],
      env: { ...process.env, HAL_CONFIG_FILE: settingsFile }
    })
    expect(addBlock.output).toContain('Added "rm -rf /" to the blocked commands list.')

    // hal block (list)
    const listBlocked = await hal({
      args: ['block'],
      env: { ...process.env, HAL_CONFIG_FILE: settingsFile }
    })
    expect(listBlocked.output).toContain('rm -rf /')

    // hal block -r <cmd>
    const removeBlock = await hal({
      args: ['block', '-r', 'rm -rf /'],
      env: { ...process.env, HAL_CONFIG_FILE: settingsFile }
    })
    expect(removeBlock.output).toContain('Removed "rm -rf /" from the blocked commands list.')
  })

  it('resolves hide_for_apps defaults, overrides, and matches foreground commands', () => {
    expect(getHiddenApps()).toEqual(['agy'])
    expect(getHiddenApps({})).toEqual(['agy'])
    expect(getHiddenApps({ hide_for_apps: [] })).toEqual([])
    expect(getHiddenApps({ hide_for_apps: null as unknown as string[] })).toEqual([])
    expect(getHiddenApps({ hide_for_apps: ['Agy', 'claude', ' agy '] })).toEqual(['agy', 'claude'])
    expect(getHiddenApps({ hideForApps: ['codex'] })).toEqual(['codex'])

    expect(matchesHiddenApp('agy', ['agy'])).toBe(true)
    expect(matchesHiddenApp('/usr/local/bin/agy --help', ['agy'])).toBe(true)
    expect(matchesHiddenApp('FOO=1 env agy .', ['agy'])).toBe(true)
    expect(matchesHiddenApp('sudo vim /etc/hosts', ['vim'])).toBe(true)
    expect(matchesHiddenApp('vim index.ts', ['agy'])).toBe(false)
    expect(matchesHiddenApp('echo agy', ['agy'])).toBe(false)
    expect(matchesHiddenApp('', ['agy'])).toBe(false)
  })

  it('resolves sessions restore config defaults and overrides', () => {
    const defaults = getSessionsConfig()
    expect(defaults.restoreApps).toBe(true)
    expect(defaults.restorePrograms).toEqual([...DEFAULT_RESTORE_PROGRAMS])
    expect(defaults.restorePrograms).toContain('agy')
    expect(defaults.restorePrograms).toContain('vim')
    expect(defaults.restorePrograms).toContain('ssh')
    expect(defaults.restoreCommands).toEqual({})
    expect(defaults.checkpointIntervalSeconds).toBe(15)
    expect(defaults.vimSessionIntervalSeconds).toBe(15)
    expect(defaults.vimRestoreSwap).toBe(true)

    expect(getSessionsConfig({ sessions: { restore_apps: false } }).restoreApps).toBe(false)
    expect(getSessionsConfig({ restoreApps: false }).restoreApps).toBe(false)
    expect(getSessionsConfig({ checkpoint_interval_seconds: 30, vim_session_interval_seconds: 0, vim_restore_swap: false })).toMatchObject({
      checkpointIntervalSeconds: 30,
      vimSessionIntervalSeconds: 0,
      vimRestoreSwap: false
    })
    expect(getSessionsConfig({ checkpointIntervalSeconds: 0, vimSessionIntervalSeconds: 20, vimRestoreSwap: false })).toMatchObject({
      checkpointIntervalSeconds: 0,
      vimSessionIntervalSeconds: 20,
      vimRestoreSwap: false
    })
    expect(getSessionsConfig({ checkpoint_interval_seconds: -5, vim_session_interval_seconds: Number.NaN })).toMatchObject({
      checkpointIntervalSeconds: 15,
      vimSessionIntervalSeconds: 15
    })

    const custom = getSessionsConfig({
      sessions: {
        restore_programs: ['Vim', 'agy', ' vim ', ''],
        restorePrograms: ['SSH'],
        restore_commands: {
          Agy: 'agy --resume',
          ignored: '   ',
          bad: 123 as unknown as string
        },
        restoreCommands: {
          vim: 'vim -R {{args}}'
        }
      }
    })
    expect(custom.restoreApps).toBe(true)
    expect(custom.restorePrograms).toEqual(['vim', 'agy', 'ssh'])
    expect(custom.restoreCommands).toEqual({
      agy: 'agy --resume',
      vim: 'vim -R {{args}}'
    })

    const disabledList = getSessionsConfig({ restore_programs: [] })
    expect(disabledList.restorePrograms).toEqual([])
  })

  it('resolves ollama host from config variants', () => {
    expect(getOllamaHost()).toBeUndefined()
    expect(getOllamaHost({})).toBeUndefined()
    expect(getOllamaHost({ ollama_host: '   ' })).toBeUndefined()
    expect(getOllamaHost({ ollama_host: 'http://192.168.236.1:11434' })).toBe('http://192.168.236.1:11434')
    expect(getOllamaHost({ ollamaHost: '192.168.236.1:11434' })).toBe('192.168.236.1:11434')
    expect(getOllamaHost({ ollama: { host: '192.168.236.1' } })).toBe('192.168.236.1')
    expect(getOllamaHost({ ollama: { base_url: 'http://192.168.236.1:11434' } })).toBe('http://192.168.236.1:11434')
    expect(getOllamaHost({ ollama: { baseUrl: 'https://ollama.example.com' } })).toBe('https://ollama.example.com')
  })

  it('resolves scroll_mode config with managed default and native option', () => {
    expect(getScrollMode()).toBe('managed')
    expect(getScrollMode({})).toBe('managed')
    expect(getScrollMode({ scroll_mode: 'native' })).toBe('native')
    expect(getScrollMode({ scrollMode: 'native' })).toBe('native')
    expect(getScrollMode({ scroll_mode: 'managed' })).toBe('managed')
    expect(getScrollMode({ scroll_mode: 'invalid' as 'managed' })).toBe('managed')
  })

  it('detects missing config sections/sub-keys, syncs non-destructively, and shows effective config', async () => {
    const syncDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-config-sync-'))
    const userConfigPath = path.join(syncDir, 'config.yaml')
    try {
      // Simulate an older user config missing newer sections (e.g. sessions) and sub-keys (e.g. personality.commentary)
      fs.writeFileSync(userConfigPath, [
        'shortcut: alt+h',
        '',
        'personality:',
        '  preset: tars',
        '  humor: 80',
        ''
      ].join('\n'))

      const missingBefore = getMissingConfigOptions(userConfigPath)
      expect(missingBefore.missingSections.map(s => s.key)).toContain('sessions')
      expect(missingBefore.missingSubKeys.map(s => `${s.section}.${s.key}`)).toContain('personality.commentary')

      // Sync appends missing commented sections and inserts missing commented sub-keys without touching user values
      const syncResult = syncConfigFile(userConfigPath)
      expect(syncResult.updated).toBe(true)
      expect(syncResult.addedSections).toContain('sessions')
      expect(syncResult.addedSubKeys).toContain('personality.commentary')

      const updatedText = fs.readFileSync(userConfigPath, 'utf-8')
      expect(updatedText).toContain('shortcut: alt+h')
      expect(updatedText).toContain('preset: tars')
      expect(updatedText).toContain('humor: 80')
      expect(updatedText).toContain('#   commentary: subtle')
      expect(updatedText).toContain('# sessions:')

      // Second sync is a no-op
      const secondSync = syncConfigFile(userConfigPath)
      expect(secondSync.updated).toBe(false)

      // Effective config merges user overrides with defaults
      const effective = getEffectiveConfig(userConfigPath)
      expect(effective.shortcut).toBe('alt+h')
      expect((effective.personality as { preset?: string, humor: number, commentary: string })).toMatchObject({
        preset: 'tars',
        humor: 80,
        commentary: 'subtle'
      })

      // CLI `hal config show` and `hal config sync`
      const showRes = await hal({ args: ['--config', syncDir, 'config', 'show'] })
      expect(showRes.output).toContain('shortcut: alt+h')
      expect(showRes.output).toContain('commentary: subtle')

      const syncCliRes = await hal({ args: ['--config', syncDir, 'config', 'sync'] })
      expect(syncCliRes.output).toContain('Config is already up to date')
    } finally {
      fs.rmSync(syncDir, { recursive: true, force: true })
    }
  })

  it('resolves chat_dialog_mode with push default and snake_case/camelCase support', async () => {
    const { getChatDialogMode } = await import('../src/config')
    expect(getChatDialogMode()).toBe('push')
    expect(getChatDialogMode({ chat_dialog_mode: 'overlap' })).toBe('overlap')
    expect(getChatDialogMode({ chatDialogMode: 'overlap' })).toBe('overlap')
    expect(getChatDialogMode({ chat_dialog_mode: 'push' })).toBe('push')
    expect(getChatDialogMode({ chat_dialog_mode: 'invalid' as never })).toBe('push')
  })
})
