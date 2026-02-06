import { ChatOllama } from "@langchain/ollama"
import { ChatGoogleGenerativeAI } from "@langchain/google-genai"
import { SystemMessage, HumanMessage } from "@langchain/core/messages"
import chalk from 'chalk'

export type LLMProvider = 'ollama' | 'gemini'

export interface LLMOptions {
  provider?: LLMProvider;
  model?: string;
  systemPrompt?: string;
  debug?: boolean;
  signal?: AbortSignal;
}

export async function askLLM(input: string, options: LLMOptions = {}) {
  const provider = options.provider || process.env.LLM_PROVIDER || 'ollama'
  const envModel = process.env.LLM_MODEL
  let chat

  if (provider === 'gemini') {
    const model = options.model || envModel || 'gemini-3-flash-preview'
    chat = new ChatGoogleGenerativeAI({
      model: model,
      temperature: 0,
      apiKey: process.env.GOOGLE_API_KEY
    })
  } else {
    const model = options.model ?? envModel ?? 'qwen3:1.7b'

    chat = new ChatOllama({
      baseUrl: "http://127.0.0.1:11434",
      model: model,
      temperature: 0,
    })
  }

  // Return the stream directly
  if (options.systemPrompt) {
    if (options.debug) {
      console.log(chalk.gray('--- DEBUG: Sending Prompt ---'))
      console.log(chalk.gray('System System:'))
      console.log(chalk.gray(options.systemPrompt))
      console.log(chalk.gray('User Input:'))
      console.log(chalk.gray(input))
      console.log(chalk.gray('-----------------------------'))
    }
    const stream = await chat.stream([
      new SystemMessage(options.systemPrompt),
      new HumanMessage(input)
    ], { signal: options.signal })

    if (options.debug) {
      return (async function* () {
        let fullResponse = ''
        for await (const chunk of stream) {
          yield chunk
          const content = Array.isArray(chunk.content)
            ? chunk.content.map(c => typeof c === 'string' ? c : '').join('')
            : chunk.content
          fullResponse += content
        }
        console.log(chalk.gray('\n--- DEBUG: Response Received ---'))
        console.log(chalk.gray(fullResponse))
        console.log(chalk.gray('--------------------------------'))
      })()
    }
    return stream
  }

  if (options.debug) {
    console.log(chalk.gray('--- DEBUG: Sending Prompt ---'))
    console.log(chalk.gray(input))
    console.log(chalk.gray('-----------------------------'))
  }

  const stream = await chat.stream(input, { signal: options.signal })

  if (options.debug) {
    return (async function* () {
      let fullResponse = ''
      for await (const chunk of stream) {
        yield chunk
        const content = Array.isArray(chunk.content)
          ? chunk.content.map(c => typeof c === 'string' ? c : '').join('')
          : chunk.content
        fullResponse += content
      }
      console.log(chalk.gray('\n--- DEBUG: Response Received ---'))
      console.log(chalk.gray(fullResponse))
      console.log(chalk.gray('--------------------------------'))
    })()
  }
  return stream
}
