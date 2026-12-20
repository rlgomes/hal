import { describe, expect, it } from 'vitest'
import { Linter } from 'eslint'
import tseslint from 'typescript-eslint'
import { safetyPlugin } from '../scripts/eslint-safety-plugin.mjs'

const lintCode = (code: string) => {
  const linter = new Linter()
  return linter.verify(code, [
    {
      files: ['**/*.ts'],
      languageOptions: {
        parser: tseslint.parser,
        sourceType: 'module'
      },
      plugins: {
        'hal-safety': safetyPlugin
      },
      rules: {
        'hal-safety/no-infinite-self-recursion': 'error'
      }
    }
  ], 'test.ts')
}

describe('hal-safety/no-infinite-self-recursion', () => {
  it('flags method calling itself with identical unmodified arguments', () => {
    const messages = lintCode(`
      class ShellSession {
        private isDiagnosticsShortcut(chunk: string): boolean {
          if (this.isDiagnosticsShortcut(chunk)) {
            return true
          }
          return false
        }
      }
    `)
    expect(messages).toHaveLength(1)
    expect(messages[0].ruleId).toBe('hal-safety/no-infinite-self-recursion')
  })

  it('flags function calling itself with identical unmodified arguments', () => {
    const messages = lintCode(`
      function compute(value: number): number {
        return compute(value)
      }
    `)
    expect(messages).toHaveLength(1)
    expect(messages[0].ruleId).toBe('hal-safety/no-infinite-self-recursion')
  })

  it('flags zero-argument method calling itself without mutating this', () => {
    const messages = lintCode(`
      class Worker {
        run() {
          return this.run()
        }
      }
    `)
    expect(messages).toHaveLength(1)
    expect(messages[0].ruleId).toBe('hal-safety/no-infinite-self-recursion')
  })

  it('allows recursion when arguments change', () => {
    const messages = lintCode(`
      function countdown(n: number): number {
        if (n <= 0) return 0
        return countdown(n - 1)
      }
    `)
    expect(messages).toHaveLength(0)
  })

  it('allows recursion when a parameter is mutated before the call', () => {
    const messages = lintCode(`
      function normalize(value: string): string {
        value = value.trim()
        return normalize(value)
      }
    `)
    expect(messages).toHaveLength(0)
  })

  it('allows zero-argument method recursion when this is mutated', () => {
    const messages = lintCode(`
      class Retrier {
        attempts = 0
        run(): void {
          if (this.attempts >= 3) return
          this.attempts += 1
          this.run()
        }
      }
    `)
    expect(messages).toHaveLength(0)
  })
})
