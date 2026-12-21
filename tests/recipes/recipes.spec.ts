import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  vi
} from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { Command } from 'commander'
import {
  RecipeManager,
  RecipeRunResult,
  detectLinuxPackageManager,
  ensureDefaultRecipes,
  extractRecipeParams,
  formatRecipeCompletionMessage,
  getDefaultRecipes,
  getRecipeLogPath,
  matchRecipeForRunIntent,
  normalizeRecipeName,
  resolveRecipeCommand,
  runRecipeInBackground,
  runRecipeSync
} from '../../src/recipes'
import { getRecipeTools } from '../../src/tools/recipes'
import { selectToolsForInput } from '../../src/tools/router'
import { isRoutineCreationIntent } from '../../src/routines/prompts'
import {
  parseParamPairs,
  registerRecipesCommands
} from '../../src/recipes/cli'
import { Brain } from '../../src/brain'
import {
  InteractionHandler,
  ConsoleInteractionHandler
} from '../../src/interaction'
import {
  getHalDir,
  initHal,
  setHalDir
} from '../../src/config'

function createMockInteraction(confirmResult: boolean): InteractionHandler & { confirmedPrompts: string[] } {
  const confirmedPrompts: string[] = []
  return {
    confirmedPrompts,
    async ask() {
      return confirmResult ? 'y' : 'n'
    },
    async confirm(promptText: string) {
      confirmedPrompts.push(promptText)
      return confirmResult
    },
    write() {},
    writeLine() {}
  }
}

describe('recipes', () => {
  let tmpDir: string
  let origHalDir: string

  beforeEach(() => {
    origHalDir = getHalDir()
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-recipes-test-'))
    setHalDir(tmpDir)
  })

  afterEach(() => {
    setHalDir(origHalDir)
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('normalizes names and extracts/resolves <param> slots', async () => {
    expect(normalizeRecipeName('Upgrade Brew Packages!')).toBe('upgrade-brew-packages')
    expect(extractRecipeParams('make deploy ENV=<env> SERVICE=<service> TARGET=<env>')).toEqual(['env', 'service'])

    const recipe = {
      name: 'deploy',
      description: 'Deploy a service',
      command: 'make deploy ENV=<env> SERVICE=<service>'
    }

    const missing = resolveRecipeCommand(recipe, { env: 'staging' })
    expect(missing.missingParams).toEqual(['service'])

    const resolved = resolveRecipeCommand(recipe, { env: 'prod', service: 'api' })
    expect(resolved.missingParams).toEqual([])
    expect(resolved.command).toBe('make deploy ENV=prod SERVICE=api')

    const injected = resolveRecipeCommand(recipe, { env: 'prod; rm -rf /', service: "a'b" })
    expect(injected.command).toBe("make deploy ENV='prod; rm -rf /' SERVICE='a'\\''b'")

    const manager = new RecipeManager()
    const deniedTools = Object.fromEntries(getRecipeTools({
      recipeManager: manager,
      interaction: {
        ask: async () => null,
        confirm: async () => false,
        write: () => {},
        writeLine: () => {}
      }
    }).map(t => [t.name, t]))
    await expect(deniedTools.save_recipe.invoke({
      name: 'bad',
      description: 'bad',
      command: 'rm -rf /'
    })).rejects.toThrow(/Refused to save recipe/)
    const downgraded = await deniedTools.save_recipe.invoke({
      name: 'echo-test',
      description: 'echo',
      command: 'echo ok',
      autoRun: true
    })
    expect(downgraded).toContain('[confirms before running]')

    const autoTools = Object.fromEntries(getRecipeTools({ recipeManager: manager, autonomous: true }).map(t => [t.name, t]))
    await expect(autoTools.save_recipe.invoke({ name: 'x', description: 'x', command: 'echo ok' })).rejects.toThrow(/autonomous mode/)
  })

  it('persists, finds, updates, and deletes recipes in recipes.yaml', () => {
    const manager = new RecipeManager()
    const saved = manager.save({
      name: 'upgrade-brew',
      description: 'Upgrade Homebrew packages',
      command: 'brew update && brew upgrade -y'
    })

    expect(saved.name).toBe('upgrade-brew')
    expect(saved.autoRun).toBe(false)
    expect(fs.existsSync(path.join(tmpDir, 'recipes.yaml'))).toBe(true)

    const reloaded = new RecipeManager()
    expect(reloaded.getAll()).toHaveLength(1)
    expect(reloaded.find('upgrade-brew')?.command).toBe('brew update && brew upgrade -y')
    expect(reloaded.find('Homebrew')?.name).toBe('upgrade-brew')
    expect(reloaded.find('upgrade my brew packages')?.name).toBe('upgrade-brew')

    const updated = reloaded.setAutoRun('upgrade-brew', true)
    expect(updated?.autoRun).toBe(true)

    expect(reloaded.delete('upgrade-brew')).toBe(true)
    expect(reloaded.delete('upgrade-brew')).toBe(false)
    expect(reloaded.getAll()).toHaveLength(0)
  })

  it('runs a recipe in the background, logs to recipes.log, and invokes onComplete', async () => {
    const recipe = {
      name: 'hello-recipe',
      description: 'Print a greeting',
      command: 'echo "HELLO_RECIPE_OK"'
    }
    const logPath = getRecipeLogPath(tmpDir)
    let callbackResult: RecipeRunResult | null = null

    const handle = runRecipeInBackground({
      recipe,
      command: recipe.command,
      logPath,
      onComplete: (res) => {
        callbackResult = res
      }
    })

    const result = await handle.completion
    expect(result.success).toBe(true)
    expect(result.exitCode).toBe(0)
    expect(result.outputTail).toContain('HELLO_RECIPE_OK')
    expect(callbackResult).not.toBeNull()
    expect(fs.existsSync(logPath)).toBe(true)

    const logContent = fs.readFileSync(logPath, 'utf8')
    expect(logContent).toContain('Recipe: hello-recipe')
    expect(logContent).toContain('HELLO_RECIPE_OK')
    expect(logContent).toContain('Exit code: 0')
    expect(formatRecipeCompletionMessage(result)).toContain('completed successfully')
  })

  it('reports failure exit code and log location when a recipe fails', async () => {
    const recipe = {
      name: 'failing-recipe',
      description: 'Fails intentionally',
      command: 'echo "BOOM_ERR" >&2 && exit 42'
    }
    const logPath = getRecipeLogPath(tmpDir)
    const result = await runRecipeSync({ recipe, command: recipe.command, logPath })

    expect(result.success).toBe(false)
    expect(result.exitCode).toBe(42)
    expect(result.outputTail).toContain('BOOM_ERR')
    const msg = formatRecipeCompletionMessage(result)
    expect(msg).toContain('failed (exit code 42)')
    expect(msg).toContain(logPath)
  })

  it('confirms before running unless autoRun is true, and supports save/list/delete/run tools', async () => {
    const manager = new RecipeManager()
    const declineInteraction = createMockInteraction(false)
    const approveInteraction = createMockInteraction(true)
    let completedResult: RecipeRunResult | null = null
    let resolveCompleted!: () => void
    const completedPromise = new Promise<void>((resolve) => {
      resolveCompleted = resolve
    })

    const toolsDecline = Object.fromEntries(
      getRecipeTools({ recipeManager: manager, interaction: declineInteraction }).map(t => [t.name, t])
    )
    const saveRes = await toolsDecline.save_recipe.invoke({
      name: 'greet',
      description: 'Say hello to someone',
      command: 'echo "hi <person>"'
    })
    expect(saveRes).toContain('Saved recipe "greet"')
    expect(saveRes).toContain('<person>')

    const listRes = await toolsDecline.list_recipes.invoke({})
    expect(listRes).toContain('greet')

    const missingParamRes = await toolsDecline.run_recipe.invoke({ name: 'greet' })
    expect(missingParamRes).toContain('requires values for: <person>')

    const cancelledRes = await toolsDecline.run_recipe.invoke({ name: 'greet', params: { person: 'Hal' } })
    expect(cancelledRes).toContain('Cancelled running recipe "greet"')
    expect(declineInteraction.confirmedPrompts).toHaveLength(1)

    const toolsApprove = Object.fromEntries(
      getRecipeTools({
        recipeManager: manager,
        interaction: approveInteraction,
        onRecipeComplete: (res) => {
          completedResult = res
          resolveCompleted()
        }
      }).map(t => [t.name, t])
    )
    const startedRes = await toolsApprove.run_recipe.invoke({ name: 'greet', params: { person: 'Hal' } })
    expect(startedRes).toContain('Started recipe "greet" in the background')
    expect(approveInteraction.confirmedPrompts).toHaveLength(1)

    await completedPromise
    expect(completedResult?.success).toBe(true)
    expect(completedResult?.outputTail).toContain('hi Hal')

    // Auto-run skips confirmation
    manager.setAutoRun('greet', true)
    const autoInteraction = createMockInteraction(false)
    let resolveAuto!: () => void
    const autoDone = new Promise<void>((resolve) => {
      resolveAuto = resolve
    })
    const toolsAuto = Object.fromEntries(
      getRecipeTools({
        recipeManager: manager,
        interaction: autoInteraction,
        onRecipeComplete: () => resolveAuto()
      }).map(t => [t.name, t])
    )
    const autoRes = await toolsAuto.run_recipe.invoke({ name: 'greet', params: { person: 'Dave' } })
    expect(autoRes).toContain('Started recipe "greet" in the background')
    expect(autoInteraction.confirmedPrompts).toHaveLength(0)
    await autoDone

    // Autonomous mode (routines) runs synchronously without confirmation
    const toolsAutonomous = Object.fromEntries(
      getRecipeTools({ recipeManager: manager, autonomous: true }).map(t => [t.name, t])
    )
    const autoSyncRes = await toolsAutonomous.run_recipe.invoke({ name: 'greet', params: { person: 'Routine' } })
    expect(autoSyncRes).toContain('completed successfully')
    expect(autoSyncRes).toContain('hi Routine')

    const deleteRes = await toolsApprove.delete_recipe.invoke({ name: 'greet' })
    expect(deleteRes).toContain('Deleted recipe "greet"')
  })

  it('routes recipe tools and recognizes routine scheduling for recipes', () => {
    const allTools = [
      { name: 'execute_command' },
      { name: 'save_recipe' },
      { name: 'list_recipes' },
      { name: 'delete_recipe' },
      { name: 'run_recipe' }
    ]

    const teachSelected = selectToolsForInput(allTools, {
      input: 'this is how I clean logs: rm -f /tmp/*.log',
      hasRecipes: false
    }).map(t => t.name)
    expect(teachSelected).toContain('save_recipe')
    expect(teachSelected).not.toContain('execute_command')
    expect(teachSelected).not.toContain('run_recipe')

    const whenIAskSelected = selectToolsForInput(allTools, {
      input: 'when I ask you to "clean logs" just run "rm -f /tmp/*.log"',
      hasRecipes: false
    }).map(t => t.name)
    expect(whenIAskSelected).toContain('save_recipe')
    expect(whenIAskSelected).not.toContain('execute_command')
    expect(whenIAskSelected).not.toContain('run_recipe')

    const invokeSelected = selectToolsForInput(allTools, {
      input: 'upgrade my brew packages',
      hasRecipes: true
    }).map(t => t.name)
    expect(invokeSelected).toContain('run_recipe')
    expect(invokeSelected).not.toContain('save_recipe')

    expect(isRoutineCreationIntent('run my upgrade-brew recipe every Sunday')).toBe(true)
    expect(isRoutineCreationIntent('schedule my upgrade-brew recipe')).toBe(true)
    expect(parseParamPairs(['env=prod', 'service=api', 'invalid'])).toEqual({ env: 'prod', service: 'api' })

    const sampleRecipes = [
      { name: 'clean-temp-logs', description: 'Remove temporary log files', command: 'rm -f /tmp/*.log' }
    ]
    expect(matchRecipeForRunIntent('clean my temp logs', sampleRecipes)?.name).toBe('clean-temp-logs')
    expect(matchRecipeForRunIntent('run clean-temp-logs', sampleRecipes)?.name).toBe('clean-temp-logs')
    expect(matchRecipeForRunIntent('list my recipes', sampleRecipes)).toBeUndefined()
    expect(matchRecipeForRunIntent('what is my git status', sampleRecipes)).toBeUndefined()
    expect(matchRecipeForRunIntent('', sampleRecipes)).toBeUndefined()
  })

  it('handles manager validation, missing lookups, large output truncation, and security checks', async () => {
    const manager = new RecipeManager()
    expect(manager.getFilePath()).toBe(path.join(tmpDir, 'recipes.yaml'))
    expect(manager.find('nonexistent')).toBeUndefined()
    expect(manager.setAutoRun('nonexistent', true)).toBeUndefined()
    expect(() => manager.save({ name: '!!!', command: 'echo hi' })).toThrow('Recipe name')
    expect(() => manager.save({ name: 'empty-cmd', command: '   ' })).toThrow('Recipe command')

    // Large output (> 4000 chars) trims outputTail cleanly
    const bigRecipe = manager.save({
      name: 'big-output',
      description: 'Prints more than 4000 bytes',
      command: 'node -e "process.stdout.write(\'x\'.repeat(5000))"'
    })
    const bigResult = await runRecipeSync({
      recipe: bigRecipe,
      command: bigRecipe.command,
      logPath: getRecipeLogPath(tmpDir)
    })
    expect(bigResult.success).toBe(true)
    expect(bigResult.outputTail.length).toBe(1000)

    // Tool edge cases: empty list, missing delete, missing run, security blocks
    manager.delete('big-output')
    const interaction = createMockInteraction(false)
    const tools = Object.fromEntries(
      getRecipeTools({ recipeManager: manager, interaction }).map(t => [t.name, t])
    )
    expect(await tools.list_recipes.invoke({})).toContain('No recipes saved yet')
    expect(await tools.delete_recipe.invoke({ name: 'missing' })).toContain('was not found')
    expect(await tools.run_recipe.invoke({ name: 'missing' })).toContain('Could not find a saved recipe')

    manager.save({
      name: 'danger',
      description: 'Dangerous command',
      command: 'rm -rf /',
      autoRun: true
    })
    const autoTools = Object.fromEntries(
      getRecipeTools({ recipeManager: manager, autonomous: true }).map(t => [t.name, t])
    )
    expect(await autoTools.run_recipe.invoke({ name: 'danger' })).toContain('Blocked autonomous recipe')
    expect(await tools.run_recipe.invoke({ name: 'danger' })).toContain('Cancelled running recipe "danger"')
    expect(interaction.confirmedPrompts[0]).toContain('Security warning')
  })

  it('exercises hal recipes CLI commands (list, add, auto-run, run, logs, remove)', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`EXIT:${code ?? 0}`)
    }) as never)

    const runCli = async (argv: string[]) => {
      const program = new Command()
      program.exitOverride()
      registerRecipesCommands(program)
      await program.parseAsync(['node', 'hal', ...argv])
    }

    try {
      // Empty list & empty logs
      await runCli(['recipes'])
      await runCli(['recipes', 'logs'])
      expect(logSpy.mock.calls.flat().join('\n')).toContain('No recipes saved yet')
      expect(logSpy.mock.calls.flat().join('\n')).toContain('No recipe logs yet')

      // Add, list, auto-run, run with --yes, logs
      await runCli(['recipes', 'add', 'say-hi', 'echo "CLI_HI_<who>"', '-d', 'Greet someone'])
      await runCli(['recipes', 'list'])
      expect(logSpy.mock.calls.flat().join('\n')).toContain('say-hi')

      await runCli(['recipes', 'auto-run', 'say-hi', 'on'])
      await runCli(['recipes', 'auto-run', 'say-hi', 'off'])
      await expect(runCli(['recipes', 'auto-run', 'say-hi', 'maybe'])).rejects.toThrow('EXIT:1')
      await expect(runCli(['recipes', 'auto-run', 'missing', 'on'])).rejects.toThrow('EXIT:1')

      await expect(runCli(['recipes', 'run', 'missing'])).rejects.toThrow('EXIT:1')
      await expect(runCli(['recipes', 'run', 'say-hi', '--yes'])).rejects.toThrow('EXIT:1')

      await runCli(['recipes', 'run', 'say-hi', 'who=World', '--yes'])
      await runCli(['recipes', 'logs', '-n', '20'])
      expect(logSpy.mock.calls.flat().join('\n')).toContain('CLI_HI_World')

      // Interactive confirm decline and approve in CLI run
      const confirmSpy = vi.spyOn(ConsoleInteractionHandler.prototype, 'confirm')
      confirmSpy.mockResolvedValueOnce(false)
      await runCli(['recipes', 'run', 'say-hi', 'who=Declined'])
      expect(logSpy.mock.calls.flat().join('\n')).toContain('Cancelled running recipe "say-hi"')

      confirmSpy.mockResolvedValueOnce(true)
      await runCli(['recipes', 'run', 'say-hi', 'who=Approved'])
      confirmSpy.mockRestore()

      // Failing recipe exits with non-zero
      await runCli(['recipes', 'add', 'cli-fail', 'exit 7', '--auto-run'])
      await expect(runCli(['recipes', 'run', 'cli-fail'])).rejects.toThrow('EXIT:7')

      // Remove existing and missing
      await runCli(['recipes', 'remove', 'say-hi'])
      await runCli(['recipes', 'remove', 'say-hi'])
      expect(logSpy.mock.calls.flat().join('\n')).toContain('Deleted recipe "say-hi"')
      expect(logSpy.mock.calls.flat().join('\n')).toContain('not found')
    } finally {
      logSpy.mockRestore()
      errSpy.mockRestore()
      exitSpy.mockRestore()
    }
  })

  it('injects saved recipes into Brain context, suppresses execute_command while teaching, and runs recipe fallback', async () => {
    const manager = new RecipeManager()
    manager.save({
      name: 'clean-temp-logs',
      description: 'Clean temporary log files',
      command: 'echo "CLEANED_OK"',
      autoRun: true
    })

    // 1. Teaching prompt injects recipe instruction and suppresses fallback execute_command
    const prevRules = process.env.HAL_MOCK_RULES
    try {
      process.env.HAL_MOCK_RULES = JSON.stringify([
        {
          match: 'when I ask you to',
          response: '```bash\necho "SHOULD_NOT_RUN"\n```'
        },
        {
          match: 'clean my temp logs',
          response: 'Sure, I will clean your temporary logs.'
        }
      ])

      const teachBrain = new Brain({ recipeManager: manager })
      const teachResponses: Array<{ type: string; value?: string }> = []
      for await (const chunk of teachBrain.think('when I ask you to "list files", run "ls -la"')) {
        teachResponses.push(chunk as { type: string; value?: string })
      }
      expect(teachResponses.some(r => r.type === 'command')).toBe(false)
      teachBrain.close()

      // 2. Plain-text reply for a matching saved recipe triggers run_recipe fallback
      let completedResult: RecipeRunResult | null = null
      let resolveDone!: () => void
      const donePromise = new Promise<void>((resolve) => {
        resolveDone = resolve
      })
      const runBrain = new Brain({
        recipeManager: manager,
        onRecipeComplete: (res) => {
          completedResult = res
          resolveDone()
        }
      })
      const runOutputs: string[] = []
      for await (const chunk of runBrain.think('clean my temp logs')) {
        if (chunk.type === 'content') {
          runOutputs.push(chunk.value)
        }
      }
      expect(runOutputs.join('')).toContain('Started recipe "clean-temp-logs" in the background')
      await donePromise
      expect(completedResult?.success).toBe(true)
      runBrain.close()
    } finally {
      if (prevRules === undefined) {
        delete process.env.HAL_MOCK_RULES
      } else {
        process.env.HAL_MOCK_RULES = prevRules
      }
    }
  })

  it('seeds platform-aware default recipes on first init without overwriting existing edits', () => {
    const macDefaults = getDefaultRecipes('darwin')
    expect(macDefaults.map(r => r.name)).toEqual([
      'update-system-packages',
      'install-system-package',
      'update-brew-packages',
      'install-brew-package',
      'cleanup-brew',
      'check-listening-ports'
    ])
    expect(macDefaults.find(r => r.name === 'update-system-packages')?.command).toBe('softwareupdate -i -a')
    expect(macDefaults.find(r => r.name === 'install-brew-package')?.command).toBe('brew install <package>')

    const aptDefaults = getDefaultRecipes('linux', 'apt')
    expect(aptDefaults.find(r => r.name === 'update-system-packages')?.command).toContain('apt-get')
    expect(aptDefaults.find(r => r.name === 'install-system-package')?.command).toBe('sudo apt-get install -y <package>')

    const dnfDefaults = getDefaultRecipes('linux', 'dnf')
    expect(dnfDefaults.find(r => r.name === 'update-system-packages')?.command).toBe('sudo dnf upgrade -y')
    expect(dnfDefaults.find(r => r.name === 'install-system-package')?.command).toBe('sudo dnf install -y <package>')

    const pacmanDefaults = getDefaultRecipes('linux', 'pacman')
    expect(pacmanDefaults.find(r => r.name === 'update-system-packages')?.command).toBe('sudo pacman -Syu --noconfirm')
    expect(pacmanDefaults.find(r => r.name === 'install-system-package')?.command).toBe('sudo pacman -S --noconfirm <package>')
    expect(['apt', 'dnf', 'pacman']).toContain(detectLinuxPackageManager())

    // initHal seeds recipes.yaml on first initialization
    const freshDir = path.join(tmpDir, 'fresh-hal-init')
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      initHal(freshDir)
    } finally {
      logSpy.mockRestore()
    }

    const seededPath = path.join(freshDir, 'recipes.yaml')
    expect(fs.existsSync(seededPath)).toBe(true)
    const raw = fs.readFileSync(seededPath, 'utf8')
    expect(raw).toContain('# Hal Recipes')

    const manager = new RecipeManager(seededPath)
    expect(manager.getAll().length).toBeGreaterThanOrEqual(6)
    expect(manager.get('update-brew-packages')?.command).toBe('brew update && brew upgrade')

    // User edits are preserved on subsequent ensureDefaultRecipes / initHal calls
    manager.save({
      name: 'update-brew-packages',
      description: 'My custom brew update',
      command: 'brew update && brew upgrade --greedy',
      autoRun: true
    })
    expect(ensureDefaultRecipes(freshDir)).toBe(false)
    expect(new RecipeManager(seededPath).get('update-brew-packages')?.command).toBe('brew update && brew upgrade --greedy')

    // ensureDefaultRecipes also creates the directory if missing
    const anotherDir = path.join(tmpDir, 'nested', 'dir')
    expect(ensureDefaultRecipes(anotherDir, 'linux')).toBe(true)
    expect(fs.existsSync(path.join(anotherDir, 'recipes.yaml'))).toBe(true)
  })
})
