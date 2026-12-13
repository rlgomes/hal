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
delete process.env.HAL_SESSION_ID
delete process.env.HAL_TAB_STATE_DIR
delete process.env.HAL_VIM_HELPER
delete process.env.HAL_VIM_SESSION_INTERVAL
delete process.env.HAL_VIM_RESTORE_SWAP
delete process.env.HAL_VIM_RESTORING
delete process.env.HAL_CONFIG
delete process.env.HAL_CONFIG_FILE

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
      autoAttachSubprocess: true,
      reporter: ['text-summary', 'html'],
      exclude: [
        ...configDefaults.coverage.exclude,
        'tests/**'
      ],
      thresholds: {
        lines: 95
      }
    }
  },
})
