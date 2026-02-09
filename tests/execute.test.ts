import { test, expect } from 'vitest'
import { spawn } from 'child_process'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const distIndex = path.resolve(__dirname, '../dist/index.js')

test('jarvis outputs raw command when piped', async () => {
    // We cannot easily force the LLM to output "EXECUTE: ..." without prompting it.
    // So we rely on the system prompt logic restored in previous steps.
    // We ask it to output a command.

    return new Promise<void>((resolve, reject) => {
        const child = spawn('node', [distIndex, 'ignored query'], {
            env: { ...process.env, MOCK_LLM_RESPONSE: 'EXECUTE: echo hello' },
            stdio: ['pipe', 'pipe', 'pipe']
        })

        let stdout = ''
        child.stdout.on('data', (d) => {
            stdout += d.toString()
            console.log('CHUNK:', d.toString())
        })

        child.on('close', (code) => {
            try {
                expect(code).toBe(0)
                // The expected output should be JUST the command if parsed correctly.
                // It might vary: "echo hello" or "echo 'hello'"
                expect(stdout.trim()).toMatch(/^echo ['"]?hello['"]?$/)
                resolve()
            } catch (e) {
                // If it fails, log stdout
                console.log('FAILED STDOUT:', stdout)
                reject(e)
            }
        })

        child.stdin.end()
    })
}, 60000)

test('jarvis outputs normal text when not execute command', async () => {
    return new Promise<void>((resolve, reject) => {
        const child = spawn('node', [distIndex, 'ignored query'], {
            env: { ...process.env, MOCK_LLM_RESPONSE: 'Hello world' },
            stdio: ['pipe', 'pipe', 'pipe']
        })

        let stdout = ''
        child.stdout.on('data', (d) => {
            stdout += d.toString()
        })

        child.on('close', (code) => {
            try {
                expect(code).toBe(0)
                expect(stdout.trim()).toBe('Hello world')
                resolve()
            } catch (e) {
                reject(e)
            }
        })

        child.stdin.end()
    })
}, 60000)
