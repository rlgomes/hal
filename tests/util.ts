import * as pty from 'node-pty'

export const TEST_TIMEOUT = process.env.TEST_TIMEOUT
  ? parseInt(process.env.TEST_TIMEOUT, 10)
  : (process.env.CI ? 120_000 : 60_000)

export async function jarvis({
  args = [] as string[],
  input = '',
  env = process.env
}: {
  args?: string[],
  input?: string,
  env?: NodeJS.ProcessEnv
} = {}): Promise<{ output: string, exitCode: number }> {
  return new Promise((resolve) => {
    const testEnv = {
      ...env, 
      NODE_V8_COVERAGE: env.NODE_V8_COVERAGE || './coverage/tmp'
    }

    const proc = pty.spawn('jarvis', args, { name: 'xterm-color', env: testEnv })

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

