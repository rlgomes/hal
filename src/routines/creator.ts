import chalk from 'chalk'
import {
  HumanMessage,
  SystemMessage,
  AIMessage,
  BaseMessage
} from '@langchain/core/messages'
import { LLM } from '../llm'
import { getOllamaHost, loadConfig } from '../config'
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
import { RecipeManager } from '../recipes'
import {
  InteractionHandler,
  ConsoleInteractionHandler
} from '../interaction'
import {
  normalizeCadence
} from './cron'

export interface RoutineCreatorOptions {
  debug?: boolean
  showThinking?: boolean
  model?: string
  baseDir?: string
  interaction?: InteractionHandler
}

const EXIT_WORDS = new Set(['exit', 'quit', 'cancel', 'q'])
const CONFIRM_EXACT_WORDS = new Set([
  'y',
  'yes',
  'ok',
  'okay',
  'sure',
  'yep',
  'yeah',
  'confirm',
  'proceed',
  'save',
  'lgtm',
  'approved',
  'perfect',
  'done'
])
const CONFIRM_PHRASE_PATTERNS = [
  /^(?:yes|y|ok|okay|sure|yep|yeah)\s*,?\s*(?:save(?:\s+it|\s+this|\s+routine)?|looks?\s+good|proceed|confirm|please|go\s+ahead|that\s+works)$/i,
  /^(?:please\s+)?save\s+(?:it|this|routine|now)(?:\s+please)?$/i,
  /^please\s+save$/i,
  /^looks?\s+(?:good(?:\s+to\s+me)?|great|fine)(?:\s*,?\s*save\s+it)?$/i,
  /^sounds?\s+(?:good|great)$/i,
  /^(?:go\s+ahead|go\s+for\s+it|all\s+good)$/i
]

export function isExitInput(input: string): boolean {
  return EXIT_WORDS.has(input.trim().toLowerCase())
}

export function extractCancelTag(text: string): boolean {
  return text.includes('<<<CANCEL_ROUTINE>>>')
}

export function isConfirmationInput(input: string): boolean {
  const trimmed = input.trim()
  if (!trimmed) return false

  if (/\b(no|not|don'?t|dont|never|stop|abort|cancel|change|instead|wait)\b/i.test(trimmed)) {
    return false
  }

  if (/[&|;<>]|--?\w+/i.test(trimmed)) {
    return false
  }

  if (/^(?:brew|npm|pnpm|yarn|git|curl|wget|docker|python|node|sh|bash|apt|apt-get|systemctl|cat|echo|chmod|chown)\b/i.test(trimmed)) {
    return false
  }

  const clean = trimmed.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()
  if (!clean) return false

  if (CONFIRM_EXACT_WORDS.has(clean)) {
    return true
  }

  return CONFIRM_PHRASE_PATTERNS.some((pattern) => pattern.test(trimmed) || pattern.test(clean))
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
  return normalizeCadence('', text)
}

function extractField(text: string, fieldName: string): string | null {
  const pattern = new RegExp(
    `(?:^|\\n)\\s*(?:[-*]|\\d+\\.)?\\s*(?:\\*\\*${fieldName}[:\\s]*\\*\\*[:\\s]*|${fieldName}:)\\s*([^\r\n]+)`,
    'i'
  )
  const match = text.match(pattern)
  if (!match) return null
  const raw = match[1].trim()
  const cleaned = raw.replace(/^[`"']+|[`"']+$/g, '').trim()
  return cleaned || null
}

function extractStepsFromText(text: string): string[] {
  const steps: string[] = []

  const addStep = (raw: string) => {
    let cleaned = raw.trim().replace(/^[`"']|[`"']$/g, '').trim()
    cleaned = cleaned.replace(/^(?:run|execute)\s+/i, '').trim()
    if (
      cleaned &&
      cleaned !== '...' &&
      !/^(a|an|the|this|that|task|routine|job|command|script)$/i.test(cleaned)
    ) {
      if (steps.includes(cleaned)) return

      const prefixIdx = steps.findIndex((s) => cleaned.startsWith(`${s} `) || cleaned.startsWith(`${s}-`))
      if (prefixIdx !== -1) {
        steps[prefixIdx] = cleaned
        return
      }

      if (steps.some((s) => s.startsWith(`${cleaned} `) || s.startsWith(`${cleaned}-`))) {
        return
      }

      steps.push(cleaned)
    }
  }

  const stepsBlockMatch = text.match(/(?:^|\n)\s*(?:steps|executionSteps):\s*\n((?:\s*-\s*[^\r\n]+\r?\n?)+)/i)
  if (stepsBlockMatch) {
    const lines = stepsBlockMatch[1].split(/\r?\n/)
    for (const l of lines) {
      const itemMatch = l.match(/^\s*-\s*(.+)$/)
      if (itemMatch) {
        addStep(itemMatch[1])
      }
    }
  }

  const lines = text.split(/\r?\n/)
  for (const line of lines) {
    const trimmed = line.trim().replace(/^>\s*/, '')
    if (/^(?:brew|npm|pnpm|yarn|git|curl|wget|docker|python|node|sh|bash|apt|apt-get|systemctl)\b/i.test(trimmed)) {
      if (trimmed.includes('&&')) {
        const parts = trimmed.split('&&')
        for (const p of parts) {
          addStep(p)
        }
      } else {
        addStep(trimmed)
      }
    }
  }

  const quotedCommands = text.matchAll(/(?:to\s+(?:run|execute)|run|execute|to)\s+(?:an?\s+)?(`[^`]+`|"[^"]+"[a-zA-Z0-9_\-\s]*|'[^']+'[a-zA-Z0-9_\-\s]*)/gi)
  for (const cmd of quotedCommands) {
    const raw = cmd[1].replace(/^[`"']|[`"']$/g, '').trim()
    if (!raw.toLowerCase().startsWith('echo')) {
      addStep(raw)
    }
  }

  const unquotedCommands = text.matchAll(/(?:to\s+(?:run|execute)|run|execute|to)\s+(?:an?\s+)?([a-zA-Z0-9_./-]+(?:\s+[a-zA-Z0-9_./-]+)*?)(?=\s+(?:every|daily|each|cron|at|on\b)|[.,;\r\n]|$)/gi)
  for (const m of unquotedCommands) {
    const raw = m[1].trim()
    if (!raw.toLowerCase().startsWith('echo')) {
      if (raw.includes(' and ')) {
        const sub = raw.split(/\s+and\s+/)
        for (const s of sub) {
          addStep(s)
        }
      } else {
        addStep(raw)
      }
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
  if (id) {
    const cleaned = id.toLowerCase().replace(/[^a-z0-9_-]+/g, '').replace(/^-|-$/g, '')
    if (cleaned) return cleaned
  }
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
    const savedRecipes = new RecipeManager().getAll()
    const recipesContext = savedRecipes.length > 0
      ? `\n\n# AVAILABLE SAVED RECIPES:\n${savedRecipes.map(r => `- ${r.name}: ${r.description} -> ${r.command}`).join('\n')}`
      : ''
    const systemPrompt = `${ROUTINE_CREATOR_SYSTEM_PROMPT}${recipesContext}`
    const llm = new LLM({
      agentName: 'core',
      model: options.model,
      systemPromptSuffix: systemPrompt,
      ollamaHost: getOllamaHost(loadConfig())
    })
    const baseMessages: BaseMessage[] = [
      new SystemMessage(systemPrompt)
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

    const isDebug = Boolean(options.debug || process.env.DEBUG)

    while (true) {
      if (isDebug) {
        console.log(chalk.green('--- DEBUG: Sending Messages to LLM ---'))
        activeMessages.forEach((m, i) => {
          console.log(chalk.green(`[Message ${i} - ${m.constructor.name}]:`))
          console.log(chalk.gray(typeof m.content === 'string' ? m.content : JSON.stringify(m.content, null, 2)))
        })
        console.log(chalk.green('--------------------------------------'))
      }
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

        const routineObj = parseRoutineMarkdown(drafted.content) || drafted
        if (explicitId && routineObj.id !== explicitId) {
          routineObj.id = explicitId
        }
        routineObj.cadence = normalizeCadence(routineObj.cadence, allText)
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
        const currentNonSystemMessages = activeMessages.filter((m) => !(m instanceof SystemMessage))
        const currentAiText = currentNonSystemMessages
          .filter((m) => m instanceof AIMessage)
          .map((m) => (typeof m.content === 'string' ? m.content : ''))
          .join('\n')

        if (!lastDraftContent || !lastRoutineId) {
          const fallbackDraft = (currentAiText ? extractRoutineDefinition(currentAiText) : null) ||
            synthesizeRoutineFromConversation(currentNonSystemMessages, initialPrompt)
          if (fallbackDraft) {
            const allText = [initialPrompt, ...currentNonSystemMessages.map((m) => (typeof m.content === 'string' ? m.content : ''))].join(' ')
            const explicitId = allText.match(/\(id:\s*([a-zA-Z0-9_-]+)\)/i)?.[1]
            const routineObj = ('content' in fallbackDraft ? parseRoutineMarkdown(fallbackDraft.content) : fallbackDraft) || fallbackDraft
            if (explicitId) {
              routineObj.id = explicitId
            }
            routineObj.cadence = normalizeCadence(routineObj.cadence, allText)
            const hasRealSteps = routineObj.steps && routineObj.steps.length > 0 &&
              !(routineObj.steps.length === 1 && routineObj.steps[0] === 'Execute scheduled routine command.')
            if (hasRealSteps || ('content' in fallbackDraft)) {
              lastRoutineId = routineObj.id
              lastDraftContent = formatRoutineDefinition(routineObj as RoutineDefinition)
            }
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
