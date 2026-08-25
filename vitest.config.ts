import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    globals: false,
    environment: 'node',
    include: ['tests/**/*.test.ts','tests/**/*.spec.ts'],
    reporters: ['verbose'],
    watch: false,
    fileParallelism: false,
    testTimeout: 120 * 1000, // 120s
    coverage: {
      provider: 'v8',
      thresholds: {
        lines: 90,
        functions: 90,
        branches: 90,
        statements: 90
      }
    }
  },
})
