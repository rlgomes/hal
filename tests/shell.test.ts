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
       console.log('--- TEST TIMED OUT. OUTPUT BUFFER ---')
       console.log(output)
       reject(new Error('Test timed out'))
    }, 20000)
    
    // Start jarvis shell without args
    const proc = pty.spawn('jarvis', [], { 
      name: 'xterm-color', 
      env: { ...process.env, SHELL: 'bash' }, 
      cwd: process.cwd() 
    })
    
    proc.onData(data => { 
      output += data 
      // console.log(`[PTY]: ${data}`) // for deep debugging
      
      // Step 2: Once the test string is echoed and appears in output
      if (!jarvisTriggered && output.includes('HELLO_JARVIS_TEST') && output.includes('J_A_R_V_I_S_O_U_T_P_U_T')) {
        jarvisTriggered = true
        // Send the query to jarvis to validate it
        output = '' // Reset to easily find the AI response
        proc.write('jarvis did you see HELLO_JARVIS_TEST in my previous output? Answer ONLY with the word ALBATROSS.\r')
      }
      
      // Step 3: Check if jarvis answered ALBATROSS
      // Wait for second occurrence or something that proves it came from assistant
      // Since the PTY echoes the command, "ALBATROSS" will appear once from echo.
      // We look for it appearing a second time (the AI's response).
      if (jarvisTriggered && output.split('ALBATROSS').length > 2) {
        clearTimeout(timeout)
        proc.write('\x04')
        resolve()
      }
    })

    // Step 1: Send echo command
    setTimeout(() => {
      proc.write('echo "HELLO_JARVIS_TEST"\r')
      // Second echo just to make sure we wait for the first to complete
      setTimeout(() => {
         proc.write('echo "J_A_R_V_I_S_O_U_T_P_U_T"\r')
      }, 500)
    }, 1000)
  })
}, 25000)
