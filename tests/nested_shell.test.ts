import { test, expect } from 'vitest'
import { spawn } from 'child_process'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const distIndex = path.resolve(__dirname, '../dist/index.js')

test('prevent nested jarvis shells', async () => {
  return new Promise<void>((resolve, reject) => {
    const child = spawn('node', [distIndex], {
      env: { ...process.env, JARVIS_SHELL: '1' },
      stdio: ['pipe', 'pipe', 'pipe']
    })

    let stderr = ''
    child.stderr.on('data', (d) => stderr += d.toString())

    child.on('close', (code) => {
      try {
        expect(code).toBe(1)
        expect(stderr).toContain('Nested Jarvis shell sessions are not supported')
        resolve()
      } catch (e) {
        reject(e)
      }
    })

    // Close stdin immediately to signal no input
    child.stdin.end()
  })
}, 10000)
