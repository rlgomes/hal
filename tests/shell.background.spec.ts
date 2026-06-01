import { test, expect } from 'vitest'

import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

import { jarvis } from './util'

test('jarvis can run background tasks and list them', async () => {
  const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-test-bg-'))
  const result1 = await jarvis({
    args: ['--config', tmpConfigDir, 'run "sleep 15" in the background'],
  })
  console.log('Result 1:', result1.output)

  const list = await jarvis({
    args: ['--config', tmpConfigDir, 'list the background tasks'],
  })
  console.log('List Result:', list.output)

  expect(list.output).toMatch(/sleep 15/)

  fs.rmSync(tmpConfigDir, { recursive: true, force: true })
}, 45000)
