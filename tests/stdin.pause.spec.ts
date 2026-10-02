import { describe, it, expect } from 'vitest'
import { Brain } from '../src/brain'

describe('stdin behavior', () => {
  it('does not pause process.stdin when autonomous brain completes', async () => {
    process.stdin.resume()
    expect(process.stdin.isPaused()).toBe(false)

    // Mock isTTY to simulate interactive shell environment
    const origIsTTY = process.stdin.isTTY
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true })

    try {
      const brain = new Brain({ autonomous: true })
      const stream = brain.think('test')
      for await (const res of stream) {
        if (res.type === 'error') throw new Error(res.value)
      }

      // Check if process.stdin got paused!
      expect(process.stdin.isPaused()).toBe(false)
    } finally {
      Object.defineProperty(process.stdin, 'isTTY', { value: origIsTTY, configurable: true })
    }
  }, 30000)

  it('does not pause process.stdin when RoutineScheduler executes a routine', async () => {
    const { RoutineScheduler } = await import('../src/routines/scheduler')
    const scheduler = new RoutineScheduler({ notificationEnabled: false })

    process.stdin.resume()
    expect(process.stdin.isPaused()).toBe(false)

    const origIsTTY = process.stdin.isTTY
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true })

    try {
      const routine = {
        id: 'test-echo-routine',
        title: 'Echo Hello World',
        cadence: '*/5 * * * *',
        objective: 'Run echo hello world',
        steps: ['echo "hello world"']
      }

      await scheduler.executeRoutine(routine)

      expect(process.stdin.isPaused()).toBe(false)
    } finally {
      Object.defineProperty(process.stdin, 'isTTY', { value: origIsTTY, configurable: true })
    }
  })
})

