import { defineConfig } from 'vitest/config'

const testTimeout = process.env.TEST_TIMEOUT
  ? parseInt(process.env.TEST_TIMEOUT, 10)
  : (process.env.CI ? 300 * 1000 : 120 * 1000)

export default defineConfig({
  test: {
    globals: false,
    environment: 'node',
    include: ['tests/**/*.test.ts', 'tests/**/*.spec.ts'],
    reporters: ['verbose'],
    silent: true,
    onConsoleLog: () => false,
    watch: false,
    fileParallelism: false,
    testTimeout,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'text-summary'],
      thresholds: {
        lines: 95
      }
    }
  },
})
