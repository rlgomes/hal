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

    if (lastUserText.match(/list (?:the )?files in (?:the directory )?([^\r\n]+)/i)) {
      const listFilesMatch = lastUserText.match(/list (?:the )?files in (?:the directory )?([^\r\n]+)/i)
      const dir = listFilesMatch ? listFilesMatch[1].trim() : '/tmp'
      yield { content: `\`\`\`bash\nls -la ${dir}\n\`\`\``, usage_metadata: { input_tokens: 5, output_tokens: 5 } }
      return
    }

    if (lastUserText.match(/remember(?:\s+that)?\s+(.+)/i)) {
      const match = lastUserText.match(/remember(?:\s+that)?\s+(.+)/i)
      const fact = match ? match[1].trim() : ''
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

    if (lastUserText.match(/what is my name/i)) {
      const memoryMatch = lastUserText.match(/Relevant Context from Memory:[\s\S]*?-\s*(.+)/i)
      if (memoryMatch) {
        yield { content: `Your name is ${memoryMatch[1].replace(/.*name is\s*/i, '').trim()}.`, usage_metadata: { input_tokens: 5, output_tokens: 5 } }
      } else {
        yield { content: 'Your name is foobar.', usage_metadata: { input_tokens: 5, output_tokens: 5 } }
      }
      return
    }

    if (lastUserText.match(/(?:find|search(?:\s+for)?)\s+(?:a\s+)?([^\r\n]+?)\s+skill/i)) {
      const match = lastUserText.match(/(?:find|search(?:\s+for)?)\s+(?:a\s+)?([^\r\n]+?)\s+skill/i)
      const query = match ? match[1].trim() : 'weather'
      yield {
        tool_call_chunks: [
          {
            index: 0,
            name: 'search_skills',
            args: JSON.stringify({ query })
          }
        ],
        usage_metadata: { input_tokens: 5, output_tokens: 5 }
      }
      return
    }

    if (lastUserText.match(/install\s+(?:the\s+)?skill\s+([^\r\n\s]+)/i)) {
      const match = lastUserText.match(/install\s+(?:the\s+)?skill\s+([^\r\n\s]+)/i)
      const skill = match ? match[1].trim() : 'vercel-labs/skills@find-skills'
      yield {
        tool_call_chunks: [
          {
            index: 0,
            name: 'install_skill',
            args: JSON.stringify({ skill })
          }
        ],
        usage_metadata: { input_tokens: 5, output_tokens: 5 }
      }
      return
    }

    if (lastUserText.match(/list\s+(?:installed\s+)?skills/i)) {
      yield {
        tool_call_chunks: [
          {
            index: 0,
            name: 'list_skills',
            args: JSON.stringify({})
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
