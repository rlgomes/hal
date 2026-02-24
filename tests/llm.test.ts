import { test, expect } from 'vitest'

import { LLM } from '../src/llm'
import { Cerebellum } from '../src/agents/cerebellum'

const llm = new LLM({
  model: 'ollama/qwen3:1.7b'
})

async function streamToString(stream: any) {
  let fullResponse = ""
  for await (const chunk of stream) {
    if (typeof chunk === 'string') {
      fullResponse += chunk
    } else if (chunk.content) {
      fullResponse += chunk.content
    }
  }
  return fullResponse
}

test('LLM.chat should return a stream from local Ollama', async () => {
  const agent = new Cerebellum(llm)
  const stream = await agent.process('echo back the words "Hello World"')
  const response = await streamToString(stream)
  expect(response.length).toBeGreaterThan(0)
  expect(response).toMatch('Hello World')
})

test('LLM.chat respond with counts when prompted', async () => {
  const history = `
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
    `

  const agent = new Cerebellum(llm)
  const stream = await agent.process('how many files in that previous ls?', { history })
  const response = await streamToString(stream)
  expect(parseInt(response)).toBeGreaterThanOrEqual(3)
})

test('LLM.chat can be prompted to identify a name with a list of entries', async () => {
  const history = `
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
    `

  const agent = new Cerebellum(llm)
  const stream = await agent.process('what is the name of the file with the .md extension in the previous ls', { history })
  const response = await streamToString(stream)
  expect(response).toEqual('readme.md')
})

test('LLM.chat can be aborted with AbortSignal', async () => {
  const controller = new AbortController()
  const agent = new Cerebellum(llm)
  const promise = agent.process('write a very long story about dinosaurs', { signal: controller.signal })

  // Abort shortly after starting
  setTimeout(() => {
    controller.abort()
  }, 10)

  try {
    await promise
    const stream = await promise
    // need to read the stream to trigger the abort
    await streamToString(stream)
    expect.fail('Should have thrown AbortError')
  } catch (e) {
    if ((e as Error).message === 'Should have thrown AbortError') throw e
    // It might be AbortError or similar
    expect((e as Error).name === 'AbortError' || (e as Error).message.includes('abort')).toBe(true)
  }
})
