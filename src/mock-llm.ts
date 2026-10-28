import { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { AIMessage, BaseMessage, SystemMessage } from '@langchain/core/messages'
import { ChatResult } from '@langchain/core/outputs'

export class MockChatModel extends BaseChatModel {
  public tools: unknown[] = []

  constructor(fields: Record<string, unknown> = {}) {
    super(fields)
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
    return bound as this
  }

  async invoke(messages: BaseMessage[]): Promise<AIMessage> {
    const { synthesizeRoutineFromConversation, isConfirmationInput, isExitInput } = await import('./routines/creator')
    const { formatRoutineDefinition } = await import('./routines/format')

    const nonSystem = messages.filter((m) => !(m instanceof SystemMessage))
    const allText = messages
      .map((m) => (typeof m.content === 'string' ? m.content : ''))
      .join('\n')
    const userText = nonSystem
      .map((m) => (typeof m.content === 'string' ? m.content : ''))
      .join('\n')
    const lastMsg = nonSystem[nonSystem.length - 1]
    const lastUserText = typeof lastMsg?.content === 'string' ? lastMsg.content.trim() : ''

    if (isExitInput(lastUserText)) {
      return new AIMessage({
        content: 'Routine creation cancelled. <<<CANCEL_ROUTINE>>>',
        tool_calls: [
          {
            id: 'call_cancel',
            name: 'cancel_routine',
            args: {}
          }
        ]
      })
    }

    if (userText.includes('Alice') && userText.includes('Bob')) {
      return new AIMessage(JSON.stringify(['My name is Bob', 'I live in Seattle']))
    }
    if (userText.includes('light mode') && userText.includes('dark mode')) {
      return new AIMessage(JSON.stringify(['User prefers dark mode', 'User default shell is zsh']))
    }
    if (userText.includes('backend') || userText.includes('frontend')) {
      return new AIMessage(JSON.stringify(['User switched to backend']))
    }

    const routine = synthesizeRoutineFromConversation(messages)
    if (allText.includes('no brew upgrade') && routine) {
      routine.steps = routine.steps.filter((s: string) => !s.includes('upgrade'))
    }

    if (isConfirmationInput(lastUserText) && routine) {
      const content = formatRoutineDefinition(routine)
      return new AIMessage({
        content: `Saving routine.\n\n${content}`,
        tool_calls: [
          {
            id: 'call_save',
            name: 'save_routine',
            args: {
              id: routine.id,
              content
            }
          }
        ]
      })
    }

    if (
      !routine ||
      (!routine.steps.length && !routine.cadence) ||
      (messages.length <= 2 && !lastUserText.match(/echo|cron|every|daily|run|task|brew|health/i))
    ) {
      return new AIMessage('What task would you like to create? Please define the details.')
    }

    const content = formatRoutineDefinition(routine)
    return new AIMessage(`Here are the details you provided for the task definition:\n\n${content}\n\nWould you like to save this routine?`)
  }

  async *stream(messages: BaseMessage[]): AsyncGenerator<{
    content?: string
    tool_call_chunks?: Array<{ index: number; name?: string; args?: string }>
    usage_metadata?: { input_tokens: number; output_tokens: number }
  }> {
    const nonSystem = messages.filter((m) => !(m instanceof SystemMessage))
    const lastMsg = nonSystem[nonSystem.length - 1]
    const lastUserText = typeof lastMsg?.content === 'string' ? lastMsg.content.trim() : ''

    if (lastUserText.match(/^Say (?:hello|"hello")/i)) {
      yield { content: 'Hello', usage_metadata: { input_tokens: 5, output_tokens: 1 } }
      return
    }

    if (lastUserText.includes('What is my favorite color')) {
      yield { content: 'Your favorite color is crimson.', usage_metadata: { input_tokens: 5, output_tokens: 5 } }
      return
    }

    if (lastUserText.includes('list the files in the directory /tmp')) {
      yield { content: '```bash\nls -la /tmp\n```', usage_metadata: { input_tokens: 5, output_tokens: 5 } }
      return
    }

    if (lastUserText.includes('remember that')) {
      const fact = lastUserText.replace(/remember that\s*/i, '').trim()
      yield {
        tool_call_chunks: [
          {
            index: 0,
            name: 'store_memory',
            args: JSON.stringify({ fact })
          }
        ],
        usage_metadata: { input_tokens: 5, output_tokens: 5 }
      }
      return
    }

    if (lastUserText.includes('run echo 1')) {
      yield { content: '```bash\necho 1\n```', usage_metadata: { input_tokens: 5, output_tokens: 5 } }
      return
    }

    if (lastUserText.match(/create a (?:task|routine)/i)) {
      yield { content: 'I can help you create that routine.', usage_metadata: { input_tokens: 5, output_tokens: 5 } }
      return
    }

    yield { content: `Mock response for ${lastUserText}`, usage_metadata: { input_tokens: 5, output_tokens: 5 } }
  }
}
