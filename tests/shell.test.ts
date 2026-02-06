import { describe, test, expect, vi } from 'vitest'
import * as memorystreams from 'memory-streams'
import { ShellSession } from '../src/shell.js'

describe('ShellSession tests', () => {
  test('executeAIQuery responds as expected when given enough context',
    async () => {
      const session = new ShellSession()
      const output = new memorystreams.WritableStream()
      await session.executeAIQuery(
        'how many files in that previous ls?',
        `
        <entry>
          <input>ls /tmp/</input>
          <output>
          total 128
          drwx------  3 rodney.gomes  wheel     96 Jan  9 08:21 com.apple.launchd.JnwPIpllg6
          -rw-r--r--  1 root          wheel  20774 Jan 20 05:57 dopemonitor.log
          -rw-r--r--  1 rodney.gomes  wheel  11655 Jan 23 10:47 geordie-endpoint.stderr.log
          -rw-r--r--  1 rodney.gomes  wheel  27521 Jan 23 11:17 geordie-endpoint.stdout.log
          drwxr-xr-x@ 3 rodney.gomes  wheel     96 Jan 20 13:15 logs
          drwxr-xr-x@ 3 rodney.gomes  wheel     96 Jan  9 08:23 node-compile-cache
          srwxr-xr-x  1 rodney.gomes  wheel      0 Jan 20 06:00 zeb_def_ipc_32012
          srwxr-xr-x  1 rodney.gomes  wheel      0 Jan 20 06:00 zeb_def_ipc_32049
          </output>
        </entry>
        `,
        output
      )
      expect(parseInt(output.toString())).toBeGreaterThanOrEqual(5)
      session.dispose()
    }, 60000)

  test('executeAIQuery can be prompted to identify items within the terminal history',
    async () => {
      const session = new ShellSession()
      const output = new memorystreams.WritableStream()
      await session.executeAIQuery(
        'what is the name of the largest file in the previous ls?',
        `
        <entry>
          <input>ls -l node_modules/ora </input>
          <output>
          total 80
          -rw-rw-r-- 1 rlgomes rlgomes 8582 Jan 20 19:37 index.js
          -rw-rw-r-- 1 rlgomes rlgomes 1117 Jan 20 19:37 license
          drwxrwxr-x 3 rlgomes rlgomes 4096 Jan 20 19:37 node_modules
          -rw-rw-r-- 1 rlgomes rlgomes 1021 Jan 20 19:37 package.json
          -rw-rw-r-- 1 rlgomes rlgomes 6419 Jan 20 19:37 readme.md
          </output>
        </entry>
        <entry>
          <input>touch /tmp/foobar</input>
          <output></output>
        </entry>
        `,
        output
      )
      expect(output.toString()).toEqual('index.js')
      session.dispose()
    }, 60000)

  test('executeAIQuery can be aborted with AbortSignal', async () => {
    const session = new ShellSession()
    const output = new memorystreams.WritableStream()
    const controller = new AbortController()

    const promise = session.executeAIQuery(
      'write a very long story about dinosaurs',
      '',
      output,
      controller.signal
    )

    // Abort shortly after starting
    setTimeout(() => {
      controller.abort()
    }, 1)

    try {
      await promise
      expect.fail('Should have thrown AbortError')
    } catch (e) {
      console.log('Caught error:', e.name, e.message)
      if (e.message === 'Should have thrown AbortError') throw e
      expect(e.name).toBe('AbortError')
    }

    session.dispose()
  })
})
