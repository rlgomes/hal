import chalk from 'chalk'
import {
  HumanMessage,
  SystemMessage,
  AIMessage,
  BaseMessage
} from '@langchain/core/messages'
import { LLM } from '../llm'
import { saveRoutine } from './storage'
import { extractRoutineDefinition, parseRoutineMarkdown, formatRoutineDefinition } from './format'
import { ROUTINE_CREATOR_SYSTEM_PROMPT } from './prompts'
import { RoutineDefinition } from './types'
import { getRoutineTools } from '../tools/jobs'
import { InteractionHandler, ConsoleInteractionHandler } from '../interaction'

export interface RoutineCreatorOptions {
  debug?: boolean
  showThinking?: boolean
  model?: string
  baseDir?: string
  interaction?: InteractionHandler
}

function extractSaveTag(text: string): { id: string; content: string } | null {
  const match = text.match(/<<<SAVE_ROUTINE>>>\s*\n([\s\S]*?)\n<<<END_SAVE_ROUTINE>>>/)
  if (!match) return null
  try {
    const parsed = JSON.parse(match[1])
    if (parsed.id && parsed.content) {
      return { id: String(parsed.id), content: String(parsed.content) }
    }
  } catch {
    return null
  }
  return null
}

export async function runRoutineCreatorInteractive(
  initialPrompt: string,
  options: RoutineCreatorOptions = {}
): Promise<boolean> {
  const isLocalInteraction = !options.interaction
  const interaction = options.interaction || new ConsoleInteractionHandler()
  try {
    const tools = getRoutineTools({ interaction }).filter((t) => t.name === 'save_routine')
    const llm = new LLM({
      agentName: 'core',
      model: options.model,
      systemPromptSuffix: ROUTINE_CREATOR_SYSTEM_PROMPT
    })
    const baseMessages: BaseMessage[] = [
      new SystemMessage(ROUTINE_CREATOR_SYSTEM_PROMPT)
    ]

    let lastDraftContent = ''
    let lastRoutineId = ''
    let userConfirmed = false
    const activeMessages: BaseMessage[] = [...baseMessages]
    const currentPrompt = initialPrompt.trim()

    interaction.writeLine(chalk.bold.cyan('\n🤖 Hal Recurring Routine Creator'))
    interaction.writeLine(chalk.gray('Interactive discussion mode. Type "exit" or "cancel" anytime to abort.\n'))

  await llm.preload()

  if (currentPrompt) {
    activeMessages.push(new HumanMessage(currentPrompt))
  } else {
    activeMessages.push(new HumanMessage('I want to create a new recurring routine.'))
  }

  while (true) {
    interaction.startProgress?.('Designing routine...')
    const modelWithTools = llm.getDelegate().bindTools(tools)
    const response = await modelWithTools.invoke(activeMessages)
    interaction.stopProgress?.()
    let responseText = ''

    if (typeof response.content === 'string') {
      responseText = response.content
    } else if (Array.isArray(response.content)) {
      responseText = response.content
        .map((part) => (typeof part === 'string' ? part : (part as { text?: string }).text || ''))
        .join('')
    }

    // Check tool calls from LangChain
    const toolCalls = (response as unknown as { tool_calls?: Array<{ name: string; args: Record<string, unknown> }> }).tool_calls
    if (toolCalls && toolCalls.length > 0) {
      for (const tc of toolCalls) {
        if (tc.name === 'save_routine' && tc.args) {
          const routineId = String(tc.args.id)
          const routineContent = String(tc.args.content)
          const savedPath = saveRoutine(routineId, routineContent, options.baseDir)
          interaction.writeLine(chalk.bold.green(`\n✓ Routine saved to ${savedPath}\n`))
          return true
        }
      }
    }

    // Check for <<<SAVE_ROUTINE>>> tag
    const saveTag = extractSaveTag(responseText)
    if (saveTag) {
      const savedPath = saveRoutine(saveTag.id, saveTag.content, options.baseDir)
      interaction.writeLine(chalk.bold.green(`\n✓ Routine saved to ${savedPath}\n`))
      return true
    }

    // Check for drafted ROUTINE.md in response or conversation
    const drafted = extractRoutineDefinition(responseText) ||
      extractRoutineDefinition(activeMessages.map(m => typeof m.content === 'string' ? m.content : '').join('\n'))

    if (drafted) {
      const allText = activeMessages
        .map(m => typeof m.content === 'string' ? m.content : '')
        .join(' ')
      const explicitId = allText.match(/\(id:\s*([a-zA-Z0-9_-]+)\)/i)?.[1]
      const cronMatch = allText.match(/cron\s*["']?([\d*,\-/]+(?:\s+[\d*,\-/]+){4})["']?/i)

      const routineObj = parseRoutineMarkdown(drafted.content) || drafted
      if (explicitId && routineObj.id !== explicitId) {
        routineObj.id = explicitId
      }
      if (cronMatch && !routineObj.cadence.includes(cronMatch[1])) {
        const desc = routineObj.cadence.replace(/^`[^`]+`\s*/, '').trim()
        routineObj.cadence = desc ? `\`${cronMatch[1]}\` (${desc.replace(/^\(|\)$/g, '')})` : `\`${cronMatch[1]}\``
      }
      lastRoutineId = routineObj.id
      lastDraftContent = formatRoutineDefinition(routineObj as RoutineDefinition)
    }

    // If user had already confirmed in a previous turn and we now have a draft: save!
    if (userConfirmed && lastDraftContent && lastRoutineId) {
      const savedPath = saveRoutine(lastRoutineId, lastDraftContent, options.baseDir)
      interaction.writeLine(chalk.bold.green(`\n✓ Routine saved to ${savedPath}\n`))
      return true
    }

    // Clean display of response text
    const cleanedText = responseText
      .replace(/<<<SAVE_ROUTINE>>>[\s\S]*?<<<END_SAVE_ROUTINE>>>/g, '')
      .trim()

    if (cleanedText) {
      interaction.writeLine(chalk.cyan('Hal:') + ' ' + cleanedText + '\n')
    }

    activeMessages.push(new AIMessage(responseText))

    // Prompt user for input
    const userInput = await interaction.ask(chalk.bold.yellow('> '))

    if (userInput === null) {
      interaction.writeLine(chalk.gray('\nSession closed.'))
      return false
    }

    const trimmedInput = userInput.trim()

    if (/^(exit|quit|cancel|q)$/i.test(trimmedInput)) {
      interaction.writeLine(chalk.gray('Routine creation cancelled.'))
      return false
    }

    const normalizedInput = trimmedInput.replace(/[^a-zA-Z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()
    const isConfirmation =
      /^(y|yes|save|save\s+it|looks\s+good|confirm|ok|proceed)\b/i.test(normalizedInput) ||
      /\b(save\s+it|save\s+this|looks\s+good|please\s+save)\b/i.test(normalizedInput)

    if (isConfirmation) {
      userConfirmed = true
      if (!lastDraftContent || !lastRoutineId) {
        const fallbackDraft = extractRoutineDefinition(activeMessages.map(m => typeof m.content === 'string' ? m.content : '').join('\n'))
        if (fallbackDraft) {
          const allText = activeMessages.map(m => typeof m.content === 'string' ? m.content : '').join(' ')
          const explicitId = allText.match(/\(id:\s*([a-zA-Z0-9_-]+)\)/i)?.[1]
          const cronMatch = allText.match(/cron\s*["']?([\d*,\-/]+(?:\s+[\d*,\-/]+){4})["']?/i)
          const routineObj = parseRoutineMarkdown(fallbackDraft.content) || fallbackDraft
          if (explicitId && routineObj.id !== explicitId) {
            routineObj.id = explicitId
          }
          if (cronMatch && !routineObj.cadence.includes(cronMatch[1])) {
            const desc = routineObj.cadence.replace(/^`[^`]+`\s*/, '').trim()
            routineObj.cadence = desc ? `\`${cronMatch[1]}\` (${desc.replace(/^\(|\)$/g, '')})` : `\`${cronMatch[1]}\``
          }
          lastRoutineId = routineObj.id
          lastDraftContent = formatRoutineDefinition(routineObj as RoutineDefinition)
        }
      }
      if (lastDraftContent && lastRoutineId) {
        const savedPath = saveRoutine(lastRoutineId, lastDraftContent, options.baseDir)
        interaction.writeLine(chalk.bold.green(`\n✓ Routine saved to ${savedPath}\n`))
        return true
      }
    }

    // Add user input to conversation and continue discussion
    activeMessages.push(new HumanMessage(trimmedInput))
  }
  } finally {
    if (isLocalInteraction) {
      interaction.close?.()
    }
  }
}
