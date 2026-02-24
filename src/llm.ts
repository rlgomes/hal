import { ChatOllama } from "@langchain/ollama"
import { ChatGoogleGenerativeAI } from "@langchain/google-genai"
import { SystemMessage, HumanMessage } from "@langchain/core/messages"
import chalk from 'chalk'

export interface LLMOptions {
  model?: string;
  debug?: boolean;
  numCtx?: number;
}

export interface ChatContext {
  history?: string;
  skills?: string;
  systemPrompt?: string;
}

export class LLM {
  private options: LLMOptions
  private delegate: any
  private provider: string
  private modelName: string

  public getDelegate() {
    return this.delegate
  }

  public toString(): string {
    return process.env.LLM_MODEL ?? this.options.model ?? 'ollama/llama3'
  }

  constructor(options: LLMOptions = {}) {
    this.options = options

    // priority: environment variable -> options -> default
    const fullModel = process.env.LLM_MODEL ?? options.model ?? 'ollama/llama3'

    let provider = 'ollama'
    let modelName = fullModel

    if (fullModel.startsWith('ollama/')) {
      provider = 'ollama'
      modelName = fullModel.replace('ollama/', '')
    } else if (fullModel.startsWith('gemini/')) {
      provider = 'gemini'
      modelName = fullModel.replace('gemini/', '')
    }

    this.provider = provider
    this.modelName = modelName

    if (provider === 'gemini') {
      this.delegate = new ChatGoogleGenerativeAI({
        model: modelName,
        temperature: 0,
        apiKey: process.env.GOOGLE_API_KEY
      })
    } else {
      // For ollama
      this.delegate = new ChatOllama({
        baseUrl: "http://127.0.0.1:11434",
        model: modelName,
        temperature: 0,
        numCtx: options.numCtx,
      })
    }
  }

  async chat(input: string, context: ChatContext = {}, signal?: AbortSignal) {
    const systemPrompt = context.systemPrompt || ''

    if (this.options.debug) {
      console.log(chalk.gray('--- DEBUG: Sending Prompt ---'))
      console.log(chalk.gray('System System:'))
      console.log(chalk.gray(systemPrompt))
      console.log(chalk.gray('User Input:'))
      console.log(chalk.gray(input))
      console.log(chalk.gray('-----------------------------'))
    }

    if (this.provider === 'ollama') {
      try {
        const response = await fetch('http://127.0.0.1:11434/api/tags')
        if (response.ok) {
          const data = await response.json() as any
          const models = data.models.map((m: any) => m.name)
          const targetModel = this.modelName.includes(':') ? this.modelName : `${this.modelName}:latest`

          if (!models.includes(targetModel)) {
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
                  try {
                    const parsed = JSON.parse(line)
                    if (parsed.status) {
                      if (parsed.total && parsed.completed) {
                        const percent = Math.round((parsed.completed / parsed.total) * 100)
                        process.stdout.write(`\r${chalk.gray(parsed.status)} ${percent}%`)
                      } else {
                        process.stdout.write(`\r${chalk.gray(parsed.status)}...${' '.repeat(20)}`)
                      }
                    }
                  } catch (e) {
                    // Ignore JSON parse errors from partial lines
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
      } catch (e) {
        // Ignore errors, let Langchain throw if something goes wrong
      }
    }

    const stream = await this.delegate.stream([
      new SystemMessage(systemPrompt),
      new HumanMessage(input)
    ], { signal })

    return stream
  }
}
