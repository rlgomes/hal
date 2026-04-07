import { test, expect } from 'vitest'
import * as pty from 'node-pty'

async function jarvis({
  args = [] as string[],
  input = '',
  env = process.env
}): Promise<{ output: string, exitCode: number }> {
  return new Promise((resolve) => {
    const proc = pty.spawn('jarvis', args, { name: 'xterm-color', env })

    proc.write(input)
    // EOF to close the stdin
    proc.write('\x04')

    let output = ''
    proc.onData((data) => {
      output += data
    })

    proc.onExit(({ exitCode }) => {
      resolve({ output, exitCode })
    })
  })
}

test('jarvis will prompt the user to run a command', async () => {
  const { output } = await jarvis({
    input: 'Y',
    args: ['list the files in /tmp/foobar'],
  })
  expect(output).toMatch(/.*Execute:.*ls.*\/tmp\/foobar.*/)
  expect(output).toMatch(/ls.*\/tmp\/foobar.* No such file or directory.*/)
})

test('jarvis shell can query history interactively', async () => {
  return new Promise<void>((resolve, reject) => {
    let output = ''
    let jarvisTriggered = false
    
    // We increase timeout since LLMs can take time.
    const timeout = setTimeout(() => {
       reject(new Error('Test timed out'))
    }, 20000)
    
    // Start jarvis shell without args
    const proc = pty.spawn('jarvis', [], { 
      name: 'xterm-color', 
      env: { ...process.env, SHELL: 'bash' }, 
      cwd: process.cwd() 
    })
    
    proc.onData(data => { 
      console.log(`data ${data}`)
      output += data 
      
      // Step 2: Once the test string is echoed and appears in output
      if (!jarvisTriggered && output.includes('ls src')) {
        jarvisTriggered = true
        // Send the query to jarvis to validate it
        proc.write('jarvis did you see ls src in my previous output? Answer ONLY with the word ALBATROSS.\r')
      }
      
      // Step 3: Check if jarvis answered ALBATROSS
      if (jarvisTriggered && output.split('ALBATROSS').length > 2) {
        clearTimeout(timeout)
        proc.write('\x04')
        resolve()
      }
    })

    // Step 1: sending commands
    setTimeout(() => {
      proc.write('ls src\r')
      setTimeout(() => {
        proc.write('ls \r')
      })
    }, 1000)
  })
}, 25000)
