import { describe, test, expect } from 'vitest'

describe('Skills CLI Integration', () => {
  test('search_skills tool end-to-end', async () => {
    const { jarvis } = await import('./util')
    // We pass the prompt to jarvis and let the LLM use the tool
    const { output, exitCode } = await jarvis({
      args: ['find me a skill check the weather']
    })

    expect(exitCode).toBe(0)
    console.log(output)
    //expect(output).toMatch(/skills\.sh/i)
    // Expect it to find some git-related skill (the exact name may vary but 'git' will be there)
    //expect(output.toLowerCase()).toContain('git')
  }, 60000)
})
