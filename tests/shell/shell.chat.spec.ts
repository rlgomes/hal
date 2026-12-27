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

test('hal shell loads pre-existing zsh history on startup', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpHomeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-zsh-home-'))
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-zsh-config-'))
    const historyFile = path.join(tmpHomeDir, '.zsh_history')
    let output = ''
    let initialized = false
    let commandSent = false

    fs.writeFileSync(path.join(tmpHomeDir, '.zshrc'), '# test zshrc\n')
    fs.writeFileSync(historyFile, 'echo historical_cmd_found\n')

    const timeout = setTimeout(() => {
      fs.rmSync(tmpHomeDir, { recursive: true, force: true })
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      reject(new Error('Test timed out. Output:\n' + output))
    }, 15000)

    const proc = spawnHal(['--config', tmpConfigDir], {
      env: {
        SHELL: '/bin/zsh',
        HOME: tmpHomeDir,
        MODEL: 'mock/default',
        MOCK_LLM: 'true',
        PATH: `${path.resolve(__dirname, '../../node_modules/.bin')}:${process.env.PATH}`
      }
    })

    proc.onData(data => {
      output += data

      if (!initialized && (output.includes('Starting Hal Shell') || output.includes('to chat') || output.includes('Listening') || output.includes('Idle'))) {
        initialized = true
        setTimeout(() => {
          if (!commandSent) {
            commandSent = true
            proc.write('fc -l -1\r')
          }
        }, 100)
      }

      if (commandSent && output.includes('historical_cmd_found')) {
        clearTimeout(timeout)
        proc.onExit(() => {
          fs.rmSync(tmpHomeDir, { recursive: true, force: true })
          fs.rmSync(tmpConfigDir, { recursive: true, force: true })
          resolve()
        })
        proc.write('\x04')
      }
    })
  })
}, 20000)

test('hal shell initializes zsh history from bash_history when zsh_history does not exist', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpHomeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-zsh-mig-home-'))
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-zsh-mig-config-'))
    const bashHistoryFile = path.join(tmpHomeDir, '.bash_history')
    const zshHistoryFile = path.join(tmpHomeDir, '.zsh_history')
    let output = ''
    let initialized = false
    let commandSent = false

    fs.writeFileSync(path.join(tmpHomeDir, '.zshrc'), '# test zshrc\n')
    fs.writeFileSync(bashHistoryFile, 'echo migrated_from_bash\n')

    const timeout = setTimeout(() => {
      fs.rmSync(tmpHomeDir, { recursive: true, force: true })
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      reject(new Error('Test timed out. Output:\n' + output))
    }, 15000)

    const proc = spawnHal(['--config', tmpConfigDir], {
      env: {
        SHELL: '/bin/zsh',
        HOME: tmpHomeDir,
        MODEL: 'mock/default',
        MOCK_LLM: 'true',
        PATH: `${path.resolve(__dirname, '../../node_modules/.bin')}:${process.env.PATH}`
      }
    })

    proc.onData(data => {
      output += data

      if (!initialized && (output.includes('Starting Hal Shell') || output.includes('to chat') || output.includes('Listening') || output.includes('Idle'))) {
        initialized = true
        setTimeout(() => {
          if (!commandSent) {
            commandSent = true
            proc.write('fc -l -1\r')
          }
        }, 100)
      }

      if (commandSent && output.includes('migrated_from_bash')) {
        clearTimeout(timeout)
        try {
          expect(fs.existsSync(zshHistoryFile)).toBe(true)
          proc.onExit(() => {
            fs.rmSync(tmpHomeDir, { recursive: true, force: true })
            fs.rmSync(tmpConfigDir, { recursive: true, force: true })
            resolve()
          })
          proc.write('\x04')
        } catch (err) {
          exitShellGracefully(proc, () => {
            fs.rmSync(tmpHomeDir, { recursive: true, force: true })
            fs.rmSync(tmpConfigDir, { recursive: true, force: true })
            reject(err)
          })
        }
      }
    })
  })
}, 20000)

test('hal shell logs conversations to daily rotating log under conversations dir', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-chat-log-config-'))
    const tmpConversationsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-chat-log-dir-'))
    let output = ''
    let initialized = false
    let promptTriggered = false
    let promptSent = false
    let responseChecked = false
    let escaped = false

    const timeout = setTimeout(() => {
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      fs.rmSync(tmpConversationsDir, { recursive: true, force: true })
      reject(new Error('Test timed out. Output:\n' + output))
    }, TEST_TIMEOUT)

    const proc = spawnHal(['--config', tmpConfigDir], {
      env: {
        SHELL: 'bash',
        MODEL: 'mock/default',
        MOCK_LLM: 'true',
        PATH: `${path.resolve(__dirname, '../../node_modules/.bin')}:${process.env.PATH}`,
        HAL_CONVERSATIONS_DIR: tmpConversationsDir,
        HAL_MOCK_RULES: JSON.stringify([
          {
            match: 'test conversation prompt',
            response: 'Conversation logged successfully!',
            once: true
          }
        ])
      }
    })

    proc.onData(data => {
      output += data

      if (!initialized && (output.includes('Starting Hal Shell') || output.includes('to chat') || output.includes('Listening') || output.includes('Idle'))) {
        initialized = true
        setTimeout(() => {
          proc.write('\x00')
        }, 20)
      }

      if (initialized && !promptTriggered && (output.includes('Ask') || output.includes('Prompt'))) {
        promptTriggered = true
        setTimeout(() => {
          proc.write('test conversation prompt\r')
          promptSent = true
        }, 20)
      }

      if (promptSent && !responseChecked && output.includes('Conversation logged successfully!')) {
        responseChecked = true
        setTimeout(() => {
          proc.write('\x1b')
          escaped = true
        }, 30)
      }

      if (escaped && (output.slice(output.lastIndexOf('Conversation logged successfully!')).includes('to chat') || output.slice(output.lastIndexOf('Conversation logged successfully!')).includes('Listening'))) {
        escaped = false
        clearTimeout(timeout)
        exitShellGracefully(proc, () => {
          try {
            const today = new Date().toISOString().split('T')[0]
            const logFile = path.join(tmpConversationsDir, `${today}.log`)
            expect(fs.existsSync(logFile)).toBe(true)

            const logContent = fs.readFileSync(logFile, 'utf-8')
            expect(logContent).toContain('[User]')
            expect(logContent).toContain('test conversation prompt')
            expect(logContent).toContain('[Hal]')
            expect(logContent).toContain('Conversation logged successfully!')

            resolve()
          } catch (err) {
            reject(err)
          } finally {
            fs.rmSync(tmpConfigDir, { recursive: true, force: true })
            fs.rmSync(tmpConversationsDir, { recursive: true, force: true })
          }
        })
      }
    })
  })
}, TEST_TIMEOUT)

test('hal shell shows previous prompts and responses when summoning hal and pressing up', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-chat-up-config-'))
    const tmpConversationsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-chat-up-dir-'))
    let output = ''
    let initialized = false
    let promptTriggered = false
    let upPressed = false
    let historyVerified = false
    let escaped = false

    const today = new Date().toISOString().split('T')[0]
    const logFile = path.join(tmpConversationsDir, `${today}.log`)
    fs.writeFileSync(logFile, '[2026-11-27T10:00:00.000Z] [User]\nhow do I check disk usage?\n\n[2026-11-27T10:00:05.000Z] [Hal]\nUse df -h to see free disk space.\nAction: Run: df -h\n\n')

    const timeout = setTimeout(() => {
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      fs.rmSync(tmpConversationsDir, { recursive: true, force: true })
      reject(new Error('Test timed out. Output:\n' + output))
    }, TEST_TIMEOUT)

    const proc = spawnHal(['--config', tmpConfigDir], {
      env: {
        SHELL: 'bash',
        MODEL: 'mock/default',
        MOCK_LLM: 'true',
        PATH: `${path.resolve(__dirname, '../../node_modules/.bin')}:${process.env.PATH}`,
        HAL_CONVERSATIONS_DIR: tmpConversationsDir
      }
    })

    const checkHistoryAndEscape = () => {
      if (upPressed && !historyVerified && output.includes('how do I check disk usage?') && output.includes('Use df -h to see free disk space.')) {
        historyVerified = true
        setTimeout(() => {
          proc.write('\x1b')
          escaped = true
        }, 30)
      }
    }

    proc.onData(data => {
      output += data

      if (!initialized && (output.includes('Starting Hal Shell') || output.includes('to chat') || output.includes('Listening') || output.includes('Idle'))) {
        initialized = true
        setTimeout(() => {
          proc.write('\x00')
        }, 20)
      }

      if (initialized && !promptTriggered && (output.includes('Ask') || output.includes('Prompt'))) {
        promptTriggered = true
        setTimeout(() => {
          proc.write('\x1b[A')
          upPressed = true
          checkHistoryAndEscape()
        }, 30)
      }

      checkHistoryAndEscape()

      if (escaped && (output.slice(output.lastIndexOf('Use df -h to see free disk space.')).includes('to chat') || output.slice(output.lastIndexOf('Use df -h to see free disk space.')).includes('Listening'))) {
        escaped = false
        clearTimeout(timeout)
        exitShellGracefully(proc, () => {
          fs.rmSync(tmpConfigDir, { recursive: true, force: true })
          fs.rmSync(tmpConversationsDir, { recursive: true, force: true })
          resolve()
        })
      }
    })
  })
}, TEST_TIMEOUT)

test('hal shell multi-turn chat window allows hitting escape to return to active terminal prompt', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-escape-chat-config-'))
    let output = ''
    let initialized = false
    let prompt1Sent = false
    let response1Received = false
    let prompt2Sent = false
    let response2Received = false
    let escapeSent = false
    let chatCollapsed = false
    let terminalCommandSent = false

    const timeout = setTimeout(() => {
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      reject(new Error('Test timed out. Output:\n' + stripAnsi(output)))
    }, Math.max(1000, TEST_TIMEOUT - 1000))

    const proc = spawnHal(['--config', tmpConfigDir], {
      env: {
        SHELL: 'bash',
        MODEL: 'mock/default',
        MOCK_LLM: 'true',
        PATH: `${path.resolve(__dirname, '../../node_modules/.bin')}:${process.env.PATH}`,
        HAL_MOCK_RULES: JSON.stringify([
          {
            match: 'turn one query',
            response: 'Turn one answered cleanly',
            once: true
          },
          {
            match: 'turn two query',
            response: 'Turn two answered cleanly',
            action: 'echo suggested_command',
            once: true
          }
        ])
      }
    })

    proc.onData(data => {
      output += data

      if (!initialized && (output.includes('Starting Hal Shell') || output.includes('to chat') || output.includes('Listening') || output.includes('Idle'))) {
        initialized = true
        setTimeout(() => {
          proc.write('\x00')
        }, 20)
      }

      if (initialized && !prompt1Sent && (output.includes('Ask') || output.includes('Prompt'))) {
        prompt1Sent = true
        setTimeout(() => {
          proc.write('turn one query\r')
        }, 20)
      }

      if (prompt1Sent && !response1Received && output.includes('Turn one answered cleanly')) {
        response1Received = true
        setTimeout(() => {
          proc.write('turn two query\r')
          prompt2Sent = true
        }, 30)
      }

      if (prompt2Sent && !response2Received && output.includes('Turn two answered cleanly')) {
        response2Received = true
        setTimeout(() => {
          proc.write('\x1b')
          escapeSent = true
        }, 30)
      }

      if (escapeSent && !chatCollapsed && (output.slice(output.lastIndexOf('Turn two answered cleanly')).includes('to chat') || output.slice(output.lastIndexOf('Turn two answered cleanly')).includes('Listening'))) {
        chatCollapsed = true
        setTimeout(() => {
          proc.write('echo active_in_terminal\r')
          terminalCommandSent = true
        }, 30)
      }

      if (terminalCommandSent && output.includes('active_in_terminal')) {
        terminalCommandSent = false
        clearTimeout(timeout)
        exitShellGracefully(proc, () => {
          fs.rmSync(tmpConfigDir, { recursive: true, force: true })
          resolve()
        })
      }
    })
  })
}, TEST_TIMEOUT)

test('hal shell auto-executes safe read-only commands and outputs results to terminal', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-autoexec-config-'))
    const tmpTargetDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-autoexec-files-'))
    const sentinelFile = 'hal_autoexec_sentinel.txt'
    let output = ''
    let initialized = false
    let promptSent = false
    let completed = false

    fs.writeFileSync(path.join(tmpTargetDir, sentinelFile), 'ok')

    const timeout = setTimeout(() => {
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      fs.rmSync(tmpTargetDir, { recursive: true, force: true })
      reject(new Error('Test timed out. Output:\n' + output))
    }, TEST_TIMEOUT)

    const proc = spawnHal(['--config', tmpConfigDir], {
      env: {
        SHELL: 'bash',
        MODEL: 'mock/default',
        MOCK_LLM: 'true',
        PATH: `${path.resolve(__dirname, '../../node_modules/.bin')}:${process.env.PATH}`,
        HAL_MOCK_RULES: JSON.stringify([
          {
            match: 'list files in target dir',
            response: `\`\`\`bash\nls ${tmpTargetDir}\n\`\`\``,
            once: true
          }
        ])
      }
    })

    proc.onData(data => {
      output += data

      if (!initialized && (output.includes('Starting Hal Shell') || output.includes('to chat') || output.includes('Listening') || output.includes('Idle'))) {
        initialized = true
        setTimeout(() => {
          proc.write('\x00')
        }, 20)
      }

      if (initialized && !promptSent && (output.includes('Ask') || output.includes('Prompt'))) {
        promptSent = true
        setTimeout(() => {
          proc.write('list files in target dir\r')
        }, 20)
      }

      if (promptSent && !completed && output.includes(sentinelFile)) {
        completed = true
        clearTimeout(timeout)
        exitShellGracefully(proc, () => {
          fs.rmSync(tmpConfigDir, { recursive: true, force: true })
          fs.rmSync(tmpTargetDir, { recursive: true, force: true })
          resolve()
        })
      }
    })
  })
}, TEST_TIMEOUT)

test('hal shell opens 10-line chat overlay on ctrl+space with history and restores covered terminal output on escape', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-overlay-config-'))
    const tmpConversationsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-overlay-conv-'))
    const today = new Date().toISOString().split('T')[0]
    const logFile = path.join(tmpConversationsDir, `${today}.log`)
    let output = ''
    let initialized = false
    let backgroundPrinted = false
    let overlayOpened = false
    let escapeSent = false
    let completed = false

    fs.writeFileSync(
      logFile,
      '[2026-11-28T10:00:00.000Z] [User]\nprevious overlay question\n\n[2026-11-28T10:00:02.000Z] [Hal]\nprevious overlay answer\n\n'
    )

    const timeout = setTimeout(() => {
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      fs.rmSync(tmpConversationsDir, { recursive: true, force: true })
      reject(new Error('Test timed out. Output:\n' + output))
    }, TEST_TIMEOUT)

    const proc = spawnHal(['--config', tmpConfigDir], {
      rows: 24,
      cols: 80,
      env: {
        SHELL: 'bash',
        MODEL: 'mock/default',
        MOCK_LLM: 'true',
        PATH: `${path.resolve(__dirname, '../../node_modules/.bin')}:${process.env.PATH}`,
        HAL_CONVERSATIONS_DIR: tmpConversationsDir
      }
    })

    proc.onData(data => {
      output += data

      if (!initialized && (output.includes('Starting Hal Shell') || output.includes('to chat'))) {
        initialized = true
        setTimeout(() => {
          // Print enough lines so the sentinel lands in the bottom 10 rows covered by the overlay
          proc.write('for i in $(seq 1 18); do echo "BG_ROW_$i"; done\r')
        }, 30)
      }

      if (initialized && !backgroundPrinted && output.includes('BG_ROW_18')) {
        backgroundPrinted = true
        setTimeout(() => {
          proc.write('\x00')
        }, 50)
      }

      const cleanOutput = stripAnsi(output)

      if (backgroundPrinted && !overlayOpened && cleanOutput.includes('Ask ⦿') && cleanOutput.includes('previous overlay question') && cleanOutput.includes('previous overlay answer')) {
        overlayOpened = true
        setTimeout(() => {
          proc.write('\x1b')
          escapeSent = true
        }, 30)
      }

      if (escapeSent && !completed) {
        const afterOverlay = cleanOutput.slice(cleanOutput.lastIndexOf('Ask ⦿'))
        if (afterOverlay.includes('BG_ROW_') && afterOverlay.includes('to chat')) {
          completed = true
          clearTimeout(timeout)
          exitShellGracefully(proc, () => {
            fs.rmSync(tmpConfigDir, { recursive: true, force: true })
            fs.rmSync(tmpConversationsDir, { recursive: true, force: true })
            resolve()
          })
        }
      }
    })
  })
}, TEST_TIMEOUT)

test('hal shell toggles chat overlay closed when pressing ctrl+space while open', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-toggle-config-'))
    let output = ''
    let initialized = false
    let overlayOpened = false
    let toggleSent = false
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
        PATH: `${path.resolve(__dirname, '../../node_modules/.bin')}:${process.env.PATH}`
      }
    })

    proc.onData(data => {
      output += data
      const cleanOutput = stripAnsi(output)

      if (!initialized && cleanOutput.includes('to chat')) {
        initialized = true
        setTimeout(() => {
          proc.write('\x00')
        }, 20)
      }

      if (initialized && !overlayOpened && cleanOutput.includes('Ask ⦿')) {
        overlayOpened = true
        setTimeout(() => {
          proc.write('\x00')
          toggleSent = true
        }, 30)
      }

      if (toggleSent && !completed) {
        const afterOverlay = cleanOutput.slice(cleanOutput.lastIndexOf('Ask ⦿'))
        if (afterOverlay.includes('to chat')) {
          completed = true
          clearTimeout(timeout)
          exitShellGracefully(proc, () => {
            fs.rmSync(tmpConfigDir, { recursive: true, force: true })
            resolve()
          })
        }
      }
    })
  })
}, TEST_TIMEOUT)

test('hal shell streams live background console output above the chat overlay while chatting', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-live-bg-config-'))
    let output = ''
    let initialized = false
    let bgCommandEchoed = false
    let overlayOpened = false
    let liveOutputSeen = false
    let completed = false

    const timeout = setTimeout(() => {
      fs.rmSync(tmpConfigDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
      reject(new Error('Test timed out. Output:\n' + stripAnsi(output)))
    }, Math.max(1000, TEST_TIMEOUT - 1000))

    const proc = spawnHal(['--config', tmpConfigDir], {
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

      if (!initialized && cleanOutput.includes('to chat')) {
        initialized = true
        setTimeout(() => {
          // Start a short delayed background print so it outputs while the chat overlay is open
          proc.write('(sleep 0.2; echo "LIVE_BG_LINE_1"; echo "LIVE_BG_LINE_2") &\r')
        }, 20)
      }

      if (initialized && !bgCommandEchoed && cleanOutput.includes('LIVE_BG_LINE_2')) {
        bgCommandEchoed = true
        setTimeout(() => {
          proc.write('\x00')
        }, 30)
      }

      if (initialized && !overlayOpened && cleanOutput.includes('Ask ⦿')) {
        overlayOpened = true
      }

      if (overlayOpened && !liveOutputSeen) {
        const afterOverlay = cleanOutput.slice(cleanOutput.lastIndexOf('Ask ⦿'))
        if (afterOverlay.includes('LIVE_BG_LINE_1') && afterOverlay.includes('LIVE_BG_LINE_2')) {
          liveOutputSeen = true
          setTimeout(() => {
            proc.write('\x1b')
          }, 30)
        }
      }

      if (liveOutputSeen && !completed) {
        const afterLive = cleanOutput.slice(cleanOutput.lastIndexOf('LIVE_BG_LINE_2'))
        if (afterLive.includes('to chat')) {
          completed = true
          clearTimeout(timeout)
          exitShellGracefully(proc, () => {
            fs.rmSync(tmpConfigDir, { recursive: true, force: true })
            resolve()
          })
        }
      }
    })
  })
}, TEST_TIMEOUT)

test('hal shell supports /clear and /help slash commands in chat overlay', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-slash-clear-'))
    const tmpConversationsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-slash-conv-'))
    const today = new Date().toISOString().split('T')[0]
    const logFile = path.join(tmpConversationsDir, `${today}.log`)
    let output = ''
    let initialized = false
    let helpSent = false
    let clearSent = false
    let completed = false

    fs.writeFileSync(
      logFile,
      '[2026-11-28T10:00:00.000Z] [User]\nold cleared question\n\n[2026-11-28T10:00:02.000Z] [Hal]\nold cleared answer\n\n'
    )

    const timeout = setTimeout(() => {
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      fs.rmSync(tmpConversationsDir, { recursive: true, force: true })
      reject(new Error('Test timed out. Output:\n' + output))
    }, TEST_TIMEOUT)

    const proc = spawnHal(['--config', tmpConfigDir], {
      rows: 24,
      cols: 80,
      env: {
        SHELL: 'bash',
        MODEL: 'mock/default',
        MOCK_LLM: 'true',
        PATH: `${path.resolve(__dirname, '../../node_modules/.bin')}:${process.env.PATH}`,
        HAL_CONVERSATIONS_DIR: tmpConversationsDir
      }
    })

    proc.onData(data => {
      output += data
      const cleanOutput = stripAnsi(output)

      if (!initialized && cleanOutput.includes('to chat')) {
        initialized = true
        setTimeout(() => {
          proc.write('\x00')
        }, 20)
      }

      if (initialized && !helpSent && cleanOutput.includes('old cleared answer')) {
        helpSent = true
        setTimeout(() => {
          proc.write('/help\r')
        }, 20)
      }

      if (helpSent && !clearSent && cleanOutput.includes('/exit - Exit Hal') && cleanOutput.includes('/help - Show available slash commands')) {
        clearSent = true
        setTimeout(() => {
          proc.write('/clear\r')
        }, 20)
      }

      if (clearSent && !completed) {
        const rotatedFile = path.join(tmpConversationsDir, `${today}.1.log`)
        const afterHelp = cleanOutput.slice(cleanOutput.lastIndexOf('/help - Show available slash commands'))
        if (fs.existsSync(rotatedFile) && afterHelp.includes('Ask ⦿') && afterHelp.includes('> ')) {
          completed = true
          clearTimeout(timeout)
          const activeExists = fs.existsSync(logFile)
          const rotatedExists = fs.existsSync(rotatedFile)
          const rotatedContent = rotatedExists ? fs.readFileSync(rotatedFile, 'utf-8') : ''
          proc.write('\x1b')
          exitShellGracefully(proc, () => {
            fs.rmSync(tmpConfigDir, { recursive: true, force: true })
            fs.rmSync(tmpConversationsDir, { recursive: true, force: true })
            try {
              expect(activeExists).toBe(false)
              expect(rotatedExists).toBe(true)
              expect(rotatedContent).toContain('old cleared answer')
              resolve()
            } catch (err) {
              reject(err)
            }
          })
        }
      }
    })
  })
}, TEST_TIMEOUT)

test('hal shell supports /reload slash command to restart hal in place, restoring the same session', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-slash-reload-'))
    let output = ''
    let initialized = false
    let markerSeen = false
    let reloadSent = false
    let completed = false
    let outputBeforeReload = ''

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
        PATH: `${path.resolve(__dirname, '../../node_modules/.bin')}:${process.env.PATH}`
      }
    })

    proc.onData(data => {
      output += data
      const cleanOutput = stripAnsi(output)
      const sessionMatches = [...cleanOutput.matchAll(/Hal Shell \[(hal-[a-f0-9]+)\]/g)]
      const uniqueSessions = [...new Set(sessionMatches.map(m => m[1]))]

      if (!initialized && uniqueSessions.length >= 1 && cleanOutput.includes('to chat')) {
        initialized = true
        setTimeout(() => {
          proc.write('echo reload-marker-$((20+1))\r')
        }, 20)
      }

      if (initialized && !markerSeen && cleanOutput.includes('reload-marker-21')) {
        markerSeen = true
        setTimeout(() => {
          proc.write('\x00')
        }, 50)
      }

      if (markerSeen && !reloadSent && cleanOutput.includes('Ask ⦿')) {
        reloadSent = true
        setTimeout(() => {
          outputBeforeReload = stripAnsi(output)
          proc.write('/reload\r')
        }, 20)
      }

      const afterReload = reloadSent && outputBeforeReload ? cleanOutput.slice(outputBeforeReload.length) : ''
      if (reloadSent && !completed && afterReload.includes('Starting Hal Shell') && afterReload.includes('reload-marker-21') && afterReload.includes('to chat')) {
        completed = true
        clearTimeout(timeout)
        try {
          expect(uniqueSessions).toHaveLength(1)
          expect(afterReload).toContain(`Starting Hal Shell [${uniqueSessions[0]}]`)
          expect(fs.existsSync(path.join(tmpConfigDir, 'sessions', uniqueSessions[0], 'session.json'))).toBe(true)
          expect(output).toContain('\x1b[2J\x1b[H')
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

test('hal shell intercepts harmful commands recalled via up-arrow history before executing', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-sec-history-'))
    const histFile = path.join(tmpConfigDir, '.bash_history')
    let output = ''
    let initialized = false
    let recalled = false
    let enterSent = false
    let declined = false
    let completed = false

    fs.writeFileSync(histFile, 'rm -fr ~/.hal\n')

    const timeout = setTimeout(() => {
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      reject(new Error('Test timed out. Output:\n' + stripAnsi(output)))
    }, Math.max(1000, TEST_TIMEOUT - 1000))

    const proc = spawnHal(['--config', tmpConfigDir], {
      rows: 24,
      cols: 80,
      env: {
        SHELL: 'bash',
        HISTFILE: histFile,
        MODEL: 'mock/default',
        MOCK_LLM: 'true',
        PATH: `${path.resolve(__dirname, '../../node_modules/.bin')}:${process.env.PATH}`
      }
    })

    proc.onData(data => {
      output += data
      const cleanOutput = stripAnsi(output)

      if (!initialized && cleanOutput.includes('to chat')) {
        initialized = true
        setTimeout(() => {
          proc.write('\x1b[A')
          recalled = true
        }, 50)
      }

      if (recalled && !enterSent && cleanOutput.includes('rm -fr ~/.hal')) {
        enterSent = true
        setTimeout(() => {
          proc.write('\r')
        }, 50)
      }

      if (enterSent && !declined && cleanOutput.includes('Warning') && cleanOutput.includes('Hal detected potentially harmful or deceptive command execution!')) {
        declined = true
        setTimeout(() => {
          proc.write('n')
        }, 30)
      }

      if (declined && !completed && cleanOutput.includes('Command execution aborted by user')) {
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
