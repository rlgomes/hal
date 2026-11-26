import {
  defineConfig,
  configDefaults
} from 'vitest/config'
import * as path from 'path'
import * as fs from 'fs'

const isCoverage = process.argv.includes('--coverage')
const coverageDir = path.resolve(process.cwd(), 'coverage/tmp')
const mockBinDir = path.resolve(import.meta.dirname ?? process.cwd(), 'tests/bin')
const mockNotificationsBinDir = path.resolve(import.meta.dirname ?? process.cwd(), 'tests/bin-notifications')
const isMockNpx = process.env.MOCK_NPX === 'true' || (
  process.env.MOCK_NPX !== 'false' && (process.env.CI === 'true' || process.env.GITHUB_ACTIONS === 'true')
)
const isMockNotifications = process.env.MOCK_NOTIFICATIONS !== 'false'
const testTimeout = process.env.TEST_TIMEOUT
  ? parseInt(process.env.TEST_TIMEOUT, 10)
  : (process.env.CI ? 300 * 1000 : 120 * 1000)

if (isCoverage) {
  if (!fs.existsSync(coverageDir)) {
    fs.mkdirSync(coverageDir, { recursive: true })
  }
  process.env.NODE_V8_COVERAGE = coverageDir

  process.on('exit', () => {
    const reportPath = path.resolve(process.cwd(), 'coverage/index.html')
    if (fs.existsSync(reportPath)) {
      console.log(`\nCoverage report: file://${reportPath}\n`)
    }
  })
}

if (isMockNpx) {
  const currentPath = process.env.PATH || ''
  if (!currentPath.startsWith(`${mockBinDir}:`)) {
    process.env.PATH = `${mockBinDir}:${currentPath}`
  }
}

if (isMockNotifications) {
  const currentPath = process.env.PATH || ''
  if (!currentPath.split(':').includes(mockNotificationsBinDir)) {
    process.env.PATH = `${mockNotificationsBinDir}:${currentPath}`
  }
}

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
    env: isCoverage ? {
      NODE_V8_COVERAGE: coverageDir
    } : {},
    include: ['tests/**/*.test.ts', 'tests/**/*.spec.ts'],
    reporters: ['verbose'],
    silent: true,
    onConsoleLog: () => false,
    watch: false,
    fileParallelism: false,
    testTimeout,
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'html'],
      exclude: [
        ...configDefaults.coverage.exclude,
        'tests/**'
      ],
      thresholds: {
        lines: 98
      }
    }
  },
})
