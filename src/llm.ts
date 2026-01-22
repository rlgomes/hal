import { ChatOllama } from "@langchain/ollama"
import { ChatGoogleGenerativeAI } from "@langchain/google-genai"

export type LLMProvider = 'ollama' | 'gemini'

export interface LLMOptions {
  provider?: LLMProvider;
  model?: string;
}

export async function createLLMStream(input: string, options: LLMOptions = {}) {
  const provider = options.provider || process.env.LLM_PROVIDER || 'ollama'
  const envModel = process.env.LLM_MODEL

  let chat

  if (provider === 'gemini') {
    const model = options.model || envModel || 'gemini-3-flash-preview'
    chat = new ChatGoogleGenerativeAI({
      model: model,
      apiKey: process.env.GOOGLE_API_KEY
    })
  } else {
    // Ollama (default)
    let model = options.model || envModel

    if (!model) {
      // Auto-detect model if not provided
      model = 'gemma3' // Default fallback
      try {
        const response = await fetch('http://127.0.0.1:11434/api/tags')
        if (response.ok) {
          const data = await response.json() as { models: { name: string }[] }
          if (data.models && data.models.length > 0) {
            model = data.models[0].name
          }
        }
      } catch {
        // Ignore connection errors, let the chat instantiation fail if needed or rely on fallback
      }
    }

    chat = new ChatOllama({
      baseUrl: "http://127.0.0.1:11434",
      model: model,
    })
  }

  // Return the stream directly
  return await chat.stream(input)
}
