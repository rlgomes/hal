import * as os from 'os'
import * as fs from 'fs'
import { spawn, spawnSync, ChildProcess } from 'child_process'

export interface AudioPlaybackHandle {
  stop: () => void
  promise: Promise<void>
}

export function resolveLinuxAudioCommand(spawnSyncFn: typeof spawnSync = spawnSync): string {
  const candidates = ['paplay', 'aplay', 'pw-play']
  for (const cmd of candidates) {
    try {
      const result = spawnSyncFn('which', [cmd], { stdio: 'ignore' })
      if (result.status === 0) {
        return cmd
      }
    } catch {
      // try next candidate
    }
  }
  return 'aplay'
}

export function playAudioFile(
  filePath: string,
  spawnFn: typeof spawn = spawn,
  spawnSyncFn: typeof spawnSync = spawnSync,
  platform: string = os.platform()
): AudioPlaybackHandle {
  const command = platform === 'darwin' ? 'afplay' : resolveLinuxAudioCommand(spawnSyncFn)
  const args = [filePath]
  let child: ChildProcess | null = null
  let stopped = false

  const promise = new Promise<void>((resolve, reject) => {
    child = spawnFn(command, args, { stdio: 'ignore' })

    child.on('error', (err) => {
      if (!stopped) {
        reject(new Error(`Failed to start audio playback command "${command}": ${err.message}`))
      }
    })

    child.on('close', (code) => {
      try {
        if (fs.existsSync(filePath)) {
          fs.unlinkSync(filePath)
        }
      } catch {
        // cleanup file
      }

      if (stopped || code === 0 || code === null) {
        resolve()
      } else {
        reject(new Error(`Audio playback command "${command}" exited with code ${code}`))
      }
    })
  })

  const stop = () => {
    stopped = true
    if (child && child.pid && !child.killed) {
      try {
        child.kill('SIGTERM')
      } catch {
        // process may have already exited
      }
    }
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath)
      }
    } catch {
      // cleanup file
    }
  }

  return { stop, promise }
}
