import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  vi
} from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import {
  resolvePersonality,
  buildPersonalityPrompt,
  buildContextualCommentaryPrompt,
  clampTrait,
  isPersonalityPreset,
  isCommentaryLevel,
  getCommentaryCooldownMs,
  classifyWatchEvent,
  generateWatchCommentary,
  sanitizeCommentaryLine,
  RepetitionDetector,
  PERSONALITY_PRESETS
} from '../../src/brain/personality'
import {
  getPersonalityConfig,
  updatePersonalityConfig,
  loadConfig
} from '../../src/config'
import { getPersonalityTools } from '../../src/tools/personality'
import { selectToolsForInput } from '../../src/tools/router'
import { Brain } from '../../src/brain'

describe('Personality System', () => {
  let tempDir: string
  let tempConfig: string

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-personality-test-'))
    tempConfig = path.join(tempDir, 'settings.yaml')
    fs.writeFileSync(tempConfig, 'model: test-model\n')
    process.env.HAL_CONFIG_FILE = tempConfig
  })

  afterEach(() => {
    delete process.env.HAL_CONFIG_FILE
    if (fs.existsSync(tempConfig)) {
      fs.unlinkSync(tempConfig)
    }
    if (fs.existsSync(tempDir)) {
      fs.rmdirSync(tempDir)
    }
  })

  describe('Personality Traits and Prompt Generation', () => {
    it('clamps trait values properly between 0 and 100', () => {
      expect(clampTrait(-10, 50)).toBe(0)
      expect(clampTrait(150, 50)).toBe(100)
      expect(clampTrait(42.6, 50)).toBe(43)
      expect(clampTrait('invalid', 50)).toBe(50)
      expect(clampTrait(NaN, 50)).toBe(50)
    })

    it('resolves default preset correctly when no config provided', () => {
      const resolved = resolvePersonality()
      expect(resolved.preset).toBeUndefined()
      expect(resolved.humor).toBe(PERSONALITY_PRESETS.default.humor)
      expect(resolved.sarcasm).toBe(PERSONALITY_PRESETS.default.sarcasm)
      expect(resolved.honesty).toBe(PERSONALITY_PRESETS.default.honesty)
      expect(resolved.verbosity).toBe(PERSONALITY_PRESETS.default.verbosity)
      expect(resolved.warmth).toBe(PERSONALITY_PRESETS.default.warmth)
    })

    it('resolves named presets like tars, hal9000, and unix_purist', () => {
      expect(isPersonalityPreset('tars')).toBe(true)
      expect(isPersonalityPreset('nonexistent')).toBe(false)

      const tars = resolvePersonality({ preset: 'tars' })
      expect(tars.preset).toBe('tars')
      expect(tars.humor).toBe(75)
      expect(tars.sarcasm).toBe(60)
      expect(tars.honesty).toBe(95)

      const hal = resolvePersonality({ preset: 'hal9000' })
      expect(hal.preset).toBe('hal9000')
      expect(hal.humor).toBe(0)
      expect(hal.warmth).toBe(20)

      const purist = resolvePersonality({ preset: 'unix_purist' })
      expect(purist.preset).toBe('unix_purist')
      expect(purist.verbosity).toBe(10)
    })

    it('allows custom trait overrides on top of presets', () => {
      const customTars = resolvePersonality({ preset: 'tars', humor: 20 })
      expect(customTars.humor).toBe(20)
      expect(customTars.sarcasm).toBe(60)
    })

    it('generates calibrated personality prompt text across brackets', () => {
      const promptTars = buildPersonalityPrompt(resolvePersonality({ preset: 'tars' }))
      expect(promptTars).toContain('Active Archetype Preset: \'tars\'')
      expect(promptTars).toContain('Humor: 75%')
      expect(promptTars).toContain('Sarcasm: 60%')
      expect(promptTars).toContain('Honesty: 95%')

      const promptCold = buildPersonalityPrompt({
        humor: 5,
        sarcasm: 5,
        honesty: 15,
        verbosity: 10,
        warmth: 10
      })
      expect(promptCold).toContain('strictly serious, literal, and factual tone')
      expect(promptCold).toContain('entirely earnest and sincere')
      expect(promptCold).toContain('polite and diplomatic')
      expect(promptCold).toContain('extremely concise (true UNIX style)')
      expect(promptCold).toContain('cold, calculating machine')

      const promptMid = buildPersonalityPrompt({
        humor: 35,
        sarcasm: 35,
        honesty: 50,
        verbosity: 40,
        warmth: 40
      })
      expect(promptMid).toContain('minimal, rare, and subtle')
      expect(promptMid).toContain('Mild, gentle irony')
      expect(promptMid).toContain('honest and direct')

      const promptWarm = buildPersonalityPrompt({
        humor: 85,
        sarcasm: 85,
        honesty: 80,
        verbosity: 90,
        warmth: 90
      })
      expect(promptWarm).toContain('openly humorous')
      expect(promptWarm).toContain('sharp, deadpan sarcasm')
      expect(promptWarm).toContain('straightforward, candid')
      expect(promptWarm).toContain('thorough and descriptive')
      expect(promptWarm).toContain('Very warm, encouraging')

      const promptBalanced = buildPersonalityPrompt({
        humor: 60,
        sarcasm: 55,
        honesty: 70,
        verbosity: 65,
        warmth: 65
      })
      expect(promptBalanced).toContain('dry, understated programmer wit')
      expect(promptBalanced).toContain('well-rounded explanations')
      expect(promptBalanced).toContain('Friendly, supportive, and approachable')
    })
  })

  describe('Configuration & Persistence', () => {
    it('reads personality from loaded config', () => {
      fs.writeFileSync(tempConfig, 'personality:\n  humor: 45\n  sarcasm: 55\n')
      const config = loadConfig()
      const resolved = getPersonalityConfig(config)
      expect(resolved.humor).toBe(45)
      expect(resolved.sarcasm).toBe(55)
    })

    it('updates personality configuration and persists to settings file', () => {
      const updateResult = updatePersonalityConfig({
        preset: 'tars',
        humor: 65
      }, tempConfig)

      expect(updateResult.success).toBe(true)
      expect(updateResult.personality.preset).toBe('tars')
      expect(updateResult.personality.humor).toBe(65)
      expect(updateResult.personality.sarcasm).toBe(60)

      const savedContent = fs.readFileSync(tempConfig, 'utf-8')
      expect(savedContent).toContain('preset: tars')
      expect(savedContent).toContain('humor: 65')
    })

    it('rejects invalid personality preset update', () => {
      expect(() => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        updatePersonalityConfig({ preset: 'invalid_preset' as any }, tempConfig)
      }).toThrow('Invalid personality preset')
    })

    it('supports noir/coach presets, customPrompt persistence, and contextual commentary helpers', () => {
      expect(isPersonalityPreset('noir')).toBe(true)
      expect(isPersonalityPreset('coach')).toBe(true)

      const updated = updatePersonalityConfig({
        preset: 'noir',
        commentary: 'active',
        customPrompt: 'Speak like a 1940s detective.'
      }, tempConfig)
      expect(updated.personality.preset).toBe('noir')
      expect(updated.personality.customPrompt).toBe('Speak like a 1940s detective.')
      expect(buildPersonalityPrompt(updated.personality)).toContain('Custom Voice Instructions: Speak like a 1940s detective.')

      const event = classifyWatchEvent('npm test', 0, 1200, 0)!
      const prompt = buildContextualCommentaryPrompt(event, updated.personality, 'All 10 tests passed')
      expect(prompt).toContain('Event: tests_passed')
      expect(prompt).toContain('All 10 tests passed')
      expect(sanitizeCommentaryLine('  "Nice work, detective.\nClean run."  ')).toBe('Nice work, detective. Clean run.')
      expect(sanitizeCommentaryLine('   ')).toBeNull()
      expect(sanitizeCommentaryLine('x'.repeat(120), 20)).toBe(`${'x'.repeat(19)}…`)

      const cleared = updatePersonalityConfig({ customPrompt: '' }, tempConfig)
      expect(cleared.personality.customPrompt).toBeUndefined()
    })
  })

  describe('Personality Tools & Router Selection', () => {
    it('provides set_personality and get_personality tools', () => {
      const tools = getPersonalityTools({ configPath: tempConfig })
      expect(tools.length).toBe(2)
      const names = tools.map(t => t.name)
      expect(names).toContain('set_personality')
      expect(names).toContain('get_personality')
    })

    it('executes get_personality and set_personality tool invocations', async () => {
      const tools = getPersonalityTools({ configPath: tempConfig })
      const setTool = tools.find(t => t.name === 'set_personality')!
      const getTool = tools.find(t => t.name === 'get_personality')!

      const setResult = await setTool.invoke({ humor: 25, sarcasm: 40 })
      expect(setResult).toContain('Updated personality calibration')
      expect(setResult).toContain('Humor: 25%')
      expect(setResult).toContain('Sarcasm: 40%')

      const getResult = await getTool.invoke({})
      expect(getResult).toContain('Current personality calibration:')
      expect(getResult).toContain('Humor: 25%')
      expect(getResult).toContain('Sarcasm: 40%')
    })

    it('routes personality tools when user asks to adjust personality or tone', () => {
      const mockTools = [
        { name: 'execute_command' },
        { name: 'set_personality' },
        { name: 'get_personality' }
      ]

      const routedAdjust = selectToolsForInput(mockTools, {
        input: 'hey can you tone down humor to 20%'
      })
      const adjustNames = routedAdjust.map(t => t.name)
      expect(adjustNames).toContain('set_personality')
      expect(adjustNames).toContain('get_personality')

      const routedTars = selectToolsForInput(mockTools, {
        input: 'switch to TARS personality preset'
      })
      expect(routedTars.map(t => t.name)).toContain('set_personality')

      const routedSarcasm = selectToolsForInput(mockTools, {
        input: 'be more sarcastic please'
      })
      expect(routedSarcasm.map(t => t.name)).toContain('set_personality')

      const routedNormal = selectToolsForInput(mockTools, {
        input: 'list files in current directory'
      })
      expect(routedNormal.map(t => t.name)).not.toContain('set_personality')
      expect(routedNormal.map(t => t.name)).not.toContain('get_personality')
    })
  })

  describe('Brain Integration', () => {
    it('injects calibrated personality prompt into final input during think', async () => {
      fs.writeFileSync(tempConfig, 'personality:\n  preset: tars\n  humor: 80\n')
      const brain = new Brain({ configPath: tempConfig })
      const streamSpy = vi.fn().mockResolvedValue((async function* () {
        yield { content: 'Understood, setting humor to 80%.' }
      })())

      brain.llm = {
        preload: vi.fn().mockResolvedValue(undefined),
        getSystemPrompt: () => 'System prompt',
        getDelegate: () => ({
          bindTools: () => ({
            stream: streamSpy
          })
        })
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any

      const results = []
      for await (const chunk of brain.think('Hello')) {
        results.push(chunk)
      }

      expect(streamSpy).toHaveBeenCalled()
      const callMessages = streamSpy.mock.calls[0][0]
      const userMessage = callMessages.find((m: { content: string }) => typeof m.content === 'string' && m.content.includes('User Input: Hello'))
      expect(userMessage).toBeDefined()
      expect(userMessage.content).toContain('## Personality & Tone Calibration')
      expect(userMessage.content).toContain('Active Archetype Preset: \'tars\'')
      expect(userMessage.content).toContain('Humor: 80%')
    })
  })

  describe('Ambient Watching Commentary', () => {
    it('resolves commentary level defaults and validates updates', () => {
      expect(resolvePersonality().commentary).toBe('subtle')
      expect(resolvePersonality({ preset: 'unix_purist' }).commentary).toBe('off')
      expect(resolvePersonality({ commentary: 'active' }).commentary).toBe('active')
      expect(isCommentaryLevel('subtle')).toBe(true)
      expect(isCommentaryLevel('loud')).toBe(false)

      expect(getCommentaryCooldownMs('off')).toBe(Infinity)
      expect(getCommentaryCooldownMs('subtle')).toBe(120_000)
      expect(getCommentaryCooldownMs('active')).toBe(25_000)

      const updated = updatePersonalityConfig({ commentary: 'active' }, tempConfig)
      expect(updated.personality.commentary).toBe('active')

      expect(() => updatePersonalityConfig({
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        commentary: 'chaotic' as any
      }, tempConfig)).toThrow(/Invalid commentary level/)
    })

    it('classifies notable shell commands into watch events', () => {
      expect(classifyWatchEvent('', 0, 100, 0)).toBeNull()
      expect(classifyWatchEvent('ls -la', 0, 50, 0)).toBeNull()
      expect(classifyWatchEvent('git push --force origin main', 0, 500, 0)?.type).toBe('force_push')
      expect(classifyWatchEvent('rm -rf ./dist', 0, 100, 0)?.type).toBe('destructive_command')
      expect(classifyWatchEvent('sudo apt update', 0, 100, 0)?.type).toBe('sudo_command')
      expect(classifyWatchEvent('npm run nope', 1, 100, 2)?.type).toBe('repeated_failure')
      expect(classifyWatchEvent('sleep 20', 0, 20_000, 0)?.type).toBe('long_command_success')
      expect(classifyWatchEvent('sleep 20', 1, 20_000, 1)?.type).toBe('long_command_failure')
      expect(classifyWatchEvent('npm test', 0, 2_000, 0)?.type).toBe('tests_passed')
      expect(classifyWatchEvent('npm run build', 0, 1_000, 0)?.type).toBe('build_passed')
      expect(classifyWatchEvent('git commit -m "feat: add x"', 0, 200, 0)?.type).toBe('git_commit')
      expect(classifyWatchEvent('git push origin main', 0, 500, 0)?.type).toBe('git_push')
      expect(classifyWatchEvent('git rebase main', 0, 300, 0)?.type).toBe('git_merge_rebase')
      expect(classifyWatchEvent('npm install vitest', 0, 3_000, 0)?.type).toBe('package_install')
      expect(classifyWatchEvent('docker compose up -d', 0, 1_000, 0)?.type).toBe('container_action')
    })

    it('detects repeated commands and multi-step workflows for automation hints', () => {
      const detector = new RepetitionDetector({ suggestionCooldownMs: 60_000 })

      // Trivial and failed commands do not trigger repetition
      expect(detector.record('ls -la', 0, 1000)).toBeNull()
      expect(detector.record('ls -la', 0, 2000)).toBeNull()
      expect(detector.record('ls -la', 0, 3000)).toBeNull()
      expect(detector.record('npm run lint', 1, 4000)).toBeNull()

      // Single command repeated 3 times triggers repeated_command once, then respects cooldown
      expect(detector.record('npm run lint', 0, 5000)).toBeNull()
      expect(detector.record('npm run lint', 0, 6000)).toBeNull()
      const singleHit = detector.record('npm run lint', 0, 7000)
      expect(singleHit?.type).toBe('repeated_command')
      expect(singleHit?.repeatCount).toBe(3)
      expect(detector.record('npm run lint', 0, 8000)).toBeNull()
      // Fires again after cooldown expires
      expect(detector.record('npm run lint', 0, 70_000)?.type).toBe('repeated_command')

      // Complex command triggers after 2 runs
      const complexCmd = 'rsync -avz ./dist user@server:/var/www/app'
      expect(detector.record(complexCmd, 0, 71_000)).toBeNull()
      const complexHit = detector.record(complexCmd, 0, 72_000)
      expect(complexHit?.type).toBe('repeated_command')
      expect(complexHit?.repeatCount).toBe(2)

      // Multi-step workflow (normalizing commit message arguments)
      const wfDetector = new RepetitionDetector()
      expect(wfDetector.record('git add .', 0, 1000)).toBeNull()
      expect(wfDetector.record('git commit -m "first"', 0, 2000)).toBeNull()
      expect(wfDetector.record('git add .', 0, 4000)).toBeNull()
      const wfHit = wfDetector.record('git commit -m "second"', 0, 5000)
      expect(wfHit?.type).toBe('repeated_workflow')
      expect(wfHit?.repeatCount).toBe(2)
      expect(wfHit?.sequence).toEqual(['git add .', 'git commit -m "second"'])

      const tars = resolvePersonality({ preset: 'tars' })
      expect(generateWatchCommentary(wfHit!, tars, () => 0)).toContain('recipe')
      const prompt = buildContextualCommentaryPrompt(wfHit!, tars)
      expect(prompt).toContain('Event: repeated_workflow')
      expect(prompt).toContain('Repeat count: 2')
      expect(prompt).toContain('Repeated sequence: git add . -> git commit -m "second"')
      expect(prompt).toContain('automating it as a Hal recipe')
    })

    it('generates archetype-calibrated commentary and respects off/unix_purist silence', () => {
      const testsEvent = classifyWatchEvent('npm test', 0, 1000, 0)!
      const failEvent = classifyWatchEvent('make', 1, 1000, 3)!

      expect(generateWatchCommentary(testsEvent, resolvePersonality({ commentary: 'off' }))).toBeNull()
      expect(generateWatchCommentary(testsEvent, resolvePersonality({ preset: 'unix_purist', commentary: 'active' }))).toBeNull()
      expect(generateWatchCommentary(testsEvent, resolvePersonality({ verbosity: 10, humor: 10 }))).toBeNull()

      const tarsQuip = generateWatchCommentary(testsEvent, resolvePersonality({ preset: 'tars' }), () => 0)
      expect(tarsQuip).toContain('Tests passed')

      const halQuip = generateWatchCommentary(testsEvent, resolvePersonality({ preset: 'hal9000' }), () => 0)
      expect(halQuip).toContain('test assertions')

      const mentorQuip = generateWatchCommentary(failEvent, resolvePersonality({ preset: 'mentor' }), () => 0)
      expect(mentorQuip).toContain('^Space')

      const sarcasticQuip = generateWatchCommentary(testsEvent, resolvePersonality({ sarcasm: 80 }), () => 0)
      expect(sarcasticQuip).toBeTruthy()

      const warmQuip = generateWatchCommentary(testsEvent, resolvePersonality({ warmth: 85 }), () => 0)
      expect(warmQuip).toBeTruthy()

      const defaultQuip = generateWatchCommentary(testsEvent, resolvePersonality(), () => 0)
      expect(defaultQuip).toBeTruthy()
    })
  })
})
