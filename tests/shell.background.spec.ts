import { test, expect } from 'vitest'

import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

import { jarvis, TEST_TIMEOUT } from './util'

test('jarvis can run background tasks and list them', async () => {
  const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-test-bg-'))
  await jarvis({
    args: ['--config', tmpConfigDir, 'run "sleep 10" in the background'],
  })
  const list = await jarvis({
    args: ['--config', tmpConfigDir, 'list the background tasks'],
  })

  expect(list.output).toMatch(/sleep 10/)

  fs.rmSync(tmpConfigDir, { recursive: true, force: true })
}, TEST_TIMEOUT)
