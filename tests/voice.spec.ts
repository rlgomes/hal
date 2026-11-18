import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  vi
} from 'vitest'
import * as path from 'path'
import * as os from 'os'
import * as fs from 'fs'
import {
  cleanTextForSpeech,
  VoiceDaemon
} from '../src/voice/daemon'
import { VoiceClient } from '../src/voice/client'
import { getVoiceTools } from '../src/tools/voice'
import { getVoiceConfig } from '../src/config'
import { executeBrainStream } from '../src/executor'
import { BrainResponse } from '../src/brain'

describe('Voice Service & Tools', () => {
  const testDir = path.join(os.tmpdir(), `hal-voice-test-${Date.now()}`)
  const testSocket = path.join(testDir, 'test-voice.sock')
  const testPid = path.join(testDir, 'test-voice.pid')
  const originalHalConfig = process.env.HAL_CONFIG
  let daemon: VoiceDaemon | null = null
  let client: VoiceClient | null = null

  beforeAll(async () => {
    fs.mkdirSync(testDir, { recursive: true })
    process.env.HAL_CONFIG = testDir
    daemon = new VoiceDaemon(testSocket, testPid)
    await daemon.start()
    client = new VoiceClient(testSocket, testPid)
  })

  afterAll(() => {
    if (originalHalConfig !== undefined) {
      process.env.HAL_CONFIG = originalHalConfig
    } else {
      delete process.env.HAL_CONFIG
    }
    if (daemon) {
      daemon.shutdown()
    }
    if (fs.existsSync(testDir)) {
      try {
        fs.rmSync(testDir, { recursive: true, force: true })
      } catch {
        // ignore
      }
    }
  })

  describe('cleanTextForSpeech', () => {
    it('strips ANSI color escape codes', () => {
      const input = '\x1b[32mHello\x1b[0m \x1b[1mWorld\x1b[0m'
      expect(cleanTextForSpeech(input)).toBe('Hello World')
    })

    it('omits markdown code blocks and keeps surrounding text', () => {
      const input = 'Here is the output:\n```bash\nnpm install kokoro-js\n```\nAll done!'
      expect(cleanTextForSpeech(input)).toBe('Here is the output: code block omitted All done!')
    })

    it('cleans inline code and urls', () => {
      const input = 'Run `git status` at https://github.com'
      expect(cleanTextForSpeech(input)).toBe('Run git status at link')
    })
  })

  describe('VoiceConfig', () => {
    it('resolves default voice configuration with speakResponses false', () => {
      const config = getVoiceConfig({})
      expect(config.enabled).toBe(true)
      expect(config.speakResponses).toBe(false)
      expect(config.defaultVoice).toBe('bm_george')
      expect(config.speed).toBe(1.0)
    })

    it('enables speakResponses when set in config', () => {
      const config1 = getVoiceConfig({ voice: { speak_responses: true } })
      expect(config1.speakResponses).toBe(true)

      const config2 = getVoiceConfig({ voice: { speakResponses: true } })
      expect(config2.speakResponses).toBe(true)
    })

    it('respects custom voice and speed', () => {
      const config = getVoiceConfig({
        voice: {
          defaultVoice: 'am_michael',
          speed: 1.2
        }
      })
      expect(config.defaultVoice).toBe('am_michael')
      expect(config.speed).toBe(1.2)
    })
  })

  describe('VoiceTools', () => {
    it('exports speak and stop_speaking tools', () => {
      const tools = getVoiceTools()
      expect(tools.length).toBe(2)

      const names = tools.map((t) => t.name)
      expect(names).toContain('speak')
      expect(names).toContain('stop_speaking')
    })

    it('invokes stop_speaking tool successfully', async () => {
      const tools = getVoiceTools()
      const stopTool = tools.find((t) => t.name === 'stop_speaking')
      expect(stopTool).toBeDefined()
      if (!stopTool) return

      const result = await stopTool.invoke({})
      expect(result).toBe('Audio playback stopped.')
    })
  })

  describe('VoiceDaemon & VoiceClient IPC', () => {
    it('reports daemon status correctly via client', async () => {
      if (!client) throw new Error('Client not initialized')
      const status = await client.getStatus()

      expect(status.running).toBe(true)
      expect(status.pid).toBe(process.pid)
      expect(status.defaultVoice).toBe('bm_george')
      expect(status.isSpeaking).toBe(false)
      expect(status.queueLength).toBe(0)
    })

    it('handles stop command gracefully', async () => {
      if (!client) throw new Error('Client not initialized')
      const res = await client.stop()
      expect(res.success).toBe(true)
    })
  })

  describe('Automatic Voice Response Execution', () => {
    it('does not voice response when speakResponses is false', async () => {
      async function* mockStream(): AsyncGenerator<BrainResponse> {
        yield { type: 'content', value: 'Hello there, Dave.' }
      }

      const speakSpy = vi.spyOn(VoiceClient.prototype, 'speak').mockResolvedValue({ id: '1', success: true })

      await executeBrainStream(mockStream(), {
        interactive: false,
        voice: { speakResponses: false }
      })

      expect(speakSpy).not.toHaveBeenCalled()
      speakSpy.mockRestore()
    })

    it('voices response when speakResponses is true and interactive', async () => {
      async function* mockStream(): AsyncGenerator<BrainResponse> {
        yield { type: 'content', value: 'I am completely operational.' }
      }

      const speakSpy = vi.spyOn(VoiceClient.prototype, 'speak').mockResolvedValue({ id: '2', success: true })

      await executeBrainStream(mockStream(), {
        interactive: true,
        voice: { speakResponses: true, defaultVoice: 'bm_george' }
      })

      expect(speakSpy).toHaveBeenCalledWith(
        'I am completely operational.',
        expect.objectContaining({ voice: 'bm_george' })
      )
      speakSpy.mockRestore()
    })
  })
})
