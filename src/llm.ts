import { ChatOllama } from "@langchain/ollama"
import { ChatGoogleGenerativeAI } from "@langchain/google-genai"
import { SystemMessage, HumanMessage } from "@langchain/core/messages"
import chalk from 'chalk'

export type LLMProvider = 'ollama' | 'gemini'

export interface LLMOptions {
  provider?: LLMProvider;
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
    return `${this.options.provider}/${this.options.model}`
  }

  constructor(options: LLMOptions = {}) {
    this.options = options
    const provider = process.env.LLM_PROVIDER ?? options.provider ?? 'ollama'
    let model

    if (provider === 'ollama') {
      model = process.env.LLM_MODEL ?? options.model
    } else if (provider === 'gemini') {
      model = process.env.LLM_MODEL ?? options.model
    } else {
      throw new Error(`unknown provider "${provider}"`)
    }

    // Prioritize options.model, then envModel, then default
    // This logic was mostly correct but let's be explicit and clean it up
    if (provider === 'gemini') {
      this.delegate = new ChatGoogleGenerativeAI({
        model,
        temperature: 0,
        apiKey: process.env.GOOGLE_API_KEY
      })
    } else {
      // For ollama
      this.delegate = new ChatOllama({
        baseUrl: "http://127.0.0.1:11434",
        model,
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
