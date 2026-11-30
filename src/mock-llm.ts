import { BaseChatModel } from '@langchain/core/language_models/chat_models'
import {
  AIMessage,
  BaseMessage,
  SystemMessage
} from '@langchain/core/messages'
import { ChatResult } from '@langchain/core/outputs'

export type MockResponse =
  | string
  | { content?: string; tool_calls?: Array<{ id?: string; name: string; args?: Record<string, unknown> }> }
  | AIMessage
  | ((messages: BaseMessage[]) => Promise<AIMessage | string> | AIMessage | string)

export interface MockRule {
  match: string | RegExp | ((text: string, messages: BaseMessage[]) => boolean)
  response: MockResponse
  once?: boolean
  delayMs?: number
}

async function toAIMessage(res: MockResponse, messages: BaseMessage[]): Promise<AIMessage> {
  const evaluated = typeof res === 'function' ? await res(messages) : res
  if (evaluated instanceof AIMessage) {
    return evaluated
  }
  if (typeof evaluated === 'string') {
    return new AIMessage(evaluated)
  }
  return new AIMessage({
    content: evaluated.content || '',
    tool_calls: evaluated.tool_calls?.map((tc, idx) => ({
      id: tc.id || `call_${idx}`,
      name: tc.name,
      args: tc.args || {}
    })) || []
  })
}

export class MockChatModel extends BaseChatModel {
  public tools: unknown[] = []
  private rules: MockRule[] = []
  private static staticRules: MockRule[] = []

  constructor(fields: Record<string, unknown> = {}) {
    super(fields)
    this.loadEnvRules()
  }

  private loadEnvRules(): void {
    if (process.env.HAL_MOCK_RULES) {
      try {
        const parsed = JSON.parse(process.env.HAL_MOCK_RULES)
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (item && item.match && item.response !== undefined) {
              this.rules.push({
                match: item.match,
                response: item.response,
                once: item.once,
                delayMs: typeof item.delayMs === 'number' ? item.delayMs : undefined
              })
            }
          }
        }
      } catch {
        // Ignore invalid env rules
      }
    }
  }

  _llmType(): string {
    return 'mock'
  }

  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    const aiMessage = await this.invoke(messages)
    return {
      generations: [
        {
          text: typeof aiMessage.content === 'string' ? aiMessage.content : '',
          message: aiMessage
        }
      ]
    }
  }

  bindTools(tools: unknown[]): this {
    const bound = new MockChatModel()
    bound.tools = tools
    bound.rules = [...this.rules]
    return bound as this
  }

  addResponse(match: MockRule['match'], response: MockResponse, options: { once?: boolean } = {}): this {
    this.rules.push({ match, response, once: options.once })
    return this
  }

  clearResponses(): this {
    this.rules = []
    return this
  }

  static addRule(match: MockRule['match'], response: MockResponse, options: { once?: boolean } = {}): typeof MockChatModel {
    MockChatModel.staticRules.push({ match, response, once: options.once })
    return MockChatModel
  }

  static addResponse(match: MockRule['match'], response: MockResponse, options: { once?: boolean } = {}): typeof MockChatModel {
    return MockChatModel.addRule(match, response, options)
  }

  static resetRules(): void {
    MockChatModel.staticRules = []
  }

  async invoke(messages: BaseMessage[]): Promise<AIMessage> {
    const nonSystem = messages.filter((m) => !(m instanceof SystemMessage))
    const allText = messages
      .map((m) => (typeof m.content === 'string' ? m.content : ''))
      .join('\n')
    const lastMsg = nonSystem[nonSystem.length - 1]
    const lastUserText = typeof lastMsg?.content === 'string' ? lastMsg.content.trim() : ''

    const matchesText = (rule: MockRule, text: string) => {
      if (typeof rule.match === 'string') {
        return text.toLowerCase().includes(rule.match.toLowerCase())
      }
      if (rule.match instanceof RegExp) {
        return rule.match.test(text)
      }
      if (typeof rule.match === 'function') {
        return rule.match(text, messages)
      }
      return false
    }

    const findRuleIndex = (rules: MockRule[]) => {
      if (lastUserText) {
        const lastIndex = rules.findIndex((r) => matchesText(r, lastUserText))
        if (lastIndex !== -1) return lastIndex
      }
      return rules.findIndex((r) => matchesText(r, allText))
    }

    const instanceIndex = findRuleIndex(this.rules)
    if (instanceIndex !== -1) {
      const rule = this.rules[instanceIndex]
      if (rule.once) {
        this.rules.splice(instanceIndex, 1)
      }
      if (rule.delayMs && rule.delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, rule.delayMs))
      }
      return toAIMessage(rule.response, messages)
    }

    const staticIndex = findRuleIndex(MockChatModel.staticRules)
    if (staticIndex !== -1) {
      const rule = MockChatModel.staticRules[staticIndex]
      if (rule.once) {
        MockChatModel.staticRules.splice(staticIndex, 1)
      }
      return toAIMessage(rule.response, messages)
    }

    return new AIMessage(`Mock response for ${lastUserText || allText || 'invoke'}`)
  }

  async *stream(messages: BaseMessage[]): AsyncGenerator<{
    content?: string
    tool_call_chunks?: Array<{ index: number; name?: string; args?: string }>
    usage_metadata?: { input_tokens: number; output_tokens: number }
  }> {
    const aiMessage = await this.invoke(messages)
    const toolCalls = (aiMessage as unknown as { tool_calls?: Array<{ name: string; args: Record<string, unknown> | string }> }).tool_calls

    if (toolCalls && toolCalls.length > 0) {
      yield {
        tool_call_chunks: toolCalls.map((tc, idx) => ({
          index: idx,
          name: tc.name,
          args: typeof tc.args === 'string' ? tc.args : JSON.stringify(tc.args || {})
        })),
        usage_metadata: { input_tokens: 5, output_tokens: 5 }
      }
      return
    }

    const content = typeof aiMessage.content === 'string' ? aiMessage.content : JSON.stringify(aiMessage.content || '')
    yield {
      content,
      usage_metadata: { input_tokens: 5, output_tokens: 5 }
    }
  }
}
