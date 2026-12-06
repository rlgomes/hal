import { chmodSync, copyFileSync, mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { build } from 'tsup'

const startTime = performance.now()
const binDir = 'node_modules/.bin'
const binLink = `${binDir}/hal`

console.log('Bundling src/index.ts...')
await build({
  entry: ['src/index.ts'],
  format: ['esm'],
  target: 'node22',
  external: ['@huggingface/transformers'],
  clean: true,
  sourcemap: true,
  silent: true,
})

console.log('Copying config and linking hal binary...')
copyFileSync('src/config.yaml', 'dist/config.yaml')
chmodSync('dist/index.js', 0o755)
mkdirSync(binDir, { recursive: true })
rmSync(binLink, { force: true })
symlinkSync('../../dist/index.js', binLink)

console.log(`Build succeeded in ${Math.round(performance.now() - startTime)}ms`)
