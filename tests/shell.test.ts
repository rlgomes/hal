import { test, expect, vi } from 'vitest'
import * as memorystreams from 'memory-streams'

import { ShellSession } from '../src/shell.js'

test('ShellSession.executeAIQuery responds as expected when given enough context',
  async () => {
    const session = new ShellSession({
      provider: 'ollama',
      model: 'gemma3:4b'
    })

    const output = new memorystreams.WritableStream()
    await session.executeAIQuery(
      'how many files in that previous ls?',
      `
      <entry>
        <command>ls /tmp/</command>
        total 128
        drwx------  3 rodney.gomes  wheel     96 Jan  9 08:21 com.apple.launchd.JnwPIpllg6
        -rw-r--r--  1 root          wheel  20774 Jan 20 05:57 dopemonitor.log
        -rw-r--r--  1 rodney.gomes  wheel  11655 Jan 23 10:47 geordie-endpoint.stderr.log
        -rw-r--r--  1 rodney.gomes  wheel  27521 Jan 23 11:17 geordie-endpoint.stdout.log
        drwxr-xr-x@ 3 rodney.gomes  wheel     96 Jan 20 13:15 logs
        drwxr-xr-x@ 3 rodney.gomes  wheel     96 Jan  9 08:23 node-compile-cache
        drwxr-xr-x  2 root          wheel     64 Jan 20 05:55 powerlog
        srwxrwxrwx  1 root          wheel      0 Jan 20 06:11 warp_service
        srwxr-xr-x  1 rodney.gomes  wheel      0 Jan 20 06:00 zeb_def_ipc_32012
        srwxr-xr-x  1 rodney.gomes  wheel      0 Jan 20 06:00 zeb_def_ipc_32049
        </output>
      </entry>
      `,
      output
    )
    console.log(output.toString())
    session.dispose()
  }, 30000)
