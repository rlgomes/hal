import { ChatOllama } from '@langchain/ollama'
import { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { ChatGoogleGenerativeAI } from '@langchain/google-genai'
import chalk from 'chalk'

import { Measure } from '../perf'
import { MockChatModel } from './mock-llm'

import * as fs from 'fs'
import * as path from 'path'
import { fileURLToPath } from 'url'
import * as crypto from 'crypto'

export function isMockLLM(): boolean {
  if (process.env.REAL_LLM === 'true' || process.env.MOCK_LLM === 'false') {
    return false
  }
  return process.env.MOCK_LLM === 'true' || process.env.CI === 'true'
}

export const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434'

export function resolveOllamaBaseUrl(configuredHost?: string): string {
  const raw = process.env.OLLAMA_BASE_URL?.trim() ||
    process.env.OLLAMA_HOST?.trim() ||
    configuredHost?.trim() ||
    DEFAULT_OLLAMA_BASE_URL

  if (/^https?:\/\//i.test(raw)) {
    return raw.replace(/\/+$/, '')
  }

  const normalized = !raw.includes(':') && !raw.includes('/')
    ? `${raw}:11434`
    : raw

  return `http://${normalized}`.replace(/\/+$/, '')
}

export interface LLMOptions {
  model?: string       // Fallback raw model
  agentName?: string   // The directory name in src/agents
  numCtx?: number
  systemPromptSuffix?: string
  ollamaHost?: string
}



const __dirname = path.dirname(fileURLToPath(import.meta.url))

export class LLM {
  public options: LLMOptions
  private delegate: BaseChatModel
  private provider: string
  private modelName: string
  private systemPrompt?: string
  private isOverride: boolean
  private numCtx: number
  private ollamaBaseUrl: string
  private preloadPromise: Promise<void> | null = null

  private getModelfilePath(agentName: string): string {
    const projectRoot = path.basename(__dirname) === 'llm' ? path.resolve(__dirname, '..', '..') : path.resolve(__dirname, '..')
    return agentName === 'core'
      ? path.resolve(projectRoot, 'src', 'llm', 'Modelfile')
      : path.resolve(projectRoot, 'src', 'agents', agentName, 'Modelfile')
  }

  public getDelegate() {
    return this.delegate
  }

  public getSystemPrompt() {
    return this.systemPrompt
  }

  public getNumCtx(): number {
    return this.numCtx
  }

  public getOllamaBaseUrl(): string {
    return this.ollamaBaseUrl
  }

  constructor(options: LLMOptions = {}) {
    this.options = options

    let provider = 'ollama'
    let modelName = 'qwen2.5:1.5b'

    let ctxFromEnv: number | undefined
    if (process.env.LLM_CTX_KB) {
      const parsed = parseInt(process.env.LLM_CTX_KB, 4)
      if (!isNaN(parsed) && parsed > 0) {
        ctxFromEnv = parsed * 1024
      }
    }

    this.numCtx = options.numCtx ?? ctxFromEnv ?? 1024 * 8

    const globalModel = process.env.MODEL_NAME ?? process.env.MODEL ?? process.env.LLM_MODEL ?? options.model
    this.isOverride = !!globalModel
    let modelfileContent = ''

    if (options.agentName) {
      const modelfilePath = this.getModelfilePath(options.agentName)
      if (fs.existsSync(modelfilePath)) {
        modelfileContent = fs.readFileSync(modelfilePath, 'utf8')
        const systemMatch = modelfileContent.match(/SYSTEM\s+"""([\s\S]*?)"""/)
        if (systemMatch) {
          this.systemPrompt = systemMatch[1].trim()
        }
      }
    }

    if (options.systemPromptSuffix) {
      this.systemPrompt = this.systemPrompt ? `${this.systemPrompt}\n\n${options.systemPromptSuffix}` : options.systemPromptSuffix
    }

    if (this.isOverride && globalModel) {
      if (globalModel.startsWith('mock/')) {
        provider = 'mock'
        modelName = globalModel.replace('mock/', '')
      } else if (globalModel.startsWith('ollama/')) {
        provider = 'ollama'
        modelName = globalModel.replace('ollama/', '')
      } else if (globalModel.startsWith('gemini/')) {
        provider = 'gemini'
        modelName = globalModel.replace('gemini/', '')
      } else if (isMockLLM()) {
        provider = 'mock'
        modelName = globalModel
      } else {
        provider = 'ollama'
        modelName = globalModel
      }
    } else if (isMockLLM()) {
      provider = 'mock'
      modelName = 'mock'
    } else if (options.agentName) {
      provider = 'ollama'
      const modelfilePath = this.getModelfilePath(options.agentName)
      const baseName = options.agentName === 'core' ? 'hal' : `hal-${options.agentName}`
      if (fs.existsSync(modelfilePath)) {
        // Compute hash including systemPromptSuffix
        const contentToHash = modelfileContent + (options.systemPromptSuffix || '')
        const hash = crypto.createHash('md5').update(contentToHash).digest('hex').substring(0, 8)
        modelName = `${baseName}:${hash}`
      } else {
        modelName = baseName
      }
    } else {
      provider = 'ollama'
      modelName = 'qwen2.5:1.5b'
    }

    this.provider = provider
    this.modelName = modelName
    this.ollamaBaseUrl = resolveOllamaBaseUrl(options.ollamaHost)

    if (provider === 'mock') {
      this.delegate = new MockChatModel()
    } else if (provider === 'gemini') {
      this.delegate = new ChatGoogleGenerativeAI({
        model: modelName,
        apiKey: process.env.GOOGLE_API_KEY
      })
    } else if (provider === 'ollama') {
      // For ollama
      const numGpu = process.env.OLLAMA_NUM_GPU !== undefined ? parseInt(process.env.OLLAMA_NUM_GPU, 99) : undefined
      this.delegate = new ChatOllama({
        baseUrl: this.ollamaBaseUrl,
        model: modelName,
        numCtx: this.numCtx,
        numGpu,
        temperature: 0,
        keepAlive: '1h',
      })
    } else {
      throw new Error(`unkonwn provider ${provider}`)
    }
  }

  @Measure()
  async preload(): Promise<void> {
    if (this.provider === 'mock') {
      return
    }
    if (this.preloadPromise) {
      return this.preloadPromise
    }

    this.preloadPromise = this.runPreload().catch((err) => {
      this.preloadPromise = null
      throw err
    })
    return this.preloadPromise
  }

  private async runPreload(): Promise<void> {
    if (this.provider === 'ollama') {
      const response = await fetch(`${this.ollamaBaseUrl}/api/tags`)
      if (response.ok) {
        const data = await response.json() as { models: { name: string }[] }
        const models = data.models.map((m) => m.name)
        const targetModel = this.modelName.includes(':') ? this.modelName : `${this.modelName}:latest`

        if (!models.includes(targetModel)) {
          if (this.options.agentName && !this.isOverride) {
            console.log(chalk.blue(`Building agent model ${this.modelName} from Modelfile...`))
            // fix path to point from project root since src/llm/index.ts or dist/index.js could be different
            const modelfilePath = this.getModelfilePath(this.options.agentName)
            if (fs.existsSync(modelfilePath)) {
              const modelfileContent = fs.readFileSync(modelfilePath, 'utf8')

              const fromMatch = modelfileContent.match(/^FROM\s+(.+)$/m)
              let baseModel = ''
              if (fromMatch) {
                baseModel = fromMatch[1].trim()
                const targetBaseModel = baseModel.includes(':') ? baseModel : `${baseModel}:latest`
                if (!models.includes(targetBaseModel)) {
                  console.log(chalk.blue(`Pulling base model ${baseModel} required by agent...`))
                  const pullRes = await fetch(`${this.ollamaBaseUrl}/api/pull`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ name: baseModel, stream: false }),
                  })
                  if (!pullRes.ok) console.log(chalk.red(`Failed to pull base model ${baseModel}`))
                }
              }

              const paramsMatch = modelfileContent.matchAll(/^PARAMETER\s+([^\s]+)\s+(.+)$/gm)
              const parameters: Record<string, string | number | boolean> = {}
              for (const match of paramsMatch) {
                const key = match[1]
                const val = match[2].trim()
                // Convert numerical types
                if (!isNaN(Number(val))) {
                  parameters[key] = Number(val)
                } else if (val === 'true' || val === 'false') {
                  parameters[key] = val === 'true'
                } else {
                  parameters[key] = val
                }
              }

              if (!parameters.num_ctx && this.numCtx) {
                parameters.num_ctx = this.numCtx
              }

              // Create via Ollama API requires using the structured JSON keys in newer versions
              if (process.env.DEBUG) {
                console.log(chalk.gray(`Creating model ${this.modelName} from base ${baseModel}`))
              }
              const createRes = await fetch(`${this.ollamaBaseUrl}/api/create`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  name: this.modelName,
                  from: baseModel,
                  system: this.systemPrompt,
                  parameters: parameters,
                  stream: false
                }),
              })

              if (createRes.ok) {
                // If stream: false, ok means it built it.
                console.log(chalk.green(`Model ${this.modelName} built successfully.`))
              } else {
                console.log(chalk.red(`Failed to build model ${this.modelName}.`))
                const errText = await createRes.text()
                console.error(errText)
                throw new Error(`Failed to build agent model ${this.modelName}: ${errText}`)
              }
            } else {
              console.log(chalk.red(`Modelfile not found at ${modelfilePath}`))
            }
          } else {
            console.log(chalk.blue(`Model ${this.modelName} not found locally. Downloading via API...`))

            const pullRes = await fetch(`${this.ollamaBaseUrl}/api/pull`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ name: this.modelName }),
            })

            if (pullRes.ok && pullRes.body) {
              const reader = pullRes.body.getReader()
              const decoder = new TextDecoder()
              while (true) {
                const { done, value } = await reader.read()
                if (done) break

                const chunk = decoder.decode(value, { stream: true })
                const lines = chunk.split('\n').filter((l) => l.trim() !== '')

                for (const line of lines) {
                  const parsed = JSON.parse(line)
                  if (parsed.status) {
                    if (parsed.total && parsed.completed) {
                      const percent = Math.round((parsed.completed / parsed.total) * 100)
                      process.stdout.write(`\r${chalk.gray(parsed.status)} ${percent}%`)
                    } else {
                      process.stdout.write(`\r${chalk.gray(parsed.status)}...${' '.repeat(20)}`)
                    }
                  }
                }
              }
              console.log() // Clear the line after completion
              console.log(chalk.green(`Model ${this.modelName} downloaded successfully.`))
            } else {
              console.log(chalk.red(`Failed to download model ${this.modelName}.`))
            }
          }
        }
      }

      const warmupMessages = [
        ...(this.systemPrompt ? [{ role: 'system', content: this.systemPrompt }] : []),
        { role: 'user', content: 'hi' }
      ]
      Promise.resolve(fetch(`${this.ollamaBaseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: this.modelName,
          messages: warmupMessages,
          stream: false,
          keep_alive: '1h',
          options: {
            num_ctx: this.numCtx,
            num_predict: 1,
            temperature: 0
          }
        }),
      })).catch(() => {})
    }
  }
}
