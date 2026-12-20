import { execSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { ESLint } from 'eslint'
import tseslint from 'typescript-eslint'
import { build } from 'tsup'
import { safetyPlugin } from './eslint-safety-plugin.mjs'

const startTime = performance.now()
const binDir = 'node_modules/.bin'
const binLink = `${binDir}/hal`

const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const baseVersion = pkg.version || '0.1.0'
let gitCommit = 'unknown'
let isDevBuild = true
try {
  gitCommit = execSync('git rev-parse --short HEAD', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  let exactTag = ''
  try {
    exactTag = execSync('git describe --tags --exact-match HEAD', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    // Not on an exact tag
  }
  const dirty = execSync('git status --porcelain', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().length > 0
  if (exactTag === `v${baseVersion}` && !dirty) {
    isDevBuild = false
  }
} catch {
  // Ignore when building outside a git repository
  isDevBuild = false
}
const buildVersion = isDevBuild ? `${baseVersion}-dev+${gitCommit}` : baseVersion
const builtAt = new Date().toISOString()

console.log('Checking for duplicate class members and infinite recursion...')
const eslint = new ESLint({
  overrideConfigFile: true,
  overrideConfig: [
    {
      files: ['src/**/*.ts'],
      languageOptions: {
        parser: tseslint.parser,
        sourceType: 'module'
      },
      plugins: {
        '@typescript-eslint': tseslint.plugin,
        'hal-safety': safetyPlugin
      },
      rules: {
        '@typescript-eslint/no-dupe-class-members': 'error',
        'hal-safety/no-infinite-self-recursion': 'error',
        'no-unreachable-loop': 'error'
      }
    }
  ]
})
const results = await eslint.lintFiles(['src/**/*.ts'])
const errors = results.filter((r) => r.errorCount > 0)
if (errors.length > 0) {
  const formatter = await eslint.loadFormatter('stylish')
  console.error(formatter.format(errors))
  process.exit(1)
}

console.log('Bundling src/index.ts...')
await build({
  entry: ['src/index.ts'],
  format: ['esm'],
  target: 'node22',
  clean: true,
  sourcemap: true,
  silent: true,
  define: {
    __HAL_BUILD_VERSION__: JSON.stringify(buildVersion),
    __HAL_BUILD_COMMIT__: JSON.stringify(gitCommit),
    __HAL_BUILD_TIME__: JSON.stringify(builtAt),
    __HAL_BUILD_IS_DEV__: JSON.stringify(isDevBuild),
  },
})

console.log('Copying config and linking hal binary...')
copyFileSync('src/config.yaml', 'dist/config.yaml')
chmodSync('dist/index.js', 0o755)
mkdirSync(binDir, { recursive: true })
rmSync(binLink, { force: true })
symlinkSync('../../dist/index.js', binLink)

console.log(`Build succeeded in ${Math.round(performance.now() - startTime)}ms`)
