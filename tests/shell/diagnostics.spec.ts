import {
  test,
  expect
} from 'vitest'

import { spawnSync } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import stripAnsi from 'strip-ansi'

import {
  spawnHal
} from '../util'
import {
  getDiagnosticsConfig,
  DiagnosticsConfig
} from '../../src/config'
import { Brain } from '../../src/brain'
import { MockChatModel } from '../../src/llm/mock-llm'

test('getDiagnosticsConfig returns default and resolved options', () => {
  const def = getDiagnosticsConfig()
  expect(def.enabled).toBe(true)
  expect(def.autoDiagnose).toBe(true)
  expect(def.shortcut).toBe('none')

  const custom: DiagnosticsConfig = {
    enabled: false,
    auto_diagnose: false,
    shortcut: 'alt+d'
  }
  const resolved = getDiagnosticsConfig(custom)
  expect(resolved.enabled).toBe(false)
  expect(resolved.autoDiagnose).toBe(false)
  expect(resolved.shortcut).toBe('alt+d')
})

test('Brain.diagnose generates failure diagnostic prompt', async () => {
  process.env.MODEL = 'mock/default'
  MockChatModel.resetRules()
  MockChatModel.addRule(
    'cat /nonexistent',
    'The file does not exist.\n```bash\ntouch /nonexistent\n```'
  )

  const brain = new Brain()
  const responses: string[] = []

  try {
    const stream = brain.diagnose({
      command: 'cat /nonexistent',
      output: 'cat: /nonexistent: No such file or directory',
      exitCode: 1,
      cwd: '/tmp'
    })

    for await (const res of stream) {
      responses.push(JSON.stringify(res))
    }

    expect(responses.some(r => r.includes('The file does not exist') || r.includes('touch /nonexistent'))).toBe(true)
  } finally {
    delete process.env.MODEL
    MockChatModel.resetRules()
    brain.close()
  }
})

test('hal shell automatically indicates fix in status bar on failure and accepts via Tab', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-diag-auto-status-'))
    let output = ''
    let step = 0

    const timeout = setTimeout(() => {
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      reject(new Error(`Test timed out at step ${step}. Output:\n${output}`))
    }, 15000)

    const mockRules = [
      {
        match: 'auto_fail_test_dir',
        response: 'Create directory\n```bash\nmkdir -p /tmp/auto_fail_test_dir\n```'
      }
    ]

    const proc = spawnHal(['--config', tmpConfigDir], {
      cols: 120,
      env: {
        SHELL: 'bash',
        MODEL: 'mock/default',
        HAL_MOCK_RULES: JSON.stringify(mockRules)
      }
    })

    proc.onData((data) => {
      output += data

      if (step === 0 && (output.includes('Starting Hal Shell') || output.includes('Watching') || output.includes('Listening') || output.includes('Idle'))) {
        step = 1
        setTimeout(() => {
          // Run failing command
          proc.write('ls /tmp/auto_fail_test_dir\r')
        }, 100)
      }

      // Hal should update status bar with Fix and accept prompt
      if (step === 1 && output.includes('Fix:') && output.includes('Tab to autocomplete')) {
        step = 2
        setTimeout(() => {
          // Send Tab to autocomplete fix and Enter to run
          proc.write('\t\r')
        }, 100)
      }

      // Hal should have executed the fix command
      if (step === 2 && output.includes('mkdir -p /tmp/auto_fail_test_dir')) {
        step = 3
        clearTimeout(timeout)
        proc.onExit(() => {
          fs.rmSync(tmpConfigDir, { recursive: true, force: true })
          resolve()
        })
        proc.kill()
      }
    })
  })
}, 20000)

test('hal shell automatically diagnoses misspelled command and executes fix via Tab', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-diag-typo-'))
    let output = ''
    let step = 0

    const timeout = setTimeout(() => {
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      reject(new Error(`Test timed out at step ${step}. Output:\n${output}`))
    }, 15000)

    const proc = spawnHal(['--config', tmpConfigDir], {
      env: {
        SHELL: 'bash'
      }
    })

    proc.onData((data) => {
      output += data

      if (step === 0 && (output.includes('Starting Hal Shell') || output.includes('Watching') || output.includes('Listening') || output.includes('Idle'))) {
        step = 1
        setTimeout(() => {
          // Run misspelled command: gti --version
          proc.write('gti --version\r')
        }, 100)
      }

      // Step 1: Status bar indicates Fix: git --version • Tab to autocomplete
      if (step === 1 && (output.includes('Fix: git --version') || output.includes('Tab to autocomplete'))) {
        step = 2
        setTimeout(() => {
          // Press Tab to autocomplete and Enter to execute the corrected command
          proc.write('\t\r')
        }, 150)
      }

      // Step 2: The corrected git command was executed and git version output appears
      if (step === 2 && (output.includes('git version') || output.includes('git --version'))) {
        step = 3
        clearTimeout(timeout)
        proc.onExit(() => {
          fs.rmSync(tmpConfigDir, { recursive: true, force: true })
          resolve()
        })
        proc.kill()
      }
    })
  })
}, 20000)

test('hal shell diagnoses failed command via "?" manual query', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-diag-query-'))
    const settingsFile = path.join(tmpConfigDir, 'settings.yaml')
    // Temporarily disable auto_diagnose to test manual trigger
    fs.writeFileSync(settingsFile, 'diagnostics:\n  enabled: true\n  auto_diagnose: false\n')

    let output = ''
    let step = 0

    const timeout = setTimeout(() => {
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      reject(new Error(`Test timed out at step ${step}. Output:\n${output}`))
    }, 15000)

    const mockRules = [
      {
        match: 'missing_hal_test',
        response: 'Missing file detected.\n```bash\necho fixed\n```'
      }
    ]

    const proc = spawnHal(['--config', tmpConfigDir], {
      cols: 120,
      env: {
        SHELL: 'bash',
        MODEL: 'mock/default',
        HAL_MOCK_RULES: JSON.stringify(mockRules)
      }
    })

    proc.onData((data) => {
      output += data

      if (step === 0 && (output.includes('Starting Hal Shell') || output.includes('Watching') || output.includes('Listening') || output.includes('Idle'))) {
        step = 1
        setTimeout(() => {
          proc.write('ls /tmp/missing_hal_test_dir\r')
        }, 100)
      }

      if (step === 1 && output.includes('missing_hal_test_dir')) {
        step = 2
        setTimeout(() => {
          proc.write('\x00')
          setTimeout(() => {
            proc.write('?\r')
          }, 80)
        }, 200)
      }

      if (step === 2 && (output.includes('Diagnosing failure for:') || output.includes('Missing file detected') || output.includes('echo fixed'))) {
        step = 3
        clearTimeout(timeout)
        proc.onExit(() => {
          fs.rmSync(tmpConfigDir, { recursive: true, force: true })
          resolve()
        })
        proc.kill()
      }
    })
  })
}, 20000)

test('hal shell accepts fix and pushes command to shell prompt via Tab', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-diag-tab-'))
    let output = ''
    let step = 0

    const timeout = setTimeout(() => {
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      reject(new Error(`Test timed out at step ${step}. Output:\n${output}`))
    }, 15000)

    const proc = spawnHal(['--config', tmpConfigDir], {
      env: {
        SHELL: 'bash'
      }
    })

    proc.onData((data) => {
      output += data

      if (step === 0 && (output.includes('Starting Hal Shell') || output.includes('Watching') || output.includes('Listening') || output.includes('Idle'))) {
        step = 1
        setTimeout(() => {
          proc.write('gti status\r')
        }, 100)
      }

      if (step === 1 && (output.includes('Fix: git status') || output.includes('Tab to autocomplete'))) {
        step = 2
        setTimeout(() => {
          // Press Tab to push the command to the shell prompt
          proc.write('\t')
        }, 150)
      }

      // Step 2: The command git status should appear in the shell line
      if (step === 2 && output.includes('git status')) {
        step = 3
        clearTimeout(timeout)
        proc.onExit(() => {
          fs.rmSync(tmpConfigDir, { recursive: true, force: true })
          resolve()
        })
        proc.kill()
      }
    })
  })
}, 20000)

test('hal shell accepts fix via Tab and runs it with Enter, returning spinner to Idle', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-diag-tab-enter-'))
    let output = ''
    let step = 0

    const timeout = setTimeout(() => {
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      reject(new Error(`Test timed out at step ${step}. Output:\n${output}`))
    }, 15000)

    const proc = spawnHal(['--config', tmpConfigDir], {
      env: {
        SHELL: 'bash'
      }
    })

    proc.onData((data) => {
      output += data

      if (step === 0 && (output.includes('Starting Hal Shell') || output.includes('Watching') || output.includes('Listening') || output.includes('Idle'))) {
        step = 1
        setTimeout(() => {
          proc.write('fnid src\r')
        }, 100)
      }

      if (step === 1 && (output.includes('Fix: find src') || output.includes('Tab to autocomplete'))) {
        step = 2
        setTimeout(() => {
          proc.write('\t')
          setTimeout(() => {
            proc.write('\r')
            step = 3
          }, 150)
        }, 150)
      }

      if (step === 3 && output.includes('Running \'find src\'')) {
        const afterRunning = output.slice(output.lastIndexOf('Running \'find src\''))
        if (afterRunning.includes('Idle') || afterRunning.includes('Listening') || afterRunning.includes('to chat')) {
          step = 4
          clearTimeout(timeout)
          proc.onExit(() => {
            fs.rmSync(tmpConfigDir, { recursive: true, force: true })
            resolve()
          })
          proc.kill()
        }
      }
    })
  })
}, 20000)

test('hal shell resets status to Idle on user Enter after failed command', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-diag-fail-idle-'))
    let output = ''
    let step = 0

    const timeout = setTimeout(() => {
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      reject(new Error(`Test timed out at step ${step}. Output:\n${output}`))
    }, 15000)

    const proc = spawnHal(['--config', tmpConfigDir], {
      env: {
        SHELL: 'bash'
      }
    })

    proc.onData((data) => {
      output += data

      if (step === 0 && (output.includes('Starting Hal Shell') || output.includes('Watching') || output.includes('Listening') || output.includes('Idle'))) {
        step = 1
        setTimeout(() => {
          proc.write('false\r')
        }, 100)
      }

      if (step === 1 && (output.includes('Diagnosing failure') || output.includes('Failed') || output.includes('Fix:'))) {
        step = 2
        setTimeout(() => {
          // Press Enter on the empty prompt to clear failure and return to Idle
          proc.write('\r')
        }, 150)
      }

      if (step === 2) {
        const afterStep2 = output.slice(output.lastIndexOf('false'))
        if (afterStep2.includes('Idle') || afterStep2.includes('Listening') || afterStep2.includes('to chat')) {
          step = 3
          clearTimeout(timeout)
          proc.onExit(() => {
            fs.rmSync(tmpConfigDir, { recursive: true, force: true })
            resolve()
          })
          proc.kill()
        }
      }
    })
  })
}, 20000)

test('hal shell diagnoses execution failure like permission denied and suggests sudo', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-diag-exec-sudo-'))
    const unreadableTarget = fs.existsSync('/etc/shadow')
      ? '/etc/shadow'
      : (fs.existsSync('/etc/master.passwd') ? '/etc/master.passwd' : path.join(tmpConfigDir, 'unreadable'))
    if (!fs.existsSync(unreadableTarget)) {
      fs.writeFileSync(unreadableTarget, 'secret', { mode: 0o000 })
    }
    let output = ''
    let step = 0

    const timeout = setTimeout(() => {
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      reject(new Error(`Test timed out at step ${step}. Output:\n${output}`))
    }, 15000)

    const proc = spawnHal(['--config', tmpConfigDir], {
      env: {
        SHELL: 'bash'
      }
    })

    proc.onData((data) => {
      output += data

      if (step === 0 && (output.includes('Starting Hal Shell') || output.includes('Watching') || output.includes('Listening') || output.includes('Idle'))) {
        step = 1
        setTimeout(() => {
          proc.write(`cat ${unreadableTarget}\r`)
        }, 100)
      }

      const cleanOutput = stripAnsi(output)
      if (step === 1 && (cleanOutput.includes(`Fix: sudo cat ${unreadableTarget}`) || cleanOutput.includes(`sudo cat ${unreadableTarget} • Tab to autocomplete`))) {
        step = 2
        clearTimeout(timeout)
        proc.onExit(() => {
          fs.rmSync(tmpConfigDir, { recursive: true, force: true })
          resolve()
        })
        proc.kill()
      }
    })
  })
}, 20000)

test('hal shell normalizes Kitty escape sequences for Ctrl+C into standard SIGINT', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-diag-kitty-'))
    let output = ''
    let step = 0

    const timeout = setTimeout(() => {
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      reject(new Error(`Test timed out at step ${step}. Output:\n${output}`))
    }, 15000)

    const proc = spawnHal(['--config', tmpConfigDir], {
      env: {
        SHELL: 'bash'
      }
    })

    proc.onData((data) => {
      output += data

      if (step === 0 && (output.includes('Starting Hal Shell') || output.includes('Watching') || output.includes('Listening') || output.includes('Idle'))) {
        step = 1
        setTimeout(() => {
          // Write partial command
          proc.write('sleep 10')
          // Send Kitty Ctrl+C escape sequence: \x1b[99;5u
          setTimeout(() => {
            proc.write('\x1b[99;5u')
          }, 100)
        }, 100)
      }

      // Step 1: After Kitty Ctrl+C, it shouldn't print "99;5u" or "9;5u", but cancel line
      if (step === 1 && !output.includes('99;5u') && !output.includes('9;5u')) {
        setTimeout(() => {
          step = 2
          clearTimeout(timeout)
          proc.onExit(() => {
            fs.rmSync(tmpConfigDir, { recursive: true, force: true })
            resolve()
          })
          proc.kill()
        }, 300)
      }
    })
  })
}, 20000)

const zshPath = (() => {
  try {
    const res = spawnSync('which', ['zsh'], { encoding: 'utf8' })
    if (res.status === 0 && res.stdout.trim()) {
      return res.stdout.trim()
    }
  } catch {
    // ignore
  }
  return fs.existsSync('/bin/zsh') ? '/bin/zsh' : null
})()

test.runIf(!!zshPath)('hal shell running zsh does not display integration hook and detects failures', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-zsh-diag-'))
    let output = ''
    let step = 0

    const timeout = setTimeout(() => {
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      reject(new Error(`Test timed out at step ${step}. Output:\n${output}`))
    }, 15000)

    const proc = spawnHal(['--config', tmpConfigDir], {
      env: {
        SHELL: zshPath!,
        skip_global_compinit: '1'
      }
    })

    proc.onData((data) => {
      output += data

      if (step === 0 && (output.includes('Starting Hal Shell') || output.includes('Watching') || output.includes('Listening') || output.includes('Idle'))) {
        step = 1
        expect(output.includes('autoload -Uz add-zsh-hook')).toBe(false)
        expect(output.includes('__hal_precmd')).toBe(false)

        setTimeout(() => {
          proc.write('gti status\r')
        }, 150)
      }

      if (step === 1 && (output.includes('Fix: git status') || output.includes('Tab to autocomplete'))) {
        step = 2
        expect(output.includes('autoload -Uz add-zsh-hook')).toBe(false)
        expect(output.includes('__hal_precmd')).toBe(false)
        clearTimeout(timeout)
        proc.onExit(() => {
          fs.rmSync(tmpConfigDir, { recursive: true, force: true })
          resolve()
        })
        proc.kill()
      }
    })
  })
}, 20000)

test.runIf(!!zshPath)('hal shell running zsh configures noglob alias so question marks do not trigger glob errors', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-zsh-noglob-'))
    let output = ''
    let step = 0

    const timeout = setTimeout(() => {
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      reject(new Error(`Test timed out at step ${step}. Output:\n${output}`))
    }, 15000)

    const proc = spawnHal(['--config', tmpConfigDir], {
      env: {
        SHELL: zshPath!,
        skip_global_compinit: '1'
      }
    })

    proc.onData((data) => {
      output += data

      if (step === 0 && (output.includes('Starting Hal Shell') || output.includes('Watching') || output.includes('Listening') || output.includes('Idle'))) {
        step = 1
        setTimeout(() => {
          proc.write('alias hal\r')
        }, 150)
      }

      if (step === 1 && output.includes('noglob hal')) {
        step = 2
        expect(output.includes('no matches found')).toBe(false)
        clearTimeout(timeout)
        proc.onExit(() => {
          fs.rmSync(tmpConfigDir, { recursive: true, force: true })
          resolve()
        })
        proc.kill()
      }
    })
  })
}, 20000)
