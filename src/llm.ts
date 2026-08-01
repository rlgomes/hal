import { ChatOllama } from "@langchain/ollama"
import { BaseChatModel } from "@langchain/core/language_models/chat_models"
import { ChatGoogleGenerativeAI } from "@langchain/google-genai"
import { HumanMessage, SystemMessage, BaseMessage } from "@langchain/core/messages"
import chalk from 'chalk'

import { Brainstem } from './agents/brainstem/brainstem'
import { MemoryManager } from './memory'
import { Measure } from './perf'

import * as fs from 'fs'
import * as path from 'path'
import { fileURLToPath } from 'url'
import * as crypto from 'crypto'

export interface LLMOptions {
  model?: string;       // Fallback raw model
  agentName?: string;   // The directory name in src/agents
  numCtx?: number;
  systemPromptSuffix?: string;
}

export interface ChatContext {
  brainstem?: Brainstem;
  memoryManager?: MemoryManager
  signal?: AbortController
  skills?: Record<string, string>
  tools?: unknown[];
}

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export class LLM {
  public options: LLMOptions
  private delegate: BaseChatModel
  private provider: string
  private modelName: string
  private systemPrompt?: string
  private isOverride: boolean

  private getModelfilePath(agentName: string): string {
    return agentName === 'core'
      ? path.resolve(__dirname, '..', 'src', 'Modelfile')
      : path.resolve(__dirname, '..', 'src', 'agents', agentName, 'Modelfile')
  }

  public getDelegate() {
    return this.delegate
  }

  public getSystemPrompt() {
    return this.systemPrompt
  }

  public toString(): string {
    return this.modelName
  }

  constructor(options: LLMOptions = {}) {
    this.options = options

    let provider = 'ollama'
    let modelName = 'qwen2.5:1.5b'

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
      if (globalModel.startsWith('ollama/')) {
        provider = 'ollama'
        modelName = globalModel.replace('ollama/', '')
      } else if (globalModel.startsWith('gemini/')) {
        provider = 'gemini'
        modelName = globalModel.replace('gemini/', '')
      } else {
        provider = 'ollama'
        modelName = globalModel
      }
    } else if (options.agentName) {
      provider = 'ollama'
      const modelfilePath = this.getModelfilePath(options.agentName)
      if (fs.existsSync(modelfilePath)) {
        // Compute hash including systemPromptSuffix
        const contentToHash = modelfileContent + (options.systemPromptSuffix || '')
        const hash = crypto.createHash('md5').update(contentToHash).digest('hex').substring(0, 8)
        modelName = `jarvis-${options.agentName}:${hash}`
      } else {
        modelName = `jarvis-${options.agentName}`
      }
    } else {
      provider = 'ollama'
      modelName = 'qwen2.5:1.5b'
    }

    this.provider = provider
    this.modelName = modelName

    if (provider === 'gemini') {
      this.delegate = new ChatGoogleGenerativeAI({
        model: modelName,
        apiKey: process.env.GOOGLE_API_KEY
      })
    } else if (provider === 'ollama') {
      // For ollama
      this.delegate = new ChatOllama({
        baseUrl: "http://127.0.0.1:11434",
        model: modelName,
        numCtx: options.numCtx ?? 1024*4,
        numGpu: 99,
        temperature: 0,
        keepAlive: '24h',
      })
    } else {
      throw new Error(`unkonwn provider ${provider}`)
    }
  }

  @Measure()
  async preload(): Promise<void> {
    if (this.provider === 'ollama') {
      const response = await fetch('http://127.0.0.1:11434/api/tags')
      if (response.ok) {
        const data = await response.json() as { models: { name: string }[] }
        const models = data.models.map((m) => m.name)
        const targetModel = this.modelName.includes(':') ? this.modelName : `${this.modelName}:latest`

        if (!models.includes(targetModel)) {
          if (this.options.agentName && !this.isOverride) {
            console.log(chalk.blue(`Building agent model ${this.modelName} from Modelfile...`))
            // fix path to point from project root since src/llm.ts or dist/llm.js could be different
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
                  const pullRes = await fetch('http://127.0.0.1:11434/api/pull', {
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

              // Create via Ollama API requires using the structured JSON keys in newer versions
              if (process.env.DEBUG) {
                console.log(chalk.gray(`Creating model ${this.modelName} from base ${baseModel}`))
              }
              const createRes = await fetch('http://127.0.0.1:11434/api/create', {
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

            const pullRes = await fetch('http://127.0.0.1:11434/api/pull', {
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

      fetch('http://127.0.0.1:11434/api/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: this.modelName,
          keep_alive: "-1" // Keeps the model loaded for 5 minutes. Use "-1" to keep it loaded indefinitely.
        }),
      })
    }
  }

  @Measure()
  async chat(input: string, context: ChatContext) {
    if (process.env.DEBUG) {
      console.log(chalk.green('--- DEBUG: Sending Prompt ---'))
      console.log(chalk.gray(`Model: ${this.modelName}`))
      console.log(chalk.gray('User Input:'))
      console.log(chalk.gray(input))
      console.log(chalk.green('-----------------------------'))
    }

    let model: BaseChatModel = this.delegate
    if (context.tools && context.tools.length > 0) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      model = model.bindTools(context.tools as any)
    }

    const messages: BaseMessage[] = []
    if (this.systemPrompt && (this.provider === 'gemini' || this.isOverride)) {
      messages.push(new SystemMessage(this.systemPrompt))
    }
    messages.push(new HumanMessage(input))

    return await model.stream(messages, {
      signal: context.signal?.signal
    })
  }
}
