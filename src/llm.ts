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

    if (fullModel.includes('/')) {
      const parts = fullModel.split('/', 2)
      provider = parts[0]
      modelName = parts[1]
    }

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

    const stream = await this.delegate.stream([
      new SystemMessage(systemPrompt),
      new HumanMessage(input)
    ], { signal })

    return stream
  }
}
