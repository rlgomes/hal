import { describe, test, expect } from 'vitest'

describe('Skills CLI Integration', () => {
  test('search_skills tool end-to-end', async () => {
    const { jarvis } = await import('./util')
    // We pass the prompt to jarvis and let the LLM use the tool
    const { output, exitCode } = await jarvis({
      args: ['find the find-skills skill from vercel labs']
    })

    expect(exitCode).toBe(0)
    expect(output).toContain('To install a task simply ask "install the skill <owner/repo@skill>"')
    expect(output).toContain('vercel-labs/skills@find-skills')
  }, 60000)

  test('install and list skills tool end-to-end', async () => {
    const { jarvis } = await import('./util')
    const fs = await import('fs')
    const path = await import('path')
    const os = await import('os')
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-test-skills-'))
    
    // We pass the prompt to jarvis and let the LLM use the tool
    const { output: installOutput, exitCode: installExitCode } = await jarvis({
      args: ['--config', tmpConfigDir, 'install the skill vercel-labs/skills@find-skills']
    })

    expect(installExitCode).toBe(0)
    expect(installOutput.toLowerCase()).toContain('install')

    const { output: listOutput, exitCode: listExitCode } = await jarvis({
      args: ['--config', tmpConfigDir, 'what skills do you have?']
    })

    expect(listExitCode).toBe(0)
    expect(listOutput).toContain('find-skills')
    
    fs.rmSync(tmpConfigDir, { recursive: true, force: true })
  }, 120000)
})
