import { describe, it, expect } from 'vitest'
import { getExecutionTools } from '../src/tools/execution'

describe('Execution Tools (src/tools/execution.ts)', () => {
  it('returns execute_command tool which echoes the command to be executed', async () => {
    const tools = getExecutionTools()
    expect(tools.length).toBe(1)
    const execTool = tools[0]
    expect(execTool.name).toBe('execute_command')

    const result = await execTool.invoke({ command: 'echo "hello"' })
    expect(result).toBe('echo "hello"')
  })
})
