import chalk from 'chalk'
import {
  HumanMessage,
  SystemMessage,
  AIMessage,
  BaseMessage
} from '@langchain/core/messages'
import { LLM } from '../llm'
import { saveRoutine } from './storage'
import {
  extractRoutineDefinition,
  parseRoutineMarkdown,
  formatRoutineDefinition
} from './format'
import { ROUTINE_CREATOR_SYSTEM_PROMPT } from './prompts'
import { RoutineDefinition } from './types'
import { getRoutineTools } from '../tools/routines'
import { InteractionHandler, ConsoleInteractionHandler } from '../interaction'
import { extractCron, describeCron } from './cron'

export interface RoutineCreatorOptions {
  debug?: boolean
  showThinking?: boolean
  model?: string
  baseDir?: string
  interaction?: InteractionHandler
}

export function extractSaveTag(text: string): { id: string; content: string } | null {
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

export function synthesizeRoutineFromConversation(
  messages: BaseMessage[],
  initialPrompt: string = ''
): RoutineDefinition | null {
  const allTexts: string[] = []
  let cadence = ''
  let id = ''
  let title = ''
  let objective = ''
  const steps: string[] = []

  if (initialPrompt) {
    allTexts.push(initialPrompt)
  }
  for (const m of messages) {
    if (!(m instanceof SystemMessage) && typeof m.content === 'string') {
      allTexts.push(m.content)
    }
  }
  const combined = allTexts.join('\n')

  // 1. Cadence / Cron
  const extractedCron = extractCron(combined)

  if (extractedCron) {
    const desc = describeCron(extractedCron)
    cadence = desc ? `\`${extractedCron}\` (${desc})` : `\`${extractedCron}\``
  } else {
    const everyMinutesMatch = combined.match(/every\s+(\d+)\s+minutes?/i)
    const everyHoursMatch = combined.match(/every\s+(\d+)\s+hours?/i)
    const dailyMatch = /daily|every\s+day/i.test(combined)
    if (everyMinutesMatch) {
      cadence = `\`*/${everyMinutesMatch[1]} * * * *\` (Every ${everyMinutesMatch[1]} minutes)`
    } else if (everyHoursMatch) {
      cadence = `\`0 */${everyHoursMatch[1]} * * *\` (Every ${everyHoursMatch[1]} hours)`
    } else if (dailyMatch) {
      cadence = '`0 8 * * *` (Daily at 08:00)'
    } else {
      cadence = '`0 8 * * 1-5` (Monday through Friday at 08:00)'
    }
  }

  // 2. Explicit ID and Title
  const explicitIdMatch = combined.match(/\(id:\s*([a-zA-Z0-9_-]+)\)/i) ||
    combined.match(/(?:^|\n)\s*(?:[-*]|\d+\.)?\s*\*\*ID(?::\*\*|\*\*:)[\s*`]*([a-zA-Z0-9_-]+)/i) ||
    combined.match(/(?:^|\n)\s*id:\s*["']?([a-zA-Z0-9_-]+)["']?/i)
  if (explicitIdMatch) {
    id = explicitIdMatch[1].trim()
  }

  const explicitTitleMatch = combined.match(/(?:^|\n)\s*(?:[-*]|\d+\.)?\s*\*\*Title(?::\*\*|\*\*:)[\s*]*([^\r\n]+)/i) ||
    combined.match(/(?:^|\n)\s*title:\s*["']?([^\r\n"']+)["']?/i) ||
    combined.match(/^([A-Z][a-zA-Z0-9\s]+)\s*\(/m)
  if (explicitTitleMatch) {
    title = explicitTitleMatch[1].trim()
  }

  // 3. Objective
  const explicitObjMatch = combined.match(/(?:^|\n)\s*(?:[-*]|\d+\.)?\s*\*\*Objective(?::\*\*|\*\*:)[\s*]*([^\r\n]+)/i) ||
    combined.match(/(?:^|\n)\s*objective:\s*["']?([^\r\n"']+)["']?/i) ||
    combined.match(/Objective\s+is\s+([^\r\n.]+)/i)
  if (explicitObjMatch) {
    objective = explicitObjMatch[1].trim()
  }

  // 4. Steps
  const fmStepsMatch = combined.match(/(?:^|\n)\s*(?:steps|executionSteps):\s*\n((?:\s*-\s*[^\r\n]+\r?\n?)+)/i)
  if (fmStepsMatch) {
    const lines = fmStepsMatch[1].split(/\r?\n/)
    for (const l of lines) {
      const im = l.match(/^\s*-\s*(.+)$/)
      if (im) {
        const raw = im[1].trim().replace(/^["']|["']$/g, '')
        if (raw && !steps.includes(raw) && raw !== '...') {
          steps.push(raw)
        }
      }
    }
  }

  const commandMatches = combined.matchAll(/(?:run|execute)\s+(?:an?\s+)?(`[^`]+`|"[^"]+"[a-zA-Z0-9_\-\s]*|'[^']+'[a-zA-Z0-9_\-\s]*)/gi)
  for (const cmdMatch of commandMatches) {
    const raw = cmdMatch[1].replace(/^[`"']|[`"']$/g, '').trim()
    if (raw && !steps.includes(raw) && !raw.toLowerCase().startsWith('echo')) {
      steps.push(raw)
    }
  }

  const unquotedMatches = combined.matchAll(/(?:run|execute)\s+(?:an?\s+)?([a-zA-Z0-9_./-]+(?:\s+[a-zA-Z0-9_./-]+)*?)(?=\s+(?:every|daily|each|cron|at|on\b)|[.,;\r\n]|$)/gi)
  for (const m of unquotedMatches) {
    const raw = m[1].trim()
    if (raw && !steps.includes(raw) && !raw.toLowerCase().startsWith('echo') && !/^(a|an|the|this|that|task|routine|job|command|script)$/i.test(raw)) {
      steps.push(raw)
    }
  }

  const echoMatch = combined.match(/(echo\s+(?:"[^"]*"|'[^']*'))/i) ||
    combined.match(/(echo\s+[^\r\n,;]+)/i)
  if (echoMatch) {
    const rawEcho = echoMatch[1].trim().replace(/\s+every\s+.*$/i, '')
    const cleanEcho = rawEcho.replace(/['"]/g, '"')
    if (!steps.some(s => s.replace(/['"]/g, '"') === cleanEcho)) {
      steps.push(rawEcho)
    }
  }

  const toolsMatch = combined.match(/tools\s+are\s+([^\r\n.]+)/i)
  if (toolsMatch && steps.length === 0) {
    steps.push(`Execute routine tasks using ${toolsMatch[1].trim()}.`)
  }

  if (steps.length === 0) {
    steps.push('Execute scheduled routine command.')
  }

  if (!title) {
    if (steps.length > 0 && steps[0].toLowerCase().startsWith('echo')) {
      title = 'Echo Hello World'
    } else if (objective) {
      title = objective.replace(/^(Verify|Perform|Run|Check)\s+/i, '$1 ').slice(0, 40).trim()
    } else if (steps.length > 0 && steps[0] !== 'Execute scheduled routine command.') {
      title = steps[0]
        .split(' ')
        .map(w => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ')
    } else {
      title = 'Recurring Routine'
    }
  }

  if (!id) {
    id = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  }

  if (!objective) {
    if (steps.length > 0) {
      objective = `Execute \`${steps[0]}\` on scheduled cadence.`
    } else {
      objective = 'Perform scheduled routine.'
    }
  }

  return {
    id,
    title,
    cadence,
    objective,
    steps,
    executionSteps: steps
  }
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
      // Non-system text for conversation fallback (never include SystemMessage!)
      const nonSystemMessages = activeMessages.filter(m => !(m instanceof SystemMessage))
      const previousAiText = nonSystemMessages
        .filter(m => m instanceof AIMessage)
        .map(m => typeof m.content === 'string' ? m.content : '')
        .join('\n')

      // Check for drafted ROUTINE.md in response or previous assistant messages
      const drafted = extractRoutineDefinition(responseText) ||
      (previousAiText ? extractRoutineDefinition(previousAiText) : null)

      if (drafted) {
        const allText = [initialPrompt, ...nonSystemMessages.map(m => typeof m.content === 'string' ? m.content : '')].join(' ')
        const explicitId = allText.match(/\(id:\s*([a-zA-Z0-9_-]+)\)/i)?.[1]
        const explicitCron = extractCron(allText)

        const routineObj = parseRoutineMarkdown(drafted.content) || drafted
        if (explicitId && routineObj.id !== explicitId) {
          routineObj.id = explicitId
        }
        if (explicitCron && !routineObj.cadence.includes(explicitCron)) {
          const desc = routineObj.cadence.replace(/^`[^`]+`\s*/, '').trim() || describeCron(explicitCron)
          routineObj.cadence = desc ? `\`${explicitCron}\` (${desc.replace(/^\(|\)$/g, '')})` : `\`${explicitCron}\``
        }
        lastRoutineId = routineObj.id
        lastDraftContent = formatRoutineDefinition(routineObj as RoutineDefinition)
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
        if (!lastDraftContent || !lastRoutineId) {
          const fallbackDraft = (previousAiText ? extractRoutineDefinition(previousAiText) : null) ||
          synthesizeRoutineFromConversation(nonSystemMessages, initialPrompt)
          if (fallbackDraft) {
            const allText = [initialPrompt, ...nonSystemMessages.map(m => typeof m.content === 'string' ? m.content : '')].join(' ')
            const explicitId = allText.match(/\(id:\s*([a-zA-Z0-9_-]+)\)/i)?.[1]
            const explicitCron = extractCron(allText)
            const routineObj = ('content' in fallbackDraft ? parseRoutineMarkdown(fallbackDraft.content) : fallbackDraft) || fallbackDraft
            if (explicitId) {
              routineObj.id = explicitId
            }
            if (explicitCron) {
              const desc = routineObj.cadence.replace(/^`[^`]+`\s*/, '').trim() || describeCron(explicitCron)
              routineObj.cadence = desc ? `\`${explicitCron}\` (${desc.replace(/^\(|\)$/g, '')})` : `\`${explicitCron}\``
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
