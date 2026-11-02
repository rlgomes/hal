import { defineConfig, configDefaults } from 'vitest/config'
import * as path from 'path'
import * as fs from 'fs'
import * as os from 'os'

const isCoverage = process.argv.includes('--coverage')
const coverageDir = path.resolve(process.cwd(), 'coverage/tmp')
if (isCoverage) {
  if (!fs.existsSync(coverageDir)) {
    fs.mkdirSync(coverageDir, { recursive: true })
  }
  process.env.NODE_V8_COVERAGE = coverageDir
}

const isMock = process.env.REAL_LLM !== 'true' && process.env.MOCK_LLM !== 'false' && (
  process.env.MOCK_LLM === 'true' || process.env.CI === 'true' || process.env.GITHUB_ACTIONS === 'true'
)
if (isMock) {
  const mockBinDir = path.join(os.tmpdir(), 'hal-mock-bin')
  const npxPath = path.join(mockBinDir, 'npx')
  if (!fs.existsSync(mockBinDir)) {
    fs.mkdirSync(mockBinDir, { recursive: true })
  }
  const script = [
    '#!/bin/sh',
    'if [ "$1" = "skills" ]; then',
    '  case "$2" in',
    '    find)',
    '      echo "Install with npx skills add <owner/repo@skill>"',
    '      echo "vercel-labs/skills@find-skills - weather and $3"',
    '      exit 0',
    '      ;;',
    '    add)',
    '      echo "Installed $4"',
    '      exit 0',
    '      ;;',
    '    ls)',
    '      echo "vercel-labs/skills@find-skills"',
    '      exit 0',
    '      ;;',
    '    update)',
    '      echo "Updated skills"',
    '      exit 0',
    '      ;;',
    '    remove)',
    '      echo "Removed $3"',
    '      exit 0',
    '      ;;',
    '  esac',
    'fi',
    'exit 0',
    ''
  ].join('\n')
  fs.writeFileSync(npxPath, script, { mode: 0o755 })
  const currentPath = process.env.PATH || ''
  if (!currentPath.startsWith(`${mockBinDir}:`)) {
    process.env.PATH = `${mockBinDir}:${currentPath}`
  }
}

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
      reporter: ['text', 'text-summary', 'html'],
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
