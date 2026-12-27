import {
  defineConfig,
  configDefaults
} from 'vitest/config'
import * as path from 'path'
import * as fs from 'fs'

const isCoverage = process.argv.includes('--coverage')
const mockBinDir = path.resolve(import.meta.dirname ?? process.cwd(), 'tests/bin')
const testTimeout = process.env.TEST_TIMEOUT
  ? parseInt(process.env.TEST_TIMEOUT, 10)
  : (process.env.CI ? 300 * 1000 : 20 * 1000)

if (isCoverage) {
  process.on('exit', () => {
    const reportPath = path.resolve(process.cwd(), 'coverage/index.html')
    if (fs.existsSync(reportPath)) {
      console.log(`\nCoverage report: file://${reportPath}\n`)
    }
  })
}

const currentPath = process.env.PATH || ''
if (!currentPath.split(':').includes(mockBinDir)) {
  process.env.PATH = `${mockBinDir}:${currentPath}`
}

// Clear Hal shell environment variables so running tests inside Hal does not interfere
delete process.env.HAL_SHELL
delete process.env.HAL_SHELL_SOCKET
delete process.env.HAL_SHELL_TOKEN
delete process.env.HAL_SESSION_ID
delete process.env.HAL_TAB_STATE_DIR
delete process.env.HAL_VIM_HELPER
delete process.env.HAL_VIM_SESSION_INTERVAL
delete process.env.HAL_VIM_RESTORE_SWAP
delete process.env.HAL_VIM_RESTORING
delete process.env.HAL_CONFIG
delete process.env.HAL_CONFIG_FILE

// Default to mock LLM for fast local runs unless explicitly overridden (MOCK_LLM=false or REAL_LLM=true)
if (process.env.MOCK_LLM === undefined && process.env.REAL_LLM !== 'true') {
  process.env.MOCK_LLM = 'true'
}

export default defineConfig({
  test: {
    globals: false,
    environment: 'node',
    include: ['tests/**/*.test.ts', 'tests/**/*.spec.ts'],
    reporters: ['verbose'],
    silent: true,
    onConsoleLog: () => false,
    watch: false,
    fileParallelism: true,
    maxWorkers: 3,
    testTimeout,
    coverage: {
      provider: 'v8',
      autoAttachSubprocess: true,
      reporter: ['text-summary', 'html'],
      exclude: [
        ...configDefaults.coverage.exclude,
        'tests/**',
        'scripts/**'
      ],
      thresholds: {
        lines: 95
      }
    }
  },
})
