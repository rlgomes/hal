import { describe, test, expect } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { hal, TEST_TIMEOUT } from './util'

describe('Skills CLI', () => {
  test('search_skills tool end-to-end', async () => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-skills-search-'))

    // We pass the prompt to hal and let the LLM use the tool
    const { output, exitCode } = await hal({
      args: ['--config', tmpConfigDir, 'find a weather skill']
    })

    expect(exitCode).toBe(0)
    expect(output).toContain('To install a task simply ask "install the skill <owner/repo@skill>"')
    expect(output).toContain('weather')

    fs.rmSync(tmpConfigDir, { recursive: true, force: true })
  }, TEST_TIMEOUT)

  test('install and list skills tool end-to-end', async () => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-skills-'))
    const tmpConfigDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-skills-2-'))

    // We pass the prompt to hal and let the LLM use the tool
    const [
      { output: installOutput, exitCode: installExitCode },
      { output: listOutput, exitCode: listExitCode }
    ] = await Promise.all([
      hal({
        args: ['--config', tmpConfigDir, 'install the skill vercel-labs/skills@find-skills']
      }),
      hal({
        args: ['--config', tmpConfigDir2, 'list installed skills']
      })
    ])

    expect(installExitCode).toBe(0)
    expect(installOutput.toLowerCase()).toContain('install')

    expect(listExitCode).toBe(0)
    expect(listOutput).toContain('find-skills')

    fs.rmSync(tmpConfigDir, { recursive: true, force: true })
    fs.rmSync(tmpConfigDir2, { recursive: true, force: true })
  }, TEST_TIMEOUT)
})
