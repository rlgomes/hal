import * as pty from 'node-pty'
import * as path from 'path'
import * as fs from 'fs'

export const TEST_TIMEOUT = process.env.TEST_TIMEOUT
  ? parseInt(process.env.TEST_TIMEOUT, 10)
  : (process.env.CI ? 300_000 : 120_000)

export function isMockLLM(): boolean {
  if (process.env.REAL_LLM === 'true') {
    return false
  }
  return process.env.MOCK_LLM === 'true' || process.env.CI === 'true' || process.env.GITHUB_ACTIONS === 'true'
}

export function getCoverageDir(): string {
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
  delete env.HAL_SESSION_ID
  delete env.HAL_CONFIG
  delete env.HAL_CONFIG_FILE
  delete env.HAL_ORIGINAL_ZDOTDIR
  delete env.HISTFILE
  delete env.ZDOTDIR
  return {
    ...env,
    ...extraEnv
  }
}

export function spawnHal(args: string[] = [], options: pty.IPtyForkOptions = {}) {
  const env = getTestEnv(options.env)
  return pty.spawn('hal', args, {
    name: 'xterm-color',
    cwd: process.cwd(),
    ...options,
    env
  })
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

