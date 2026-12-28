import {
  describe,
  test,
  expect
} from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { PassThrough } from 'stream'
import { TEST_TIMEOUT } from '../util'
import { setHalDir } from '../../src/config'
import { Brain } from '../../src/brain'
import { executeBrainStream } from '../../src/executor'
import { ConsoleInteractionHandler } from '../../src/interaction'

async function runPromptInDir(tmpDir: string, prompt: string, rules: unknown[], stdinText?: string): Promise<{ output: string, success: boolean }> {
  const prevHal = process.env.HAL_CONFIG
  const prevRules = process.env.HAL_MOCK_RULES
  process.env.HAL_CONFIG = tmpDir
  process.env.HAL_MOCK_RULES = JSON.stringify(rules)
  setHalDir(tmpDir)

  let captured = ''
  const origWrite = process.stdout.write.bind(process.stdout)
  process.stdout.write = ((chunk: string | Uint8Array) => {
    captured += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
    return true
  }) as typeof process.stdout.write

  const input = new PassThrough()
  const out = new PassThrough()
  let sent = false
  out.on('data', c => {
    captured += c.toString()
    if (stdinText && !sent && (captured.includes('?') || captured.includes('(Y/n)') || captured.includes('(y/N)'))) {
      sent = true
      setImmediate(() => input.write(stdinText))
    }
  })
  const interaction = new ConsoleInteractionHandler({ input, output: out })

  const brain = new Brain({ interaction })
  try {
    const success = await executeBrainStream(brain.think(prompt), {
      interactive: true,
      interaction
    })
    return { output: captured, success }
  } finally {
    brain.close()
    interaction.close()
    process.stdout.write = origWrite
    if (prevHal === undefined) delete process.env.HAL_CONFIG
    else process.env.HAL_CONFIG = prevHal
    if (prevRules === undefined) delete process.env.HAL_MOCK_RULES
    else process.env.HAL_MOCK_RULES = prevRules
  }
}

describe('Skills CLI', () => {
  test('search_skills tool end-to-end', async () => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-skills-search-'))

    const { output, success } = await runPromptInDir(tmpConfigDir, 'find a weather skill', [
      {
        match: 'find a weather skill',
        response: {
          tool_calls: [{ name: 'search_skills', args: { query: 'weather' } }]
        },
        once: true
      }
    ])

    expect(success).toBe(true)
    expect(output).toContain('To install a task simply ask "install the skill <owner/repo@skill>"')
    expect(output).toContain('weather')

    fs.rmSync(tmpConfigDir, { recursive: true, force: true })
  }, TEST_TIMEOUT)

  test('install and list skills tool end-to-end', async () => {
    const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-skills-'))
    const tmpConfigDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-test-skills-2-'))

    const { output: installOutput, success: installSuccess } = await runPromptInDir(
      tmpConfigDir,
      'install the skill vercel-labs/skills@find-skills',
      [
        {
          match: 'install the skill',
          response: {
            tool_calls: [{ name: 'install_skill', args: { skill: 'vercel-labs/skills@find-skills' } }]
          },
          once: true
        }
      ],
      'y\n'
    )

    const { output: listOutput, success: listSuccess } = await runPromptInDir(
      tmpConfigDir2,
      'list installed skills',
      [
        {
          match: 'list installed skills',
          response: {
            tool_calls: [{ name: 'list_skills', args: {} }]
          },
          once: true
        }
      ]
    )

    expect(installSuccess).toBe(true)
    expect(installOutput.toLowerCase()).toContain('install')

    expect(listSuccess).toBe(true)
    expect(listOutput).toContain('find-skills')

    fs.rmSync(tmpConfigDir, { recursive: true, force: true })
    fs.rmSync(tmpConfigDir2, { recursive: true, force: true })
  }, TEST_TIMEOUT)
})
