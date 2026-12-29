import * as pty from 'node-pty'
import * as os from 'os'
import * as path from 'path'
import * as fs from 'fs'

export const TEST_TIMEOUT = process.env.TEST_TIMEOUT
  ? parseInt(process.env.TEST_TIMEOUT, 10)
  : (process.env.CI ? 300_000 : 20_000)

export function isMockLLM(): boolean {
  if (process.env.REAL_LLM === 'true' || process.env.MOCK_LLM === 'false') {
    return false
  }
  return process.env.MOCK_LLM === 'true' || process.env.CI === 'true'
}

function getCoverageDir(): string {
  const dir = process.env.NODE_V8_COVERAGE
    ? path.resolve(process.env.NODE_V8_COVERAGE)
    : path.resolve(process.cwd(), 'coverage/tmp')
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true })
  }
  return dir
}

export function getTestEnv(extraEnv: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env
  }
  if (process.env.NODE_V8_COVERAGE) {
    env.NODE_V8_COVERAGE = getCoverageDir()
  }
  delete env.HAL_SHELL
  delete env.HAL_SHELL_SOCKET
  delete env.HAL_SHELL_TOKEN
  delete env.HAL_SESSION_ID
  delete env.HAL_CONFIG
  delete env.HAL_CONFIG_FILE
  delete env.HAL_CONVERSATIONS_DIR
  delete env.HAL_HISTORY_DIR
  delete env.HAL_SESSIONS_DIR
  delete env.HAL_ORIGINAL_ZDOTDIR
  delete env.HISTFILE
  delete env.ZDOTDIR
  return {
    ...env,
    ...extraEnv
  }
}

export function spawnHal(args: string[] = [], options: pty.IPtyForkOptions = {}) {
  const hasConfigArg = args.includes('--config') || args.includes('-c')
  const env = getTestEnv(options.env)
  let fallbackTmpDir: string | null = null

  if (!hasConfigArg && !env.HAL_CONVERSATIONS_DIR) {
    fallbackTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-isolated-'))
    env.HAL_CONVERSATIONS_DIR = path.join(fallbackTmpDir, 'conversations')
    if (!env.HAL_HISTORY_DIR) {
      env.HAL_HISTORY_DIR = path.join(fallbackTmpDir, 'history')
    }
    if (!env.HAL_SESSIONS_DIR) {
      env.HAL_SESSIONS_DIR = path.join(fallbackTmpDir, 'sessions')
    }
  }

  const proc = pty.spawn('hal', args, {
    name: 'xterm-color',
    cwd: process.cwd(),
    ...options,
    env
  })

  if (fallbackTmpDir) {
    const dirToClean = fallbackTmpDir
    proc.onExit(() => {
      fs.rmSync(dirToClean, { recursive: true, force: true })
    })
  }

  return proc
}

export async function hal({
  args = [] as string[],
  input = '',
  env = process.env
}: {
  args?: string[],
  input?: string,
  env?: NodeJS.ProcessEnv
} = {}): Promise<{ output: string, exitCode: number }> {
  return new Promise((resolve) => {
    const proc = spawnHal(args, { env })

    proc.write(input)
    // EOF to close the stdin
    proc.write('\x04')

    let output = ''
    proc.onData((data) => {
      output += data
    })

    proc.onExit(({ exitCode }) => {
      resolve({ output, exitCode })
    })
  })
}

export function exitShellGracefully(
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
  sendEof()
  const retryInterval = setInterval(sendEof, 35)
  const termTimer = setTimeout(() => {
    if (!finished) {
      try {
        proc.kill('SIGTERM')
      } catch {
        // already exited
      }
    }
  }, 250)
  const forceKillTimer = setTimeout(() => {
    clearInterval(retryInterval)
    clearTimeout(termTimer)
    if (!finished) {
      finished = true
      try {
        proc.kill('SIGKILL')
      } catch {
        // already exited
      }
      onDone()
    }
  }, 600)

  proc.onExit(() => {
    clearInterval(retryInterval)
    clearTimeout(termTimer)
    clearTimeout(forceKillTimer)
    if (!finished) {
      finished = true
      onDone()
    }
  })
}
