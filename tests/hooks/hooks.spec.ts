import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  vi
} from 'vitest'
import * as path from 'path'
import * as os from 'os'
import * as fs from 'fs'
import { Command } from 'commander'
import {
  detectShell,
  getDefaultRcPath,
  getShellHookSnippet,
  hasExistingHook,
  addHookToContent,
  removeHookFromContent,
  handleShellHook,
  HOOK_START_MARKER,
  HOOK_END_MARKER
} from '../../src/hooks/shell'
import { registerHooksCommands } from '../../src/hooks/cli'
import { InteractionHandler } from '../../src/interaction'

describe('Shell Hooks', () => {
  const testDir = path.join(os.tmpdir(), `hal-hooks-test-${Date.now()}`)
  const originalShell = process.env.SHELL

  beforeEach(() => {
    if (!fs.existsSync(testDir)) {
      fs.mkdirSync(testDir, { recursive: true })
    }
  })

  afterEach(() => {
    if (originalShell !== undefined) {
      process.env.SHELL = originalShell
    } else {
      delete process.env.SHELL
    }
    if (fs.existsSync(testDir)) {
      fs.rmSync(testDir, { recursive: true, force: true })
    }
  })

  describe('detectShell', () => {
    it('detects shell from explicit string', () => {
      expect(detectShell('zsh')).toBe('zsh')
      expect(detectShell('/bin/zsh')).toBe('zsh')
      expect(detectShell('bash')).toBe('bash')
      expect(detectShell('/usr/local/bin/bash')).toBe('bash')
      expect(detectShell('fish')).toBe('fish')
      expect(detectShell('/opt/homebrew/bin/fish')).toBe('fish')
    })

    it('throws error for unsupported shell', () => {
      expect(() => detectShell('csh')).toThrow('Unsupported shell: "csh"')
    })

    it('detects shell from process.env.SHELL', () => {
      process.env.SHELL = '/bin/zsh'
      expect(detectShell()).toBe('zsh')

      process.env.SHELL = '/bin/bash'
      expect(detectShell()).toBe('bash')

      process.env.SHELL = '/usr/bin/fish'
      expect(detectShell()).toBe('fish')
    })

    it('falls back based on platform when SHELL is not set', () => {
      delete process.env.SHELL
      expect(detectShell(undefined, 'darwin')).toBe('zsh')
      expect(detectShell(undefined, 'linux')).toBe('bash')
    })
  })

  describe('getDefaultRcPath', () => {
    it('returns .zshrc for zsh', () => {
      expect(getDefaultRcPath('zsh')).toBe(path.join(os.homedir(), '.zshrc'))
    })

    it('returns config.fish for fish', () => {
      expect(getDefaultRcPath('fish')).toBe(path.join(os.homedir(), '.config', 'fish', 'config.fish'))
    })

    it('returns .bashrc or .bash_profile for bash', () => {
      const rc = getDefaultRcPath('bash')
      expect(rc.startsWith(os.homedir())).toBe(true)
      expect(rc.endsWith('.bashrc') || rc.endsWith('.bash_profile')).toBe(true)
    })

    it('returns .bash_profile on darwin when .bashrc does not exist', () => {
      const fakeHome = path.join(testDir, 'fakehome')
      fs.mkdirSync(fakeHome, { recursive: true })
      fs.writeFileSync(path.join(fakeHome, '.bash_profile'), 'export FOO=1\n')

      expect(getDefaultRcPath('bash', 'darwin', fakeHome)).toBe(path.join(fakeHome, '.bash_profile'))
    })
  })

  describe('getShellHookSnippet', () => {
    it('generates zsh hook snippet', () => {
      const snippet = getShellHookSnippet('zsh')
      expect(snippet).toContain(HOOK_START_MARKER)
      expect(snippet).toContain('[[ -o interactive ]]')
      expect(snippet).toContain('[[ -z "$HAL_SHELL" ]]')
      expect(snippet).toContain('command -v hal &>/dev/null')
      expect(snippet).toContain('exec hal')
      expect(snippet).toContain(HOOK_END_MARKER)
    })

    it('generates bash hook snippet', () => {
      const snippet = getShellHookSnippet('bash')
      expect(snippet).toContain(HOOK_START_MARKER)
      expect(snippet).toContain('[[ $- == *i* ]]')
      expect(snippet).toContain('[[ -z "$HAL_SHELL" ]]')
      expect(snippet).toContain('exec hal')
      expect(snippet).toContain(HOOK_END_MARKER)
    })

    it('generates fish hook snippet', () => {
      const snippet = getShellHookSnippet('fish')
      expect(snippet).toContain(HOOK_START_MARKER)
      expect(snippet).toContain('status is-interactive')
      expect(snippet).toContain('test -z "$HAL_SHELL"')
      expect(snippet).toContain('type -q hal')
      expect(snippet).toContain('exec hal')
      expect(snippet).toContain(HOOK_END_MARKER)
    })
  })

  describe('hasExistingHook', () => {
    it('returns true if markers are present', () => {
      expect(hasExistingHook(`echo hi\n${HOOK_START_MARKER}\nexec hal\n${HOOK_END_MARKER}`)).toBe(true)
    })

    it('returns true for unmarked hook with HAL_SHELL and exec hal', () => {
      const unmarked = 'if [[ -z "$HAL_SHELL" ]]; then\n  exec hal\nfi'
      expect(hasExistingHook(unmarked)).toBe(true)
    })

    it('returns false when no hook is present', () => {
      expect(hasExistingHook('alias ll="ls -la"\nexport FOO=bar')).toBe(false)
    })
  })

  describe('addHookToContent & removeHookFromContent', () => {
    it('adds hook to empty content', () => {
      const snippet = getShellHookSnippet('zsh')
      const result = addHookToContent('', snippet)
      expect(result).toBe(`${snippet}\n`)
    })

    it('adds hook to existing content at top by default', () => {
      const snippet = getShellHookSnippet('zsh')
      const result = addHookToContent('alias vi=vim', snippet)
      expect(result).toBe(`${snippet}\n\nalias vi=vim\n`)
    })

    it('adds hook after shebang line when adding to top', () => {
      const snippet = getShellHookSnippet('zsh')
      const result = addHookToContent('#!/bin/zsh\nalias vi=vim', snippet)
      expect(result).toBe(`#!/bin/zsh\n\n${snippet}\n\nalias vi=vim\n`)
    })

    it('adds hook to bottom when position is bottom', () => {
      const snippet = getShellHookSnippet('zsh')
      const result = addHookToContent('alias vi=vim', snippet, 'bottom')
      expect(result).toBe(`alias vi=vim\n\n${snippet}\n`)
    })

    it('removes marked hook cleanly from content', () => {
      const snippet = getShellHookSnippet('zsh')
      const initial = `export PATH=/bin\n\n${snippet}\nalias gs="git status"`
      const cleaned = removeHookFromContent(initial)
      expect(cleaned).toContain('export PATH=/bin')
      expect(cleaned).toContain('alias gs="git status"')
      expect(cleaned).not.toContain(HOOK_START_MARKER)
      expect(cleaned).not.toContain('exec hal')
    })

    it('removes unmarked zsh hook', () => {
      const unmarked = 'export A=1\n\nif [[ -o interactive ]] && [[ -z "$HAL_SHELL" ]] && command -v hal &>/dev/null; then\n  exec hal\nfi\n\nexport B=2'
      const cleaned = removeHookFromContent(unmarked)
      expect(cleaned).toContain('export A=1')
      expect(cleaned).toContain('export B=2')
      expect(cleaned).not.toContain('exec hal')
    })

    it('removes unmarked bash hook', () => {
      const unmarked = 'export A=1\n\nif [[ $- == *i* ]] && [[ -z "$HAL_SHELL" ]] && command -v hal &>/dev/null; then\n  exec hal\nfi\n\nexport B=2'
      const cleaned = removeHookFromContent(unmarked)
      expect(cleaned).toContain('export A=1')
      expect(cleaned).toContain('export B=2')
      expect(cleaned).not.toContain('exec hal')
    })

    it('returns unmodified content if hook is not present', () => {
      const plain = 'export PATH=/bin\n'
      expect(removeHookFromContent(plain)).toBe(plain)
    })
  })

  describe('handleShellHook', () => {
    it('installs hook into rc file when confirmed by user', async () => {
      const rcFile = path.join(testDir, '.zshrc')
      fs.writeFileSync(rcFile, 'export FOO=1\n')

      const mockInteraction: InteractionHandler = {
        ask: vi.fn(),
        confirm: vi.fn().mockResolvedValue(true),
        write: vi.fn(),
        writeLine: vi.fn(),
        close: vi.fn()
      }

      await handleShellHook({ rc: rcFile, shell: 'zsh' }, mockInteraction)

      expect(mockInteraction.confirm).toHaveBeenCalledWith(
        expect.stringContaining('Add Hal shell hook to'),
        true
      )
      expect(mockInteraction.close).toHaveBeenCalled()

      const content = fs.readFileSync(rcFile, 'utf-8')
      expect(content.startsWith(HOOK_START_MARKER)).toBe(true)
      expect(content).toContain('export FOO=1')
      expect(content).toContain('exec hal')
    })

    it('appends hook to bottom when bottom: true is passed', async () => {
      const rcFile = path.join(testDir, '.zshrc')
      fs.writeFileSync(rcFile, 'export FOO=1\n')

      await handleShellHook({ rc: rcFile, shell: 'zsh', yes: true, bottom: true })

      const content = fs.readFileSync(rcFile, 'utf-8')
      expect(content.startsWith('export FOO=1')).toBe(true)
      expect(content.endsWith(`${HOOK_END_MARKER}\n`)).toBe(true)
    })

    it('aborts installation when user rejects confirmation', async () => {
      const rcFile = path.join(testDir, '.zshrc')
      fs.writeFileSync(rcFile, 'export FOO=1\n')

      const mockInteraction: InteractionHandler = {
        ask: vi.fn(),
        confirm: vi.fn().mockResolvedValue(false),
        write: vi.fn(),
        writeLine: vi.fn(),
        close: vi.fn()
      }

      await handleShellHook({ rc: rcFile, shell: 'zsh' }, mockInteraction)

      expect(mockInteraction.confirm).toHaveBeenCalled()
      const content = fs.readFileSync(rcFile, 'utf-8')
      expect(content).toBe('export FOO=1\n')
    })

    it('skips confirmation prompt when yes: true is passed', async () => {
      const rcFile = path.join(testDir, '.zshrc')

      const mockInteraction: InteractionHandler = {
        ask: vi.fn(),
        confirm: vi.fn(),
        write: vi.fn(),
        writeLine: vi.fn(),
        close: vi.fn()
      }

      await handleShellHook({ rc: rcFile, shell: 'zsh', yes: true }, mockInteraction)

      expect(mockInteraction.confirm).not.toHaveBeenCalled()
      const content = fs.readFileSync(rcFile, 'utf-8')
      expect(content).toContain(HOOK_START_MARKER)
    })

    it('creates parent directory if rc path directory does not exist', async () => {
      const rcFile = path.join(testDir, 'subdir', '.zshrc')

      await handleShellHook({ rc: rcFile, shell: 'zsh', yes: true })

      expect(fs.existsSync(rcFile)).toBe(true)
      const content = fs.readFileSync(rcFile, 'utf-8')
      expect(content).toContain(HOOK_START_MARKER)
    })

    it('reports already present if hook is already in rc file', async () => {
      const rcFile = path.join(testDir, '.zshrc')
      fs.writeFileSync(rcFile, `${HOOK_START_MARKER}\nexec hal\n${HOOK_END_MARKER}\n`)

      const mockInteraction: InteractionHandler = {
        ask: vi.fn(),
        confirm: vi.fn(),
        write: vi.fn(),
        writeLine: vi.fn(),
        close: vi.fn()
      }

      await handleShellHook({ rc: rcFile, shell: 'zsh', yes: true }, mockInteraction)

      expect(mockInteraction.confirm).not.toHaveBeenCalled()
    })

    it('removes hook when remove: true and user confirms', async () => {
      const rcFile = path.join(testDir, '.zshrc')
      fs.writeFileSync(rcFile, `export PATH=/bin\n\n${HOOK_START_MARKER}\nexec hal\n${HOOK_END_MARKER}\n`)

      const mockInteraction: InteractionHandler = {
        ask: vi.fn(),
        confirm: vi.fn().mockResolvedValue(true),
        write: vi.fn(),
        writeLine: vi.fn(),
        close: vi.fn()
      }

      await handleShellHook({ rc: rcFile, shell: 'zsh', remove: true }, mockInteraction)

      expect(mockInteraction.confirm).toHaveBeenCalledWith(
        expect.stringContaining('Remove Hal shell hook from'),
        true
      )
      const content = fs.readFileSync(rcFile, 'utf-8')
      expect(content).not.toContain(HOOK_START_MARKER)
      expect(content).toContain('export PATH=/bin')
    })

    it('aborts removal when user declines prompt', async () => {
      const rcFile = path.join(testDir, '.zshrc')
      const initial = `export PATH=/bin\n\n${HOOK_START_MARKER}\nexec hal\n${HOOK_END_MARKER}\n`
      fs.writeFileSync(rcFile, initial)

      const mockInteraction: InteractionHandler = {
        ask: vi.fn(),
        confirm: vi.fn().mockResolvedValue(false),
        write: vi.fn(),
        writeLine: vi.fn(),
        close: vi.fn()
      }

      await handleShellHook({ rc: rcFile, shell: 'zsh', remove: true }, mockInteraction)

      const content = fs.readFileSync(rcFile, 'utf-8')
      expect(content).toBe(initial)
    })

    it('reports not installed when remove: true and hook does not exist', async () => {
      const rcFile = path.join(testDir, '.zshrc')
      fs.writeFileSync(rcFile, 'alias gs="git status"\n')

      const mockInteraction: InteractionHandler = {
        ask: vi.fn(),
        confirm: vi.fn(),
        write: vi.fn(),
        writeLine: vi.fn(),
        close: vi.fn()
      }

      await handleShellHook({ rc: rcFile, shell: 'zsh', remove: true }, mockInteraction)

      expect(mockInteraction.confirm).not.toHaveBeenCalled()
    })
  })

  describe('registerHooksCommands', () => {
    it('registers hooks and shell subcommand on commander', async () => {
      const program = new Command()
      const hooksCmd = registerHooksCommands(program)

      expect(hooksCmd.name()).toBe('hooks')
      const shellSub = hooksCmd.commands.find((c) => c.name() === 'shell')
      expect(shellSub).toBeDefined()
    })

    it('executes commander action callback with options', async () => {
      const rcFile = path.join(testDir, '.commander_test_rc')
      const program = new Command()
      registerHooksCommands(program)

      await program.parseAsync(['node', 'hal', 'hooks', 'shell', '--rc', rcFile, '--shell', 'zsh', '-y'])

      expect(fs.existsSync(rcFile)).toBe(true)
      const content = fs.readFileSync(rcFile, 'utf-8')
      expect(content).toContain(HOOK_START_MARKER)
    })

    it('executes commander action callback with --bottom option', async () => {
      const rcFile = path.join(testDir, '.commander_test_rc_bottom')
      fs.writeFileSync(rcFile, 'export BAR=1\n')
      const program = new Command()
      registerHooksCommands(program)

      await program.parseAsync(['node', 'hal', 'hooks', 'shell', '--rc', rcFile, '--shell', 'zsh', '-y', '--bottom'])

      const content = fs.readFileSync(rcFile, 'utf-8')
      expect(content.startsWith('export BAR=1')).toBe(true)
      expect(content).toContain(HOOK_START_MARKER)
    })
  })
})
