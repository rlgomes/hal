import {
  test,
  expect
} from 'vitest'

import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import stripAnsi from 'strip-ansi'

import {
  hal,
  spawnHal,
  TEST_TIMEOUT
} from '../util'
import { setHalDir } from '../../src/config'
import { getPeerTools } from '../../src/tools/peers'
import { isPasswordPromptText } from '../../src/security'

function exitShellGracefully(
  proc: ReturnType<typeof spawnHal>,
  onDone: () => void
): void {
  let finished = false
  const sendEof = () => {
    try {
      proc.write('\x04')
    } catch {
      // PTY already closed
    }
  }
  const retryInterval = setInterval(sendEof, 75)
  const forceKillTimer = setTimeout(() => {
    clearInterval(retryInterval)
    if (!finished) {
      finished = true
      try {
        proc.kill('SIGKILL')
      } catch {
        // already exited
      }
      onDone()
    }
  }, 1500)

  proc.onExit(() => {
    clearInterval(retryInterval)
    clearTimeout(forceKillTimer)
    if (!finished) {
      finished = true
      onDone()
    }
  })

  setTimeout(sendEof, 10)
}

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
          const peerTools = getPeerTools({ sessionId: 'hal-other-session' })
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

      if (!initialized && (cleanOutput.includes('Starting Hal Shell') || cleanOutput.includes('to chat'))) {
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

      if (!initialized && (cleanOutput.includes('Starting Hal Shell') || cleanOutput.includes('to chat'))) {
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

      if (helpSent && !clearSent && cleanOutput.includes('/reload - Restart Hal in place') && cleanOutput.includes('/help - Show available slash commands')) {
        clearSent = true
        setTimeout(() => {
          proc.write('/clear\r')
        }, 20)
      }

      if (clearSent && !completed) {
        const afterHelp = cleanOutput.slice(cleanOutput.lastIndexOf('/reload - Restart Hal in place'))
        const lastAskIdx = afterHelp.lastIndexOf('Ask ⦿')
        const postClear = lastAskIdx >= 0 ? afterHelp.slice(lastAskIdx) : ''
        if (lastAskIdx >= 0 && postClear.includes('> ') && !postClear.includes('old cleared answer')) {
          completed = true
          clearTimeout(timeout)
          const rotatedFile = path.join(tmpConversationsDir, `${today}.1.log`)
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

test('hal keeps running a prompt after Escape and reopens the dialog when the result is ready', async () => {
  const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-bg-prompt-'))

  return new Promise<void>((resolve, reject) => {
    let output = ''
    let openedPrompt = false
    let submittedQuery = false
    let escapedWhileThinking = false
    let sawMinimizedThinking = false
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

      if (escapedWhileThinking && !completed && cleanOutput.includes('There are 2 other Hal sessions active.') && cleanOutput.includes('Ask ⦿')) {
        completed = true
        clearTimeout(timeout)
        try {
          expect(sawMinimizedThinking).toBe(true)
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
          proc.write('read -s -p "Password: " pw && echo "" && echo "PW_LEN=${#pw}"\r')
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
