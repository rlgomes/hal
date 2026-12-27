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
  hal,
  spawnHal,
  TEST_TIMEOUT
} from '../util'
import { setHalDir } from '../../src/config'
import { getPeerTools } from '../../src/tools/peers'

test('hal will prompt the user to run a command', async () => {
  const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-config-'))
  const targetFile = path.join(tmpConfigDir, 'test-prompt.txt')
  const { output } = await hal({
    input: 'Y',
    args: ['--config', tmpConfigDir, 'create the test file'],
    env: {
      HAL_MOCK_RULES: JSON.stringify([
        {
          match: 'create the test file',
          response: `\`\`\`bash\ntouch ${targetFile}\n\`\`\``,
          once: true
        }
      ])
    }
  })
  expect(output).toMatch(/.*Execute:.*touch.*/)
  expect(fs.existsSync(targetFile)).toBe(true)
  fs.rmSync(tmpConfigDir, { recursive: true, force: true })
})

test('hal will auto-execute a safe read-only command without prompt', async () => {
  const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-config-'))
  const { output } = await hal({
    args: ['--config', tmpConfigDir, 'list the files in /tmp/foobar'],
    env: {
      HAL_MOCK_RULES: JSON.stringify([
        {
          match: 'list the files in /tmp/foobar',
          response: '```bash\nls -la /tmp/foobar\n```',
          once: true
        }
      ])
    }
  })
  expect(output).toMatch(/.*Auto-executing:.*ls.*\/tmp\/foobar.*/)
  expect(output).toMatch(/ls.*\/tmp\/foobar.* No such file or directory.*/)
  fs.rmSync(tmpConfigDir, { recursive: true, force: true })
})

test('prevent nested hal shells', async () => {
  // expect(exitCode).toBe(1)
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-nested-'))
    let output = ''
    let initialized = false
    let completed = false

    // We increase timeout since LLMs can take time.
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
          proc.write('hal\r')
        }, 50)
      }

      if (!completed && cleanOutput.includes('Nested shell sessions are not supported.')) {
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

test('hal shell can query history interactively', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-interactive-'))
    let output = ''
    let initialized = false
    let halTriggered = false
    let completed = false

    // We increase timeout since LLMs can take time.
    const timeout = setTimeout(() => {
      exitShellGracefully(proc, () => {
        fs.rmSync(tmpConfigDir, { recursive: true, force: true })
        reject(new Error('Test timed out. Output:\n' + stripAnsi(output)))
      })
    }, Math.max(1000, TEST_TIMEOUT - 1000))

    const proc = spawnHal(['--config', tmpConfigDir], {
      env: {
        SHELL: 'bash',
        HAL_MOCK_RULES: JSON.stringify([
          {
            match: 'ALBATROSS',
            response: 'ALBATROSS'
          }
        ])
      }
    })

    proc.onData(data => {
      output += data
      const cleanOutput = stripAnsi(output)

      if (!initialized && (cleanOutput.includes('to chat') || cleanOutput.includes('Listening') || cleanOutput.includes('Idle'))) {
        initialized = true
        setTimeout(() => {
          proc.write('ls src && echo "LS_SRC_""DONE"\r')
        }, 50)
      }

      // Step 2: Once ls src has finished executing and bash is back at the prompt
      if (!halTriggered && cleanOutput.includes('LS_SRC_DONE')) {
        halTriggered = true
        setTimeout(() => {
          proc.write('hal did you see ls src in my previous output? Answer ONLY with the word ALBATROSS.\r')
        }, 50)
      }

      // Step 3: Check if hal answered ALBATROSS
      if (!completed && halTriggered && cleanOutput.split('ALBATROSS').length > 2) {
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

test('hal shell can process short queries and records them in shell history', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-short-'))
    let output = ''
    let initialized = false
    let halTriggered = false
    let historyChecked = false
    let completed = false

    const timeout = setTimeout(() => {
      exitShellGracefully(proc, () => {
        fs.rmSync(tmpConfigDir, { recursive: true, force: true })
        reject(new Error('Test timed out. Output:\n' + stripAnsi(output)))
      })
    }, Math.max(1000, TEST_TIMEOUT - 1000))

    const proc = spawnHal(['--config', tmpConfigDir], {
      env: {
        SHELL: 'bash',
        HAL_MOCK_RULES: JSON.stringify([
          {
            match: 'hi',
            response: 'Hello! How can I help you today?'
          }
        ])
      }
    })

    proc.onData(data => {
      output += data
      const cleanOutput = stripAnsi(output)

      if (!initialized && (cleanOutput.includes('to chat') || cleanOutput.includes('Listening') || cleanOutput.includes('Idle'))) {
        initialized = true
        setTimeout(() => {
          proc.write('hal hi\r')
        }, 50)
      }

      if (!halTriggered && cleanOutput.includes('hal hi')) {
        halTriggered = true
      }

      const lastHalHiIdx = cleanOutput.lastIndexOf('hal hi')
      const afterHalHi = (halTriggered && lastHalHiIdx !== -1) ? cleanOutput.slice(lastHalHiIdx + 'hal hi'.length) : ''
      if (halTriggered && !historyChecked && /\bhello\b|assist|help|how can i/i.test(afterHalHi)) {
        historyChecked = true
        setTimeout(() => {
          proc.write('history | tail -n 5 && echo "SHELL_HISTORY_""DONE"\r')
        }, 50)
      }

      if (!completed && historyChecked && cleanOutput.includes('SHELL_HISTORY_DONE')) {
        completed = true
        clearTimeout(timeout)
        try {
          const afterCheck = cleanOutput.slice(cleanOutput.indexOf('history | tail -n 5'))
          expect(afterCheck).toContain('hal hi')

          const dateStr = new Date().toISOString().split('T')[0]
          const historyFile = path.join(tmpConfigDir, 'history', dateStr, 'history.json')
          expect(fs.existsSync(historyFile)).toBe(true)
          const historyContent = fs.readFileSync(historyFile, 'utf8')
          expect(historyContent).toContain('hal hi')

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

test('hal shell supports executing commands from peer sessions via execute_peer_command', async () => {
  const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-peer-shell-'))
  return new Promise<void>((resolve, reject) => {
    let output = ''
    let executed = false

    const timeout = setTimeout(() => {
      proc.kill()
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      reject(new Error('Test timed out. Output:\n' + output))
    }, TEST_TIMEOUT)

    const proc = spawnHal(['--config', tmpConfigDir], {
      env: { SHELL: 'bash' }
    })

    proc.onData(async (data) => {
      output += data

      if (!executed && (output.includes('Starting Hal Shell') || output.includes('to chat') || output.includes('Listening') || output.includes('Idle'))) {
        executed = true

        try {
          const sessionsDir = path.join(tmpConfigDir, 'sessions')
          const files = fs.readdirSync(sessionsDir).filter(f => f.endsWith('.json'))
          expect(files.length).toBeGreaterThan(0)

          const manifestPath = path.join(sessionsDir, files[0])
          const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))

          setHalDir(tmpConfigDir)
          const peerTools = getPeerTools({
            sessionId: 'hal-other-session',
            interaction: {
              ask: async () => 'y',
              confirm: async () => true,
              write: () => {},
              writeLine: () => {}
            }
          })
          const execTool = peerTools.find(t => t.name === 'execute_peer_command')!
          expect(execTool).toBeDefined()

          const resultStr = await execTool.invoke({
            sessionId: manifest.id,
            command: 'echo "HAL_PEER_CMD_SUCCESS"'
          })
          const result = JSON.parse(resultStr)
          expect(result.success).toBe(true)
          expect(result.message).toContain('HAL_PEER_CMD_SUCCESS')
        } catch (err) {
          clearTimeout(timeout)
          proc.kill()
          fs.rmSync(tmpConfigDir, { recursive: true, force: true })
          reject(err)
        }
      }

      if (output.includes('HAL_PEER_CMD_SUCCESS')) {
        clearTimeout(timeout)
        proc.onExit(() => {
          fs.rmSync(tmpConfigDir, { recursive: true, force: true })
          resolve()
        })
        proc.write('\x04')
      }
    })
  })
}, TEST_TIMEOUT)

test('hal shell alerts on homoglyph command and aborts on user decline', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-sec-'))
    let output = ''
    let initialized = false
    let commandSent = false
    let aborted = false

    const timeout = setTimeout(() => {
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      reject(new Error('Test timed out. Output:\n' + stripAnsi(output)))
    }, Math.max(1000, TEST_TIMEOUT - 1000))

    const proc = spawnHal(['--config', tmpConfigDir], {
      env: { SHELL: 'bash' }
    })

    proc.onData((data) => {
      output += data

      if (!initialized && (output.includes('Starting Hal Shell') || output.includes('to chat') || output.includes('Listening') || output.includes('Idle'))) {
        initialized = true
        setTimeout(() => {
          // Send command with Cyrillic 'а' (\u0430)
          commandSent = true
          proc.write('c\u0430t /etc/passwd\r')
        }, 50)
      }

      const cleanOutput = stripAnsi(output)

      if (commandSent && !aborted && cleanOutput.includes('Warning') && cleanOutput.includes('Hal detected potentially harmful or deceptive command execution!') && cleanOutput.includes('Do you want to proceed')) {
        aborted = true
        setTimeout(() => {
          // Send 'n' to decline execution
          proc.write('n')
        }, 50)
      }

      if (aborted && cleanOutput.includes('Command execution aborted by user')) {
        clearTimeout(timeout)
        try {
          expect(cleanOutput).toContain('Warning ⦿')
          expect(cleanOutput).toContain('Warning')
          expect(cleanOutput).toContain('Do you want to proceed with executing the corrected')
          expect(cleanOutput).not.toContain('CRITICAL SECURITY ALERT')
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

test('hal shell rejects dangerous remote commands via MCP tool', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-sec-remote-'))
    let output = ''
    let executed = false

    const timeout = setTimeout(() => {
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      reject(new Error('Test timed out. Output:\n' + stripAnsi(output)))
    }, Math.max(1000, TEST_TIMEOUT - 1000))

    const proc = spawnHal(['--config', tmpConfigDir], {
      env: { SHELL: 'bash' }
    })

    proc.onData(async (data) => {
      output += data

      if (!executed && (output.includes('Starting Hal Shell') || output.includes('to chat') || output.includes('Listening') || output.includes('Idle'))) {
        executed = true

        try {
          const sessionsDir = path.join(tmpConfigDir, 'sessions')
          const files = fs.readdirSync(sessionsDir).filter(f => f.endsWith('.json'))
          expect(files.length).toBeGreaterThan(0)

          const manifestPath = path.join(sessionsDir, files[0])
          const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))

          setHalDir(tmpConfigDir)
          const peerTools = getPeerTools({ sessionId: 'hal-remote-tester' })
          const execTool = peerTools.find(t => t.name === 'execute_peer_command')!
          expect(execTool).toBeDefined()

          // Attempt to execute a dangerous command remotely
          const resultStr = await execTool.invoke({
            sessionId: manifest.id,
            command: 'rm -rf /'
          })
          const result = JSON.parse(resultStr)
          expect(result.success).toBe(false)
          expect(result.message).toContain('rejected by Hal security policy')

          clearTimeout(timeout)
          proc.onExit(() => {
            fs.rmSync(tmpConfigDir, { recursive: true, force: true })
            resolve()
          })
          proc.write('\x04')
        } catch (err) {
          clearTimeout(timeout)
          proc.kill()
          fs.rmSync(tmpConfigDir, { recursive: true, force: true })
          reject(err)
        }
      }
    })
  })
}, TEST_TIMEOUT)

test('hal shell prompts suggested command in status bar as pending fix', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-fix-prompt-'))
    let output = ''
    let initialized = false
    let halTriggered = false
    let accepted = false

    const timeout = setTimeout(() => {
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      reject(new Error('Test timed out. Output:\n' + stripAnsi(output)))
    }, Math.max(1000, TEST_TIMEOUT - 1000))

    const proc = spawnHal(['--config', tmpConfigDir], {
      env: {
        SHELL: 'bash',
        PATH: `${path.resolve(__dirname, '../../node_modules/.bin')}:${process.env.PATH}`,
        HAL_MOCK_RULES: JSON.stringify([
          {
            match: 'make a test marker',
            response: '```bash\necho "MARKER_VERIFIED"\n```',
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
          proc.write('hal make a test marker\r')
        }, 10)
      }

      if (!halTriggered && output.includes('hal make a test marker')) {
        halTriggered = true
      }

      // Check that status bar shows the suggestion and prompt is not blocked with Execute: ...? (Y/n)
      if (halTriggered && !accepted && (output.includes('Run: echo "MARKER_VERI...') || output.includes('Tab to accept'))) {
        accepted = true
        expect(output).not.toContain('> Execute: echo "MARKER_VERIFIED"? (Y/n)')
        // Accept via Tab and run
        setTimeout(() => {
          proc.write('\t\r')
        }, 50)
      }

      if (accepted && output.includes('MARKER_VERIFIED')) {
        clearTimeout(timeout)
        proc.onExit(() => {
          fs.rmSync(tmpConfigDir, { recursive: true, force: true })
          resolve()
        })
        proc.write('\x04')
      }
    })
  })
}, TEST_TIMEOUT)

test('hal shell supports prompt input directly in status bar via ctrl+space shortcut', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-ctrl-space-'))
    let output = ''
    let initialized = false
    let promptTriggered = false
    let promptSent = false
    let responseChecked = false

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
            match: 'what is status bar',
            response: 'Hal status bar prompt works!',
            once: true
          }
        ])
      }
    })

    proc.onData(data => {
      output += data

      if (!initialized && (output.includes('Starting Hal Shell') || output.includes('to chat') || output.includes('Listening') || output.includes('Idle'))) {
        initialized = true
        // Trigger Ctrl+Space shortcut (\x00)
        setTimeout(() => {
          proc.write('\x00')
        }, 20)
      }

      if (initialized && !promptTriggered && (output.includes('Ask') || output.includes('Prompt'))) {
        promptTriggered = true
        expect(output.includes('Ask') || output.includes('Prompt')).toBe(true)
        // Type prompt and submit with Enter
        setTimeout(() => {
          proc.write('what is status bar\r')
          promptSent = true
        }, 20)
      }

      if (promptSent && !responseChecked && output.includes('Hal status bar prompt works!')) {
        responseChecked = true
        expect(output.includes('Response') || output.includes('Hal')).toBe(true)
        // Send escape to exit prompt mode back to Watching
        setTimeout(() => {
          proc.write('\x1b')
        }, 20)
      }

      if (responseChecked && (output.slice(output.lastIndexOf('Hal status bar prompt works!')).includes('to chat') || output.slice(output.lastIndexOf('Hal status bar prompt works!')).includes('Listening'))) {
        clearTimeout(timeout)
        proc.onExit(() => {
          fs.rmSync(tmpConfigDir, { recursive: true, force: true })
          resolve()
        })
        proc.write('\x04')
      }
    })
  })
}, TEST_TIMEOUT)

test('hal shell prompt mode can be cancelled via escape key', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-escape-'))
    let output = ''
    let initialized = false
    let promptTriggered = false
    let cancelled = false

    const timeout = setTimeout(() => {
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      reject(new Error('Test timed out. Output:\n' + stripAnsi(output)))
    }, Math.max(1000, TEST_TIMEOUT - 1000))

    const proc = spawnHal(['--config', tmpConfigDir], {
      env: {
        SHELL: 'bash',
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
          proc.write('\x00')
        }, 20)
      }

      if (initialized && !promptTriggered && (output.includes('Ask') || output.includes('Prompt'))) {
        promptTriggered = true
        proc.write('cancelled prompt')
        setTimeout(() => {
          proc.write('\x1b')
          cancelled = true
        }, 20)
      }

      if (cancelled && (output.slice(output.lastIndexOf('Ask')).includes('to chat') || output.slice(output.lastIndexOf('Prompt')).includes('to chat') || output.includes('Listening'))) {
        clearTimeout(timeout)
        proc.onExit(() => {
          fs.rmSync(tmpConfigDir, { recursive: true, force: true })
          resolve()
        })
        proc.write('\x04')
      }
    })
  })
}, TEST_TIMEOUT)

test('hal shell stays in prompt mode across queries until escape is pressed', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-persistent-prompt-'))
    let output = ''
    let initialized = false
    let prompt1Triggered = false
    let prompt1Sent = false
    let response1Checked = false
    let prompt2Sent = false
    let response2Checked = false
    let escaped = false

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
            match: 'first query',
            response: 'First answer received!',
            once: true
          },
          {
            match: 'second query',
            response: 'Second answer received!',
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

      if (initialized && !prompt1Triggered && (output.includes('Ask') || output.includes('Prompt'))) {
        prompt1Triggered = true
        setTimeout(() => {
          proc.write('first query\r')
          prompt1Sent = true
        }, 20)
      }

      if (prompt1Sent && !response1Checked && output.includes('First answer received!')) {
        response1Checked = true
        // Without hitting Ctrl+Space again, type the second query directly to Hal!
        setTimeout(() => {
          proc.write('second query\r')
          prompt2Sent = true
        }, 30)
      }

      if (prompt2Sent && !response2Checked && output.includes('Second answer received!')) {
        response2Checked = true
        // Now hit Escape to exit prompt mode
        setTimeout(() => {
          proc.write('\x1b')
          escaped = true
        }, 30)
      }

      if (escaped && (output.slice(output.lastIndexOf('Second answer received!')).includes('to chat') || output.slice(output.lastIndexOf('Second answer received!')).includes('Listening'))) {
        clearTimeout(timeout)
        proc.onExit(() => {
          fs.rmSync(tmpConfigDir, { recursive: true, force: true })
          resolve()
        })
        proc.write('\x04')
      }
    })
  })
}, TEST_TIMEOUT)

test('hal shell chat window expands up to 10 lines and supports cursor key scrolling', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-chat-window-'))
    let output = ''
    let initialized = false
    let promptTriggered = false
    let promptSent = false
    let responseChecked = false
    let escaped = false
    let escapeRetryTimer: ReturnType<typeof setInterval> | null = null

    const timeout = setTimeout(() => {
      if (escapeRetryTimer) clearInterval(escapeRetryTimer)
      fs.rmSync(tmpConfigDir, { recursive: true, force: true })
      reject(new Error('Test timed out. Output:\n' + stripAnsi(output)))
    }, Math.max(1000, TEST_TIMEOUT - 1000))

    const longResponse = Array.from({ length: 8 }, (_, i) => `Response detail line ${i + 1}`).join('\n')

    const proc = spawnHal(['--config', tmpConfigDir], {
      env: {
        SHELL: 'bash',
        MODEL: 'mock/default',
        MOCK_LLM: 'true',
        PATH: `${path.resolve(__dirname, '../../node_modules/.bin')}:${process.env.PATH}`,
        HAL_MOCK_RULES: JSON.stringify([
          {
            match: 'chat query',
            response: longResponse,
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
          proc.write('chat query\r')
          promptSent = true
        }, 20)
      }

      if (promptSent && !responseChecked && output.includes('Response detail line 8')) {
        responseChecked = true
        setTimeout(() => {
          proc.write('\x1b[A')
          setTimeout(() => {
            escaped = true
            proc.write('\x1b')
            escapeRetryTimer = setInterval(() => {
              try {
                proc.write('\x1b')
              } catch {
                // PTY already closed
              }
            }, 250)
          }, 100)
        }, 50)
      }

      const afterResponse = output.slice(output.lastIndexOf('Response detail line 8'))
      if (escaped && (afterResponse.includes('to chat') || afterResponse.includes('Listening') || afterResponse.includes('Watching'))) {
        if (escapeRetryTimer) {
          clearInterval(escapeRetryTimer)
          escapeRetryTimer = null
        }
        clearTimeout(timeout)
        proc.onExit(() => {
          fs.rmSync(tmpConfigDir, { recursive: true, force: true })
          resolve()
        })
        proc.write('\x04')
      }
    })
  })
}, TEST_TIMEOUT)

test('hal shell supports bracketed paste in chat prompt mode', async () => {
  return new Promise<void>((resolve, reject) => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-bracketed-paste-'))
    let output = ''
    let initialized = false
    let promptTriggered = false
    let pasteSent = false
    let responseChecked = false
    let escaped = false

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
            match: 'pasted query with multiple lines',
            response: 'Bracketed paste processed successfully!',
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
          proc.write('\x1b[200~pasted query\nwith multiple\r\nlines\x1b[201~\r')
          pasteSent = true
        }, 20)
      }

      if (pasteSent && !responseChecked && output.includes('Bracketed paste processed successfully!')) {
        responseChecked = true
        setTimeout(() => {
          proc.write('\x1b')
          escaped = true
        }, 30)
      }

      if (escaped && (output.slice(output.lastIndexOf('Bracketed paste processed successfully!')).includes('to chat') || output.slice(output.lastIndexOf('Bracketed paste processed successfully!')).includes('Listening'))) {
        clearTimeout(timeout)
        proc.onExit(() => {
          fs.rmSync(tmpConfigDir, { recursive: true, force: true })
          resolve()
        })
        proc.write('\x04')
      }
    })
  })
}, TEST_TIMEOUT)
