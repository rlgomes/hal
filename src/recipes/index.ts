import * as fs from 'fs'
import * as path from 'path'
import { spawn } from 'child_process'
import * as YAML from 'yaml'
import { getHalDir } from '../config'

export interface Recipe {
  name: string
  description: string
  command: string
  autoRun?: boolean
  params?: string[]
  createdAt?: string
  updatedAt?: string
}

export interface RecipeRunResult {
  recipe: Recipe
  command: string
  exitCode: number
  durationMs: number
  logPath: string
  outputTail: string
  success: boolean
}

export interface RecipeRunHandle {
  pid?: number
  logPath: string
  command: string
  completion: Promise<RecipeRunResult>
}

export interface RunRecipeOptions {
  recipe: Recipe
  command: string
  cwd?: string
  logPath?: string
  onComplete?: (result: RecipeRunResult) => void
}

const PARAM_PLACEHOLDER_REGEX = /<([a-zA-Z_][a-zA-Z0-9_-]*)>/g
const RECIPE_META_QUERY_PATTERN = /\b(list|show|delete|remove|forget|edit|what\s+recipes|which\s+recipes)\b|^(?:what|why|how|where|when|which|who|did\s+you|do\s+you|can\s+you\s+explain)\b/i
const RECIPE_STOP_WORDS = new Set(['a', 'an', 'the', 'my', 'your', 'our', 'to', 'for', 'of', 'in', 'on', 'at', 'with', 'and', 'or', 'please', 'hal', 'hey', 'just', 'run', 'execute', 'do', 'me'])

export function matchRecipeForRunIntent(input: string, recipes: Recipe[]): Recipe | undefined {
  const trimmed = (input || '').trim()
  if (!trimmed || recipes.length === 0 || RECIPE_META_QUERY_PATTERN.test(trimmed)) {
    return undefined
  }

  const lowerInput = trimmed.toLowerCase()
  const inputWords = new Set(
    lowerInput.split(/[^a-z0-9]+/).filter(w => w.length > 1 && !RECIPE_STOP_WORDS.has(w))
  )
  if (inputWords.size === 0) return undefined

  let bestRecipe: Recipe | undefined
  let bestScore = 0

  for (const recipe of recipes) {
    const spacedName = recipe.name.replace(/-/g, ' ')
    if (lowerInput.includes(recipe.name) || lowerInput.includes(spacedName)) {
      return recipe
    }

    const nameWords = recipe.name.split('-').filter(w => w.length > 1 && !RECIPE_STOP_WORDS.has(w))
    const descWords = recipe.description.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 1 && !RECIPE_STOP_WORDS.has(w))
    const recipeWords = Array.from(new Set([...nameWords, ...descWords]))
    const nameMatches = nameWords.filter(w => inputWords.has(w)).length
    const totalMatches = recipeWords.filter(w => inputWords.has(w)).length
    const nameCoverage = nameWords.length > 0 ? nameMatches / nameWords.length : 0

    if (totalMatches >= 2 && nameCoverage >= 0.6 && totalMatches > bestScore) {
      bestScore = totalMatches
      bestRecipe = recipe
    }
  }

  return bestRecipe
}

export function normalizeRecipeName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export function extractRecipeParams(command: string): string[] {
  const params: string[] = []
  const seen = new Set<string>()
  let match: RegExpExecArray | null

  PARAM_PLACEHOLDER_REGEX.lastIndex = 0
  while ((match = PARAM_PLACEHOLDER_REGEX.exec(command)) !== null) {
    const paramName = match[1]
    if (!seen.has(paramName)) {
      seen.add(paramName)
      params.push(paramName)
    }
  }

  return params
}

function quoteRecipeParam(value: string): string {
  if (/^[a-zA-Z0-9_./:@-]+$/.test(value)) {
    return value
  }
  return `'${value.replace(/'/g, "'\\''")}'`
}

export function resolveRecipeCommand(
  recipe: Recipe,
  params: Record<string, string> = {}
): { command: string; missingParams: string[] } {
  const requiredParams = extractRecipeParams(recipe.command)
  const missingParams: string[] = []
  const resolved = recipe.command.replace(PARAM_PLACEHOLDER_REGEX, (fullMatch, paramName: string) => {
    const value = params[paramName]
    if (value === undefined || value === null || String(value).trim() === '') {
      if (!missingParams.includes(paramName)) {
        missingParams.push(paramName)
      }
      return fullMatch
    }
    return quoteRecipeParam(String(value))
  })

  for (const param of requiredParams) {
    const value = params[param]
    if ((value === undefined || value === null || String(value).trim() === '') && !missingParams.includes(param)) {
      missingParams.push(param)
    }
  }

  return { command: resolved, missingParams }
}

function getRecipesFilePath(halDir?: string): string {
  return path.join(halDir || getHalDir(), 'recipes.yaml')
}

export function getRecipeLogPath(halDir?: string): string {
  return path.join(halDir || getHalDir(), 'logs', 'recipes.log')
}

export class RecipeManager {
  private filePath: string
  private recipes: Recipe[] = []

  constructor(filePath?: string) {
    this.filePath = filePath || getRecipesFilePath()
    this.loadRecipes()
  }

  public getFilePath(): string {
    return this.filePath
  }

  public loadRecipes(): Recipe[] {
    if (!fs.existsSync(this.filePath)) {
      this.recipes = []
      return this.recipes
    }

    const raw = fs.readFileSync(this.filePath, 'utf8')
    const parsed = YAML.parse(raw)
    const items = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.recipes) ? parsed.recipes : [])

    this.recipes = items
      .filter((item: unknown): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item: Record<string, unknown>) => {
        const command = String(item.command || '').trim()
        const extractedParams = extractRecipeParams(command)
        return {
          name: normalizeRecipeName(String(item.name || '')),
          description: String(item.description || '').trim(),
          command,
          autoRun: Boolean(item.autoRun),
          params: extractedParams.length > 0 ? extractedParams : undefined,
          createdAt: item.createdAt ? String(item.createdAt) : undefined,
          updatedAt: item.updatedAt ? String(item.updatedAt) : undefined
        }
      })
      .filter((r: Recipe) => Boolean(r.name && r.command))

    return this.recipes
  }

  private persist(): void {
    const dir = path.dirname(this.filePath)
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true })
    }
    const serialized = YAML.stringify({ recipes: this.recipes })
    fs.writeFileSync(this.filePath, serialized, 'utf8')
  }

  public getAll(): Recipe[] {
    this.loadRecipes()
    return [...this.recipes]
  }

  public get(name: string): Recipe | undefined {
    const normalized = normalizeRecipeName(name)
    this.loadRecipes()
    return this.recipes.find(r => r.name === normalized)
  }

  public find(queryOrName: string): Recipe | undefined {
    const all = this.getAll()
    const normalized = normalizeRecipeName(queryOrName)
    const exact = all.find(r => r.name === normalized)
    if (exact) return exact

    const lowerQuery = queryOrName.trim().toLowerCase()
    const queryWords = lowerQuery.split(/[^a-z0-9]+/).filter(w => w.length > 1)
    let bestRecipe: Recipe | undefined
    let bestScore = 0

    for (const recipe of all) {
      const haystack = `${recipe.name.replace(/-/g, ' ')} ${recipe.description} ${recipe.command}`.toLowerCase()
      if (haystack.includes(lowerQuery) && lowerQuery.length > 0) {
        return recipe
      }
      const score = queryWords.reduce((acc, word) => acc + (haystack.includes(word) ? 1 : 0), 0)
      if (score > bestScore) {
        bestScore = score
        bestRecipe = recipe
      }
    }

    return bestScore > 0 ? bestRecipe : undefined
  }

  public save(input: {
    name: string
    description?: string
    command: string
    autoRun?: boolean
  }): Recipe {
    const normalizedName = normalizeRecipeName(input.name)
    if (!normalizedName) {
      throw new Error('Recipe name must contain at least one alphanumeric character.')
    }
    const command = input.command.trim()
    if (!command) {
      throw new Error('Recipe command cannot be empty.')
    }

    this.loadRecipes()
    const now = new Date().toISOString()
    const params = extractRecipeParams(command)
    const existingIndex = this.recipes.findIndex(r => r.name === normalizedName)
    const existing = existingIndex !== -1 ? this.recipes[existingIndex] : undefined

    const recipe: Recipe = {
      name: normalizedName,
      description: (input.description ?? existing?.description ?? normalizedName.replace(/-/g, ' ')).trim(),
      command,
      autoRun: input.autoRun !== undefined ? Boolean(input.autoRun) : Boolean(existing?.autoRun),
      params: params.length > 0 ? params : undefined,
      createdAt: existing?.createdAt || now,
      updatedAt: now
    }

    if (existingIndex !== -1) {
      this.recipes[existingIndex] = recipe
    } else {
      this.recipes.push(recipe)
    }

    this.persist()
    return recipe
  }

  public delete(name: string): boolean {
    const normalized = normalizeRecipeName(name)
    this.loadRecipes()
    const initialLength = this.recipes.length
    this.recipes = this.recipes.filter(r => r.name !== normalized)
    if (this.recipes.length === initialLength) {
      return false
    }
    this.persist()
    return true
  }

  public setAutoRun(name: string, autoRun: boolean): Recipe | undefined {
    const existing = this.get(name)
    if (!existing) return undefined
    return this.save({
      name: existing.name,
      description: existing.description,
      command: existing.command,
      autoRun
    })
  }
}

export function formatRecipeCompletionMessage(result: RecipeRunResult): string {
  const seconds = (result.durationMs / 1000).toFixed(1)
  if (result.success) {
    return `Recipe "${result.recipe.name}" completed successfully in ${seconds}s. Logs: ${result.logPath}`
  }
  return `Recipe "${result.recipe.name}" failed (exit code ${result.exitCode}) after ${seconds}s. Check logs at: ${result.logPath}`
}

export function runRecipeInBackground(options: RunRecipeOptions): RecipeRunHandle {
  const startTime = Date.now()
  const cwd = options.cwd || process.cwd()
  const logPath = options.logPath || getRecipeLogPath()
  const logDir = path.dirname(logPath)
  const startedAt = new Date(startTime).toISOString()

  if (!fs.existsSync(logDir)) {
    fs.mkdirSync(logDir, { recursive: true })
  }

  const header = `\n=== [${startedAt}] Recipe: ${options.recipe.name} | Command: ${options.command} | CWD: ${cwd} ===\n`
  fs.appendFileSync(logPath, header, 'utf8')

  const child = spawn(options.command, {
    shell: true,
    cwd,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe']
  })

  let capturedOutput = ''
  const appendChunk = (chunk: Buffer) => {
    const text = chunk.toString('utf8')
    fs.appendFileSync(logPath, text, 'utf8')
    capturedOutput += text
    if (capturedOutput.length > 4000) {
      capturedOutput = capturedOutput.slice(-4000)
    }
  }

  child.stdout?.on('data', appendChunk)
  child.stderr?.on('data', appendChunk)

  const completion = new Promise<RecipeRunResult>((resolve) => {
    let settled = false
    const finish = (exitCode: number) => {
      if (settled) return
      settled = true
      const durationMs = Date.now() - startTime
      const finishedAt = new Date().toISOString()
      const footer = `=== [${finishedAt}] Finished: ${options.recipe.name} | Exit code: ${exitCode} | Duration: ${durationMs}ms ===\n`
      fs.appendFileSync(logPath, footer, 'utf8')

      const result: RecipeRunResult = {
        recipe: options.recipe,
        command: options.command,
        exitCode,
        durationMs,
        logPath,
        outputTail: capturedOutput.trim().slice(-1000),
        success: exitCode === 0
      }

      if (options.onComplete) {
        options.onComplete(result)
      }
      resolve(result)
    }

    child.on('error', (err) => {
      fs.appendFileSync(logPath, `Process error: ${err.message}\n`, 'utf8')
      capturedOutput += `\nProcess error: ${err.message}`
      finish(1)
    })

    child.on('close', (code) => {
      finish(typeof code === 'number' ? code : 1)
    })
  })

  return {
    pid: child.pid,
    logPath,
    command: options.command,
    completion
  }
}

export async function runRecipeSync(options: RunRecipeOptions): Promise<RecipeRunResult> {
  const handle = runRecipeInBackground(options)
  return handle.completion
}

export {
  detectLinuxPackageManager,
  ensureDefaultRecipes,
  getDefaultRecipes
} from './defaults'
