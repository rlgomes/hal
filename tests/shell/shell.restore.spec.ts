import {
  test,
  expect
} from 'vitest'

import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import stripAnsi from 'strip-ansi'

import {
  exitShellGracefully,
  spawnHal,
  TEST_TIMEOUT
} from '../util'
import { isPasswordPromptText } from '../../src/security'

test('hal status bar and chat overlay work over alternate-screen CLI apps (e.g. vim/agy)', async () => {
  const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-tui-'))
  const tuiScript = path.join(tmpConfigDir, 'fake-tui.mjs')

  fs.writeFileSync(
    tuiScript,
    [
      "process.stdout.write('\\x1b[?1049h\\x1b[2J\\x1b[HFAKE_TUI_APP_LINE_1\\x1b[22;1HFAKE_TUI_APP_ROW_22')",
      'process.stdin.setRawMode?.(true)',
      'process.stdin.resume()',
      "process.stdin.on('data', (d) => {",
      "  if (d.toString().includes('q')) {",
      "    process.stdout.write('\\x1b[?1049l')",
      '    process.exit(0)',
      '  }',
      '})'
    ].join('\n')
  )

  return new Promise<void>((resolve, reject) => {
    let output = ''
    let launchedTui = false
    let openedOverlay = false
    let sentQuestion = false
    let closedOverlay = false
    let completed = false

    const timeout = setTimeout(() => {
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      reject(new Error('Test timed out. Output:\n' + stripAnsi(output)))
    }, Math.max(1000, TEST_TIMEOUT - 1000))

    const proc = spawnHal(['--config', tmpConfigDir], {
      rows: 24,
      cols: 80,
      env: {
        SHELL: 'bash',
        MODEL: 'mock/default',
        MOCK_LLM: 'true',
        HAL_MOCK_RULES: JSON.stringify([
          {
            match: 'help with tui',
            response: 'Hal answered right over the TUI app.',
            once: true
          }
        ]),
        PATH: `${path.resolve(__dirname, '../../node_modules/.bin')}:${process.env.PATH}`
      }
    })

    proc.onData(data => {
      output += data
      const cleanOutput = stripAnsi(output)

      if (!launchedTui && cleanOutput.includes('to chat')) {
        launchedTui = true
        setTimeout(() => {
          proc.write(`node ${tuiScript}\r`)
        }, 50)
      }

      if (launchedTui && !openedOverlay && cleanOutput.includes('FAKE_TUI_APP_LINE_1')) {
        openedOverlay = true
        setTimeout(() => {
          proc.write('\x00')
        }, 100)
      }

      if (openedOverlay && !sentQuestion && cleanOutput.includes('Ask')) {
        sentQuestion = true
        setTimeout(() => {
          proc.write('help with tui\r')
        }, 50)
      }

      if (sentQuestion && !closedOverlay && cleanOutput.includes('Hal answered right over the TUI app.')) {
        closedOverlay = true
        output = ''
        setTimeout(() => {
          proc.write('\x1b')
        }, 50)
      }

      if (closedOverlay && !completed && (stripAnsi(output).includes('FAKE_TUI_APP_LINE_1') || stripAnsi(output).includes('FAKE_TUI_APP_ROW_'))) {
        completed = true
        clearTimeout(timeout)
        proc.write('q')
        setTimeout(() => {
          exitShellGracefully(proc, () => {
            fs.rmSync(tmpConfigDir, { recursive: true, force: true })
            resolve()
          })
        }, 50)
      }
    })
  })
}, TEST_TIMEOUT)

test('hal keeps running a prompt after Escape, responds in the status line, and keeps history in the dialog', async () => {
  const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-bg-prompt-'))

  return new Promise<void>((resolve, reject) => {
    let output = ''
    let openedPrompt = false
    let submittedQuery = false
    let escapedWhileThinking = false
    let sawMinimizedThinking = false
    let sawStatusResponse = false
    let reopenedDialog = false
    let completed = false

    const timeout = setTimeout(() => {
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      reject(new Error('Test timed out. Output:\n' + stripAnsi(output)))
    }, Math.max(1000, TEST_TIMEOUT - 1000))

    const proc = spawnHal(['--config', tmpConfigDir], {
      rows: 24,
      cols: 80,
      env: {
        SHELL: 'bash',
        MODEL: 'mock/default',
        MOCK_LLM: 'true',
        HAL_MOCK_RULES: JSON.stringify([
          {
            match: 'are there other sessions running',
            response: 'There are 2 other Hal sessions active.',
            delayMs: 300,
            once: true
          }
        ]),
        PATH: `${path.resolve(__dirname, '../../node_modules/.bin')}:${process.env.PATH}`
      }
    })

    proc.onData(data => {
      output += data
      const cleanOutput = stripAnsi(output)

      if (!openedPrompt && cleanOutput.includes('to chat')) {
        openedPrompt = true
        setTimeout(() => {
          proc.write('\x00')
        }, 50)
      }

      if (openedPrompt && !submittedQuery && cleanOutput.includes('Ask')) {
        submittedQuery = true
        setTimeout(() => {
          proc.write('are there other sessions running ?\r')
        }, 50)
      }

      if (submittedQuery && !escapedWhileThinking && cleanOutput.includes('you › are there other sessions running ?')) {
        escapedWhileThinking = true
        output = ''
        setTimeout(() => {
          proc.write('\x1b')
        }, 30)
      }

      if (escapedWhileThinking && !sawMinimizedThinking && stripAnsi(output).includes('Thinking')) {
        sawMinimizedThinking = true
        expect(stripAnsi(output)).not.toContain('to chat')
      }

      if (escapedWhileThinking && !sawStatusResponse && cleanOutput.includes('There are 2 other Hal sessions active.') && cleanOutput.includes('Watching')) {
        sawStatusResponse = true
        expect(cleanOutput).not.toContain('Ask ⦿')
        output = ''
        setTimeout(() => {
          proc.write('\x00')
          reopenedDialog = true
        }, 50)
      }

      if (reopenedDialog && !completed && cleanOutput.includes('Ask ⦿') && cleanOutput.includes('There are 2 other Hal sessions active.')) {
        completed = true
        clearTimeout(timeout)
        try {
          expect(sawMinimizedThinking).toBe(true)
          expect(sawStatusResponse).toBe(true)
          expect(stripAnsi(output)).toContain('Ask ⦿')
          expect(stripAnsi(output)).toContain('you › are there other sessions running ?')
          exitShellGracefully(proc, () => {
            fs.rmSync(tmpConfigDir, { recursive: true, force: true })
            resolve()
          })
        } catch (err) {
          exitShellGracefully(proc, () => {
            fs.rmSync(tmpConfigDir, { recursive: true, force: true })
            reject(err)
          })
        }
      }
    })
  })
}, TEST_TIMEOUT)

test('hal hides status bar and passes shortcut through for configured hide_for_apps and restores on exit', async () => {
  const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-hide-app-'))
  const binDir = path.join(tmpConfigDir, 'bin')
  const fakeAgyPath = path.join(binDir, 'fake-agy')

  fs.mkdirSync(binDir, { recursive: true })
  fs.writeFileSync(
    path.join(tmpConfigDir, 'config.yaml'),
    'shortcut: ctrl+space\nhide_for_apps:\n  - fake-agy\n'
  )
  fs.writeFileSync(
    fakeAgyPath,
    [
      '#!/usr/bin/env node',
      "process.stdout.write('\\x1b[?1049h\\x1b[2J\\x1b[HFAKE_AGY_ACTIVE\\r\\n')",
      'process.stdin.setRawMode?.(true)',
      'process.stdin.resume()',
      "process.stdin.on('data', (d) => {",
      '  const s = d.toString()',
      "  if (s.includes('\\x00')) process.stdout.write('FAKE_AGY_GOT_CTRL_SPACE\\r\\n')",
      "  if (s.includes('q')) {",
      "    process.stdout.write('\\x1b[?1049l')",
      '    process.exit(0)',
      '  }',
      '})'
    ].join('\n'),
    { mode: 0o755 }
  )

  return new Promise<void>((resolve, reject) => {
    let output = ''
    let launched = false
    let sentShortcut = false
    let sentQuit = false
    let completed = false

    const timeout = setTimeout(() => {
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      reject(new Error('Test timed out. Output:\n' + stripAnsi(output)))
    }, Math.max(1000, TEST_TIMEOUT - 1000))

    const proc = spawnHal(['--config', tmpConfigDir], {
      rows: 24,
      cols: 80,
      env: {
        SHELL: 'bash',
        MODEL: 'mock/default',
        MOCK_LLM: 'true',
        PATH: `${binDir}:${path.resolve(__dirname, '../../node_modules/.bin')}:${process.env.PATH}`
      }
    })

    proc.onData(data => {
      output += data
      const cleanOutput = stripAnsi(output)

      if (!launched && cleanOutput.includes('to chat')) {
        launched = true
        setTimeout(() => {
          proc.write('fake-agy\r')
        }, 50)
      }

      if (launched && !sentShortcut && cleanOutput.includes('FAKE_AGY_ACTIVE')) {
        sentShortcut = true
        output = ''
        setTimeout(() => {
          proc.write('\x00')
        }, 50)
      }

      if (sentShortcut && !sentQuit && stripAnsi(output).includes('FAKE_AGY_GOT_CTRL_SPACE')) {
        sentQuit = true
        expect(stripAnsi(output)).not.toContain('Ask ⦿')
        output = ''
        setTimeout(() => {
          proc.write('q')
        }, 50)
      }

      if (sentQuit && !completed && stripAnsi(output).includes('to chat')) {
        completed = true
        clearTimeout(timeout)
        exitShellGracefully(proc, () => {
          fs.rmSync(tmpConfigDir, { recursive: true, force: true })
          resolve()
        })
      }
    })
  })
}, TEST_TIMEOUT)

test('isPasswordPromptText detects common password prompts without false positives', () => {
  expect(isPasswordPromptText('Password:')).toBe(true)
  expect(isPasswordPromptText('[sudo] password for rodney: ')).toBe(true)
  expect(isPasswordPromptText('Password:🔑')).toBe(true)
  expect(isPasswordPromptText("Enter passphrase for key '/Users/test/.ssh/id_ed25519': ")).toBe(true)
  expect(isPasswordPromptText("Password for 'https://github.com':")).toBe(true)
  expect(isPasswordPromptText('bash-5.3$ ')).toBe(false)
  expect(isPasswordPromptText('echo password')).toBe(false)
  expect(isPasswordPromptText('')).toBe(false)
})

test('hal shell forwards password prompt input without displaying or logging the password', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-password-'))
    const secret = 's3cr3t!P@ss'
    let output = ''
    let initialized = false
    let passwordSent = false
    let completed = false

    const timeout = setTimeout(() => {
      exitShellGracefully(proc, () => {
        fs.rmSync(tmpConfigDir, { recursive: true, force: true })
        reject(new Error('Test timed out. Output:\n' + stripAnsi(output)))
      })
    }, Math.max(1000, TEST_TIMEOUT - 1000))

    const proc = spawnHal(['--config', tmpConfigDir], {
      env: { SHELL: 'bash' }
    })

    proc.onData(data => {
      output += data
      const cleanOutput = stripAnsi(output)

      if (!initialized && (cleanOutput.includes('to chat') || cleanOutput.includes('Listening') || cleanOutput.includes('Idle'))) {
        initialized = true
        setTimeout(() => {
          // Split the prompt literal so the echoed command does not match 'Password:' before read -s starts
          proc.write('read -s -p "$(printf \'Pass%s: \' \'word\')" pw && echo "" && echo "PW_LEN=${#pw}"\r')
        }, 50)
      }

      if (initialized && !passwordSent && cleanOutput.includes('Password:')) {
        passwordSent = true
        setTimeout(() => {
          proc.write(`${secret}\r`)
        }, 50)
      }

      if (passwordSent && !completed && cleanOutput.includes(`PW_LEN=${secret.length}`)) {
        completed = true
        clearTimeout(timeout)
        try {
          expect(cleanOutput).not.toContain(secret)
          const dateStr = new Date().toISOString().split('T')[0]
          const historyFile = path.join(tmpConfigDir, 'history', dateStr, 'history.json')
          if (fs.existsSync(historyFile)) {
            const historyContent = fs.readFileSync(historyFile, 'utf8')
            expect(historyContent).not.toContain(secret)
          }
          exitShellGracefully(proc, () => {
            fs.rmSync(tmpConfigDir, { recursive: true, force: true })
            resolve()
          })
        } catch (err) {
          exitShellGracefully(proc, () => {
            fs.rmSync(tmpConfigDir, { recursive: true, force: true })
            reject(err)
          })
        }
      }
    })
  })
}, TEST_TIMEOUT)

test('hal shell /exit prints restore hint and hal -r restores cwd, screen, chat, and prompt history', async () => {
  const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-session-restore-'))
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-session-cwd-'))
  const resolvedWorkDir = fs.realpathSync(workDir)

  try {
    // Phase 1: run a command, ask a question, then /exit
    const firstSessionId = await new Promise<string>((resolve, reject) => {
      let output = ''
      let initialized = false
      let cdSent = false
      let askOpened = false
      let promptSent = false
      let exitSent = false
      let sessionId = ''

      const timeout = setTimeout(() => {
        reject(new Error('Phase 1 timed out. Output:\n' + stripAnsi(output)))
      }, Math.max(1000, TEST_TIMEOUT - 1000))

      const proc = spawnHal(['--config', tmpConfigDir], {
        rows: 24,
        cols: 80,
        env: {
          SHELL: 'bash',
          MODEL: 'mock/default',
          MOCK_LLM: 'true',
          PATH: `${path.resolve(__dirname, '../../node_modules/.bin')}:${process.env.PATH}`,
          HAL_MOCK_RULES: JSON.stringify([
            {
              match: 'remember this chat',
              response: 'Saved chat reply!',
              once: true
            }
          ])
        }
      })

      proc.onData(data => {
        output += data
        const cleanOutput = stripAnsi(output)
        const match = cleanOutput.match(/Hal Shell \[(hal-[a-f0-9]+)\]/)
        if (match && !sessionId) {
          sessionId = match[1]
        }

        if (!initialized && sessionId && cleanOutput.includes('to chat')) {
          initialized = true
          setTimeout(() => {
            proc.write(`cd "${resolvedWorkDir}" && echo restore-marker-$((40+2))\r`)
            cdSent = true
          }, 30)
        }

        if (cdSent && !askOpened && cleanOutput.includes('restore-marker-42')) {
          askOpened = true
          setTimeout(() => {
            proc.write('\x00')
          }, 50)
        }

        if (askOpened && !promptSent && cleanOutput.includes('Ask ⦿')) {
          promptSent = true
          setTimeout(() => {
            proc.write('remember this chat\r')
          }, 30)
        }

        if (promptSent && !exitSent && cleanOutput.includes('Saved chat reply!')) {
          exitSent = true
          setTimeout(() => {
            proc.write('/exit\r')
          }, 50)
        }
      })

      proc.onExit(() => {
        clearTimeout(timeout)
        const cleanOutput = stripAnsi(output)
        try {
          expect(sessionId).toMatch(/^hal-[a-f0-9]+$/)
          expect(cleanOutput).toContain(`Hal session ${sessionId} saved.`)
          expect(cleanOutput).toContain('hal -r')
          expect(cleanOutput).toContain(`hal --session ${sessionId}`)
          resolve(sessionId)
        } catch (err) {
          reject(err)
        }
      })
    })

    // Phase 2: restore with `hal -r` and verify session id, screen, cwd, and prompt history
    await new Promise<void>((resolve, reject) => {
      let output = ''
      let initialized = false
      let pwdChecked = false
      let askOpened = false
      let recalled = false
      let completed = false

      const timeout = setTimeout(() => {
        reject(new Error('Phase 2 timed out. Output:\n' + stripAnsi(output)))
      }, Math.max(1000, TEST_TIMEOUT - 1000))

      const proc = spawnHal(['--config', tmpConfigDir, '-r'], {
        rows: 24,
        cols: 80,
        env: {
          SHELL: 'bash',
          MODEL: 'mock/default',
          MOCK_LLM: 'true',
          PATH: `${path.resolve(__dirname, '../../node_modules/.bin')}:${process.env.PATH}`
        }
      })

      proc.onData(data => {
        output += data
        const cleanOutput = stripAnsi(output)

        if (!initialized && cleanOutput.includes(`Starting Hal Shell [${firstSessionId}]`) && cleanOutput.includes('to chat')) {
          initialized = true
          setTimeout(() => {
            proc.write('pwd\r')
          }, 30)
        }

        if (initialized && !pwdChecked && cleanOutput.includes(resolvedWorkDir)) {
          pwdChecked = true
          setTimeout(() => {
            proc.write('\x00')
          }, 50)
        }

        if (pwdChecked && !askOpened && cleanOutput.includes('Ask ⦿')) {
          askOpened = true
          setTimeout(() => {
            proc.write('\x1b[A')
          }, 30)
        }

        if (askOpened && !recalled && cleanOutput.includes('remember this chat')) {
          recalled = true
          completed = true
          clearTimeout(timeout)
          try {
            expect(cleanOutput).toContain('restore-marker-42')
            expect(cleanOutput).toContain(resolvedWorkDir)
            exitShellGracefully(proc, () => resolve())
          } catch (err) {
            exitShellGracefully(proc, () => reject(err))
          }
        }
      })

      proc.onExit(() => {
        if (!completed) {
          clearTimeout(timeout)
          reject(new Error('Phase 2 exited early. Output:\n' + stripAnsi(output)))
        }
      })
    })
  } finally {
    fs.rmSync(tmpConfigDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
}, TEST_TIMEOUT)

test('hal shell captures a running allowlisted app on exit and re-runs it on hal -r', async () => {
  const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-app-restore-cfg-'))
  const tmpBinDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-app-restore-bin-'))
  const mockAppPath = path.join(tmpBinDir, 'mockapp')
  const settingsPath = path.join(tmpConfigDir, 'settings.yaml')

  fs.writeFileSync(
    mockAppPath,
    '#!/bin/sh\ntrap "exit 0" INT TERM\necho "MOCKAPP_STARTED:$*"\nsleep 30 &\nwait $!\n',
    { mode: 0o755 }
  )
  fs.writeFileSync(
    settingsPath,
    [
      'sessions:',
      '  restore_apps: true',
      '  restore_programs:',
      '    - mockapp'
    ].join('\n')
  )

  try {
    // Phase 1: launch mockapp in foreground, then terminate Hal with SIGTERM so it saves the running app
    const firstSessionId = await new Promise<string>((resolve, reject) => {
      let output = ''
      let sessionId = ''
      let initialized = false
      let appLaunched = false
      let signalSent = false

      const timeout = setTimeout(() => {
        reject(new Error('Phase 1 timed out. Output:\n' + stripAnsi(output)))
      }, Math.max(1000, TEST_TIMEOUT - 1000))

      const proc = spawnHal(['--config', tmpConfigDir], {
        rows: 24,
        cols: 80,
        env: {
          SHELL: 'bash',
          MODEL: 'mock/default',
          MOCK_LLM: 'true',
          PATH: `${tmpBinDir}:${path.resolve(__dirname, '../../node_modules/.bin')}:${process.env.PATH}`
        }
      })

      proc.onData(data => {
        output += data
        const cleanOutput = stripAnsi(output)
        const match = cleanOutput.match(/Hal Shell \[(hal-[a-f0-9]+)\]/)
        if (match && !sessionId) {
          sessionId = match[1]
        }

        if (!initialized && sessionId && cleanOutput.includes('to chat')) {
          initialized = true
          setTimeout(() => {
            proc.write('mockapp --profile demo\r')
            appLaunched = true
          }, 30)
        }

        if (appLaunched && !signalSent && cleanOutput.includes('MOCKAPP_STARTED:--profile demo')) {
          signalSent = true
          setTimeout(() => {
            process.kill(proc.pid, 'SIGTERM')
          }, 100)
        }
      })

      proc.onExit(() => {
        clearTimeout(timeout)
        if (!sessionId) {
          reject(new Error('Phase 1 exited without session id. Output:\n' + stripAnsi(output)))
          return
        }
        resolve(sessionId)
      })
    })

    const savedSessionId = fs.readFileSync(path.join(tmpConfigDir, 'sessions', 'last'), 'utf-8').trim()
    const savedMetaPath = path.join(tmpConfigDir, 'sessions', savedSessionId, 'session.json')
    const savedMeta = JSON.parse(fs.readFileSync(savedMetaPath, 'utf-8'))
    expect(savedMeta.runningCommand).toContain('mockapp')
    expect(savedMeta.runningCommand).toContain('--profile demo')

    // Phase 2: restore with hal -r and verify mockapp automatically starts again
    await new Promise<void>((resolve, reject) => {
      let output = ''
      let completed = false

      const timeout = setTimeout(() => {
        reject(new Error('Phase 2 timed out. Output:\n' + stripAnsi(output)))
      }, Math.max(1000, TEST_TIMEOUT - 1000))

      const proc = spawnHal(['--config', tmpConfigDir, '-r'], {
        rows: 24,
        cols: 80,
        env: {
          SHELL: 'bash',
          MODEL: 'mock/default',
          MOCK_LLM: 'true',
          PATH: `${tmpBinDir}:${path.resolve(__dirname, '../../node_modules/.bin')}:${process.env.PATH}`
        }
      })

      proc.onData(data => {
        output += data
        const cleanOutput = stripAnsi(output)
        const startupIdx = cleanOutput.indexOf(`Starting Hal Shell [${firstSessionId}]`)
        if (startupIdx !== -1 && !completed) {
          const afterStartup = cleanOutput.slice(startupIdx)
          if (afterStartup.includes('MOCKAPP_STARTED:--profile demo')) {
            completed = true
            clearTimeout(timeout)
            proc.write('\x03')
            setTimeout(() => {
              exitShellGracefully(proc, () => resolve())
            }, 100)
          }
        }
      })

      proc.onExit(() => {
        if (!completed) {
          clearTimeout(timeout)
          reject(new Error('Phase 2 exited early. Output:\n' + stripAnsi(output)))
        }
      })
    })
  } finally {
    fs.rmSync(tmpConfigDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    fs.rmSync(tmpBinDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}, TEST_TIMEOUT)

test('hal redraws top status bar after synchronized clear screen across chunks', async () => {
  const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-sync-clear-cfg-'))
  fs.writeFileSync(path.join(tmpConfigDir, 'config.yaml'), 'status_bar_position: top\n')
  const tmpBinDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-sync-clear-'))
  const fakeAppPath = path.join(tmpBinDir, 'fake-sync-clear')

  fs.writeFileSync(
    fakeAppPath,
    [
      '#!/bin/sh',
      "printf '\\033[?2026h\\033[2J\\033[HAPP_CLEARED_SCREEN\\r\\n'",
      'sleep 0.05',
      "printf 'APP_FRAME_END\\033[?2026l'",
      'sleep 0.5'
    ].join('\n'),
    { mode: 0o755 }
  )

  try {
    await new Promise<void>((resolve, reject) => {
      let output = ''
      let launched = false
      let completed = false

      const timeout = setTimeout(() => {
        reject(new Error('Test timed out. Output:\n' + stripAnsi(output)))
      }, Math.max(1000, TEST_TIMEOUT - 1000))

      const proc = spawnHal(['--config', tmpConfigDir], {
        rows: 24,
        cols: 80,
        env: {
          SHELL: 'bash',
          MODEL: 'mock/default',
          MOCK_LLM: 'true',
          PATH: `${tmpBinDir}:${path.resolve(__dirname, '../../node_modules/.bin')}:${process.env.PATH}`
        }
      })

      proc.onData(data => {
        output += data
        const cleanOutput = stripAnsi(output)

        if (!launched && cleanOutput.includes('to chat')) {
          launched = true
          proc.write('fake-sync-clear\r')
          return
        }

        const frameEndIdx = output.indexOf('APP_FRAME_END\x1b[?2026l')
        if (launched && frameEndIdx !== -1 && !completed) {
          const afterFrameEnd = output.slice(frameEndIdx + 'APP_FRAME_END\x1b[?2026l'.length)
          if (afterFrameEnd.includes('\x1b[1;1H') && stripAnsi(afterFrameEnd).includes('to chat')) {
            completed = true
            clearTimeout(timeout)
            exitShellGracefully(proc, () => resolve())
          }
        }
      })

      proc.onExit(() => {
        if (!completed) {
          clearTimeout(timeout)
          reject(new Error('Shell exited before status bar redrew. Output:\n' + stripAnsi(output)))
        }
      })
    })
  } finally {
    fs.rmSync(tmpConfigDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    fs.rmSync(tmpBinDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
}, TEST_TIMEOUT)

test('hal notify displays a temporary banner in the active status bar', async () => {
  const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-notify-'))

  try {
    await new Promise<void>((resolve, reject) => {
      let output = ''
      let sent = false
      let completed = false

      const timeout = setTimeout(() => {
        reject(new Error('Test timed out. Output:\n' + stripAnsi(output)))
      }, Math.max(1000, TEST_TIMEOUT - 1000))

      const proc = spawnHal(['--config', tmpConfigDir], {
        rows: 24,
        cols: 80,
        env: {
          SHELL: 'bash',
          MODEL: 'mock/default',
          MOCK_LLM: 'true'
        }
      })

      proc.onData(data => {
        output += data
        const cleanOutput = stripAnsi(output)

        if (!sent && cleanOutput.includes('to chat')) {
          sent = true
          proc.write('hal notify "Build complete" -c green -d 2\r')
          return
        }

        if (sent && !completed && cleanOutput.includes('Build complete')) {
          completed = true
          clearTimeout(timeout)
          exitShellGracefully(proc, () => resolve())
        }
      })

      proc.onExit(() => {
        if (!completed) {
          clearTimeout(timeout)
          reject(new Error('Shell exited before notify banner appeared. Output:\n' + stripAnsi(output)))
        }
      })
    })
  } finally {
    fs.rmSync(tmpConfigDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
}, TEST_TIMEOUT)

test('hal chat dialog cycles through previous prompts with Up and Down keys', async () => {
  const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-chat-history-'))

  try {
    await new Promise<void>((resolve, reject) => {
      let output = ''
      let initialized = false
      let chatOpened = false
      let firstSent = false
      let secondSent = false
      let draftTyped = false
      let up1Sent = false
      let up2Sent = false
      let down1Sent = false
      let down2Sent = false
      let completed = false

      const timeout = setTimeout(() => {
        reject(new Error('Test timed out. Output:\n' + stripAnsi(output)))
      }, Math.max(1000, TEST_TIMEOUT - 1000))

      const proc = spawnHal(['--config', tmpConfigDir], {
        rows: 24,
        cols: 80,
        env: {
          SHELL: 'bash',
          MODEL: 'mock/default',
          MOCK_LLM: 'true',
          HAL_MOCK_RULES: JSON.stringify([
            { match: 'first prompt', response: 'Reply one' },
            { match: 'second prompt', response: 'Reply two' }
          ])
        }
      })

      proc.onData(data => {
        output += data
        const cleanOutput = stripAnsi(output)

        if (!initialized && cleanOutput.includes('to chat')) {
          initialized = true
          setTimeout(() => proc.write('\x00'), 20)
          return
        }

        if (initialized && !chatOpened && cleanOutput.includes('Ask ⦿')) {
          chatOpened = true
          firstSent = true
          setTimeout(() => proc.write('first prompt\r'), 20)
          return
        }

        if (firstSent && !secondSent && cleanOutput.includes('Reply one')) {
          secondSent = true
          setTimeout(() => proc.write('second prompt\r'), 20)
          return
        }

        if (secondSent && !draftTyped && cleanOutput.includes('Reply two')) {
          draftTyped = true
          setTimeout(() => proc.write('draft text'), 20)
          return
        }

        if (draftTyped && !up1Sent && cleanOutput.includes('> draft text')) {
          up1Sent = true
          setTimeout(() => proc.write('\x1b[A'), 20)
          return
        }

        if (up1Sent && !up2Sent && cleanOutput.includes('> second prompt')) {
          up2Sent = true
          setTimeout(() => proc.write('\x1b[A'), 20)
          return
        }

        if (up2Sent && !down1Sent && cleanOutput.includes('> first prompt')) {
          down1Sent = true
          setTimeout(() => proc.write('\x1b[B'), 20)
          return
        }

        if (down1Sent && !down2Sent) {
          const afterDown1 = cleanOutput.slice(cleanOutput.lastIndexOf('> first prompt'))
          if (afterDown1.includes('> second prompt')) {
            down2Sent = true
            setTimeout(() => proc.write('\x1b[B'), 20)
            return
          }
        }

        if (down2Sent && !completed) {
          const afterDown2 = cleanOutput.slice(cleanOutput.lastIndexOf('> second prompt'))
          if (afterDown2.includes('> draft text')) {
            completed = true
            clearTimeout(timeout)
            exitShellGracefully(proc, () => resolve())
          }
        }
      })

      proc.onExit(() => {
        if (!completed) {
          clearTimeout(timeout)
          reject(new Error('Shell exited before chat prompt cycling completed. Output:\n' + stripAnsi(output)))
        }
      })
    })
  } finally {
    fs.rmSync(tmpConfigDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
}, TEST_TIMEOUT)
