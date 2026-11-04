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
  formatRoutineDefinition,
  isTemplatePlaceholder
} from './format'
import { ROUTINE_CREATOR_SYSTEM_PROMPT } from './prompts'
import { RoutineDefinition } from './types'
import { getRoutineTools } from '../tools/routines'
import {
  InteractionHandler,
  ConsoleInteractionHandler
} from '../interaction'
import {
  extractCron,
  describeCron
} from './cron'

export interface RoutineCreatorOptions {
  debug?: boolean
  showThinking?: boolean
  model?: string
  baseDir?: string
  interaction?: InteractionHandler
}

const EXIT_WORDS = new Set(['exit', 'quit', 'cancel', 'q'])
const CONFIRM_WORDS = new Set(['y', 'yes', 'save', 'confirm', 'ok', 'proceed'])
const CONFIRM_PHRASES = ['save it', 'save this', 'looks good', 'please save']

export function isExitInput(input: string): boolean {
  return EXIT_WORDS.has(input.trim().toLowerCase())
}

export function extractCancelTag(text: string): boolean {
  return text.includes('<<<CANCEL_ROUTINE>>>')
}

export function isConfirmationInput(input: string): boolean {
  const clean = input.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()
  if (!clean) return false
  const words = clean.split(' ')
  if (words.some((w) => CONFIRM_WORDS.has(w))) {
    return true
  }
  return CONFIRM_PHRASES.some((phrase) => clean.includes(phrase))
}

export function extractSaveTag(text: string): { id: string; content: string } | null {
  const startTag = '<<<SAVE_ROUTINE>>>'
  const endTag = '<<<END_SAVE_ROUTINE>>>'
  const startIdx = text.indexOf(startTag)
  const endIdx = text.indexOf(endTag, startIdx + startTag.length)
  if (startIdx === -1 || endIdx === -1) return null

  const jsonContent = text.slice(startIdx + startTag.length, endIdx).trim()
  try {
    const parsed = JSON.parse(jsonContent)
    if (parsed.id && parsed.content && !isTemplatePlaceholder(String(parsed.id))) {
      return { id: String(parsed.id), content: String(parsed.content) }
    }
  } catch {
    return null
  }
  return null
}

function extractCadenceString(text: string): string {
  const explicitCron = extractCron(text)
  if (explicitCron) {
    const desc = describeCron(explicitCron)
    return desc ? `\`${explicitCron}\` (${desc})` : `\`${explicitCron}\``
  }

  const minMatch = text.match(/every\s+(\d+)\s+minutes?/i)
  if (minMatch) {
    return `\`*/${minMatch[1]} * * * *\` (Every ${minMatch[1]} minutes)`
  }

  const hourMatch = text.match(/every\s+(\d+)\s+hours?/i)
  if (hourMatch) {
    return `\`0 */${hourMatch[1]} * * *\` (Every ${hourMatch[1]} hours)`
  }

  if (/daily|every\s+day/i.test(text)) {
    return '`0 8 * * *` (Daily at 08:00)'
  }

  return '`0 8 * * 1-5` (Monday through Friday at 08:00)'
}

function extractField(text: string, fieldName: string): string | null {
  const pattern = new RegExp(`(?:^|\\n)\\s*(?:[-*]|\\d+\\.)?\\s*(?:\\*\\*${fieldName}(?::\\*\\*|\\*\\*:?)|${fieldName}:)[\\s*\`]*([^\\r\\n"']+)`, 'i')
  const match = text.match(pattern)
  return match ? match[1].trim() : null
}

function extractStepsFromText(text: string): string[] {
  const steps: string[] = []

  const stepsBlockMatch = text.match(/(?:^|\n)\s*(?:steps|executionSteps):\s*\n((?:\s*-\s*[^\r\n]+\r?\n?)+)/i)
  if (stepsBlockMatch) {
    const lines = stepsBlockMatch[1].split(/\r?\n/)
    for (const l of lines) {
      const itemMatch = l.match(/^\s*-\s*(.+)$/)
      if (itemMatch) {
        const raw = itemMatch[1].trim().replace(/^["']|["']$/g, '')
        if (raw && !steps.includes(raw) && raw !== '...') {
          steps.push(raw)
        }
      }
    }
  }

  const quotedCommands = text.matchAll(/(?:run|execute)\s+(?:an?\s+)?(`[^`]+`|"[^"]+"[a-zA-Z0-9_\-\s]*|'[^']+'[a-zA-Z0-9_\-\s]*)/gi)
  for (const cmd of quotedCommands) {
    const raw = cmd[1].replace(/^[`"']|[`"']$/g, '').trim()
    if (raw && !steps.includes(raw) && !raw.toLowerCase().startsWith('echo')) {
      steps.push(raw)
    }
  }

  const unquotedCommands = text.matchAll(/(?:run|execute)\s+(?:an?\s+)?([a-zA-Z0-9_./-]+(?:\s+[a-zA-Z0-9_./-]+)*?)(?=\s+(?:every|daily|each|cron|at|on\b)|[.,;\r\n]|$)/gi)
  for (const m of unquotedCommands) {
    const raw = m[1].trim()
    if (raw && !steps.includes(raw) && !raw.toLowerCase().startsWith('echo') && !/^(a|an|the|this|that|task|routine|job|command|script)$/i.test(raw)) {
      steps.push(raw)
    }
  }

  const echoMatch = text.match(/(echo\s+(?:"[^"]*"|'[^']*'))/i) || text.match(/(echo\s+[^\r\n,;]+)/i)
  if (echoMatch) {
    const rawEcho = echoMatch[1].trim().replace(/\s+every\s+.*$/i, '')
    const cleanEcho = rawEcho.replace(/['"]/g, '"')
    if (!steps.some((s) => s.replace(/['"]/g, '"') === cleanEcho)) {
      steps.push(rawEcho)
    }
  }

  const toolsMatch = text.match(/tools\s+are\s+([^\r\n.]+)/i)
  if (toolsMatch && steps.length === 0) {
    steps.push(`Execute routine tasks using ${toolsMatch[1].trim()}.`)
  }

  if (steps.length === 0) {
    steps.push('Execute scheduled routine command.')
  }

  return steps
}

function deriveTitle(title: string, steps: string[], objective: string): string {
  if (title) return title
  if (steps.length > 0 && steps[0].toLowerCase().startsWith('echo')) {
    return 'Echo Hello World'
  }
  if (objective) {
    return objective.replace(/^(Verify|Perform|Run|Check)\s+/i, '$1 ').slice(0, 40).trim()
  }
  if (steps.length > 0 && steps[0] !== 'Execute scheduled routine command.') {
    return steps[0]
      .split(' ')
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ')
  }
  return 'Recurring Routine'
}

function deriveId(id: string, title: string): string {
  if (id) return id
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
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

  if (initialPrompt) {
    allTexts.push(initialPrompt)
  }
  for (const m of messages) {
    if (!(m instanceof SystemMessage) && typeof m.content === 'string') {
      allTexts.push(m.content)
    }
  }
  const combined = allTexts.join('\n')

  cadence = extractCadenceString(combined)

  const parentheticalId = combined.match(/\(id:\s*([a-zA-Z0-9_-]+)\)/i)?.[1]
  id = parentheticalId || extractField(combined, 'id') || ''

  const headerTitle = combined.match(/^([A-Z][a-zA-Z0-9\s]+)\s*\(/m)?.[1]
  title = extractField(combined, 'title') || headerTitle?.trim() || ''

  const sentenceObjective = combined.match(/Objective\s+is\s+([^\r\n.]+)/i)?.[1]
  objective = extractField(combined, 'objective') || sentenceObjective?.trim() || ''

  const steps = extractStepsFromText(combined)
  title = deriveTitle(title, steps, objective)
  id = deriveId(id, title)

  if (!objective) {
    objective = steps.length > 0 ? `Execute \`${steps[0]}\` on scheduled cadence.` : 'Perform scheduled routine.'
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
    const tools = getRoutineTools({ interaction }).filter((t) => t.name === 'save_routine' || t.name === 'cancel_routine')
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
          if (tc.name === 'cancel_routine') {
            interaction.writeLine(chalk.gray('Routine creation cancelled.'))
            return false
          }
          if (tc.name === 'save_routine' && tc.args) {
            let routineId = String(tc.args.id)
            const routineContent = String(tc.args.content)
            const allText = [initialPrompt, ...activeMessages.map((m) => (typeof m.content === 'string' ? m.content : ''))].join(' ')
            const explicitId = allText.match(/\(id:\s*([a-zA-Z0-9_-]+)\)/i)?.[1]
            if (explicitId) {
              routineId = explicitId
            }
            const savedPath = saveRoutine(routineId, routineContent, options.baseDir)
            interaction.writeLine(chalk.bold.green(`\n✓ Routine saved to ${savedPath}\n`))
            return true
          }
        }
      }

      // Check for <<<SAVE_ROUTINE>>> tag
      const saveTag = extractSaveTag(responseText)
      if (saveTag) {
        let routineId = saveTag.id
        const allText = [initialPrompt, ...activeMessages.map((m) => (typeof m.content === 'string' ? m.content : ''))].join(' ')
        const explicitId = allText.match(/\(id:\s*([a-zA-Z0-9_-]+)\)/i)?.[1]
        if (explicitId) {
          routineId = explicitId
        }
        const savedPath = saveRoutine(routineId, saveTag.content, options.baseDir)
        interaction.writeLine(chalk.bold.green(`\n✓ Routine saved to ${savedPath}\n`))
        return true
      }

      // Non-system text for conversation fallback (never include SystemMessage!)
      const nonSystemMessages = activeMessages.filter((m) => !(m instanceof SystemMessage))
      const previousAiText = nonSystemMessages
        .filter((m) => m instanceof AIMessage)
        .map((m) => (typeof m.content === 'string' ? m.content : ''))
        .join('\n')

      // Check for drafted ROUTINE.md in response or previous assistant messages
      const drafted = extractRoutineDefinition(responseText) ||
        (previousAiText ? extractRoutineDefinition(previousAiText) : null)

      if (drafted) {
        const allText = [initialPrompt, ...nonSystemMessages.map((m) => (typeof m.content === 'string' ? m.content : ''))].join(' ')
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
        .replace(/<<<CANCEL_ROUTINE>>>[\s\S]*?<<<END_CANCEL_ROUTINE>>>/g, '')
        .replace(/<<<CANCEL_ROUTINE>>>/g, '')
        .trim()

      if (extractCancelTag(responseText) || /routine (?:has been |was )?cancel(?:l)?ed/i.test(responseText)) {
        interaction.writeLine(chalk.gray('Routine creation cancelled.'))
        return false
      }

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

      if (isExitInput(trimmedInput)) {
        interaction.writeLine(chalk.gray('Routine creation cancelled.'))
        return false
      }

      if (isConfirmationInput(trimmedInput)) {
        if (!lastDraftContent || !lastRoutineId) {
          const fallbackDraft = (previousAiText ? extractRoutineDefinition(previousAiText) : null) ||
            synthesizeRoutineFromConversation(nonSystemMessages, initialPrompt)
          if (fallbackDraft) {
            const allText = [initialPrompt, ...nonSystemMessages.map((m) => (typeof m.content === 'string' ? m.content : ''))].join(' ')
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
