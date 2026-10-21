import { defineConfig } from 'vitest/config'
import * as path from 'path'
import * as fs from 'fs'

const coverageDir = path.resolve(process.cwd(), 'coverage/tmp')
if (!fs.existsSync(coverageDir)) {
  fs.mkdirSync(coverageDir, { recursive: true })
}
process.env.NODE_V8_COVERAGE = coverageDir

const testTimeout = process.env.TEST_TIMEOUT
  ? parseInt(process.env.TEST_TIMEOUT, 10)
  : (process.env.CI ? 300 * 1000 : 120 * 1000)

// Clear Hal shell environment variables so running tests inside Hal does not interfere
delete process.env.HAL_SHELL
delete process.env.HAL_SHELL_SOCKET
delete process.env.HAL_SESSION_ID
delete process.env.HAL_CONFIG
delete process.env.HAL_CONFIG_FILE

export default defineConfig({
  test: {
    globals: false,
    environment: 'node',
    env: {
      NODE_V8_COVERAGE: coverageDir
    },
    include: ['tests/**/*.test.ts', 'tests/**/*.spec.ts'],
    reporters: ['verbose'],
    silent: true,
    onConsoleLog: () => false,
    watch: false,
    fileParallelism: false,
    testTimeout,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'text-summary', 'html'],
      thresholds: {
        lines: 95
      }
    }
  },
})
