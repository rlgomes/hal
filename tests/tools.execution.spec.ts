import {
  describe,
  it,
  expect,
  vi
} from 'vitest'
import { getExecutionTools } from '../src/tools/execution'
import { executeBrainStream } from '../src/executor'
import { BrainResponse } from '../src/brain'

describe('Execution Tools', () => {
  it('returns execute_command tool which echoes the command to be executed', async () => {
    const tools = getExecutionTools()
    expect(tools.length).toBe(1)
    const execTool = tools[0]
    expect(execTool.name).toBe('execute_command')

    const result = await execTool.invoke({ command: 'echo "hello"' })
    expect(result).toBe('echo "hello"')
  })

  it('automatically executes allowed commands without prompting for confirmation', async () => {
    const originalIsTTY = process.stdin.isTTY
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true })

    try {
      async function* mockStream(): AsyncGenerator<BrainResponse> {
        yield { type: 'command', value: 'whoami' }
      }

      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
      const success = await executeBrainStream(mockStream(), {
        interactive: true,
        permissions: { auto_run: ['whoami'] }
      })

      expect(success).toBe(true)
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('> Auto-executing:'))
      logSpy.mockRestore()
    } finally {
      Object.defineProperty(process.stdin, 'isTTY', { value: originalIsTTY, configurable: true })
    }
  })
})
