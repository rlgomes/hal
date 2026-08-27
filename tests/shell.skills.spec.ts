import { describe, test, expect } from 'vitest'

describe('Skills CLI Integration', () => {
  test('search_skills tool end-to-end', async () => {
    const { jarvis } = await import('./util')
    // We pass the prompt to jarvis and let the LLM use the tool
    const { output, exitCode } = await jarvis({
      args: ['find a weather skill']
    })

    expect(exitCode).toBe(0)
    expect(output).toContain('To install a task simply ask "install the skill <owner/repo@skill>"')
    expect(output).toContain('weather')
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

    const tmpConfigDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-test-skills-2-'))

    const { output: listOutput, exitCode: listExitCode } = await jarvis({
      args: ['--config', tmpConfigDir2, 'list installed skills']
    })

    expect(listExitCode).toBe(0)
    expect(listOutput).toContain('find-skills')

    fs.rmSync(tmpConfigDir, { recursive: true, force: true })
    fs.rmSync(tmpConfigDir2, { recursive: true, force: true })
  }, 120000)
})
