import * as readline from 'readline'
import chalk from 'chalk'
import {
  HumanMessage,
  SystemMessage,
  AIMessage,
  BaseMessage
} from '@langchain/core/messages'
import { LLM } from '../llm'
import { saveJob } from './storage'
import { extractJobDefinition } from './format'
import { TASK_CREATOR_SYSTEM_PROMPT } from './prompts'
import { getJobTools } from '../tools/jobs'

export interface JobCreatorOptions {
  debug?: boolean
  showThinking?: boolean
  model?: string
  baseDir?: string
}

function extractSaveTag(text: string): { id: string; content: string } | null {
  const match = text.match(/<<<SAVE_JOB>>>\s*\n([\s\S]*?)\n<<<END_SAVE_JOB>>>/)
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

export async function runJobCreatorInteractive(
  initialPrompt: string,
  options: JobCreatorOptions = {}
): Promise<boolean> {
  const tools = getJobTools().filter((t) => t.name === 'save_job')
  const llm = new LLM({
    agentName: 'core',
    model: options.model,
    systemPromptSuffix: TASK_CREATOR_SYSTEM_PROMPT
  })
  const baseMessages: BaseMessage[] = [
    new SystemMessage(TASK_CREATOR_SYSTEM_PROMPT)
  ]
  const wasRaw = Boolean(process.stdin.isTTY && process.stdin.isRaw)
  if (process.stdin.isTTY && wasRaw) {
    process.stdin.setRawMode(false)
  }
  process.stdin.resume()

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: Boolean(process.stdin.isTTY)
  })

  let lastDraftContent = ''
  let lastJobId = ''
  let userConfirmed = false
  const activeMessages: BaseMessage[] = [...baseMessages]
  const currentPrompt = initialPrompt.trim()

  const askUser = (promptText: string): Promise<string | null> => {
    return new Promise((resolve) => {
      rl.question(promptText, (answer) => {
        resolve(answer)
      })
      rl.once('close', () => {
        resolve(null)
      })
    })
  }

  console.log(chalk.bold.cyan('\n🤖 Hal Task & Job Creator'))
  console.log(chalk.gray('Interactive discussion mode. Type "exit" or "cancel" anytime to abort.\n'))

  await llm.preload()

  if (currentPrompt) {
    activeMessages.push(new HumanMessage(currentPrompt))
  } else {
    activeMessages.push(new HumanMessage('I want to create a new scheduled task.'))
  }

  try {
    while (true) {
      const modelWithTools = llm.getDelegate().bindTools(tools)
      const response = await modelWithTools.invoke(activeMessages)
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
          if (tc.name === 'save_job' && tc.args) {
            const jobId = String(tc.args.id)
            const jobContent = String(tc.args.content)
            const savedPath = saveJob(jobId, jobContent, options.baseDir)
            console.log(chalk.bold.green(`\n✓ Job saved to ${savedPath}\n`))
            rl.close()
            return true
          }
        }
      }

      // Check for <<<SAVE_JOB>>> tag
      const saveTag = extractSaveTag(responseText)
      if (saveTag) {
        const savedPath = saveJob(saveTag.id, saveTag.content, options.baseDir)
        console.log(chalk.bold.green(`\n✓ Job saved to ${savedPath}\n`))
        rl.close()
        return true
      }

      // Check for drafted JOB.md in response
      const drafted = extractJobDefinition(responseText)
      if (drafted) {
        lastDraftContent = drafted.content
        lastJobId = drafted.id
      }

      // If user had already confirmed in a previous turn and we now have a draft: save!
      if (userConfirmed && lastDraftContent && lastJobId) {
        const savedPath = saveJob(lastJobId, lastDraftContent, options.baseDir)
        console.log(chalk.bold.green(`\n✓ Job saved to ${savedPath}\n`))
        rl.close()
        return true
      }

      // Clean display of response text
      const cleanedText = responseText
        .replace(/<<<SAVE_JOB>>>[\s\S]*?<<<END_SAVE_JOB>>>/g, '')
        .trim()

      if (cleanedText) {
        console.log(chalk.cyan('Hal:') + ' ' + cleanedText + '\n')
      }

      activeMessages.push(new AIMessage(responseText))

      // Prompt user for input
      const userInput = await askUser(chalk.bold.yellow('> '))

      if (userInput === null) {
        console.log(chalk.gray('\nSession closed.'))
        rl.close()
        return false
      }

      const trimmedInput = userInput.trim()

      if (/^(exit|quit|cancel|q)$/i.test(trimmedInput)) {
        console.log(chalk.gray('Task creation cancelled.'))
        rl.close()
        return false
      }

      const normalizedInput = trimmedInput.replace(/[^a-zA-Z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()
      const isConfirmation =
        /^(y|yes|save|save\s+it|looks\s+good|confirm|ok|proceed)\b/i.test(normalizedInput) ||
        /\b(save\s+it|save\s+this|looks\s+good|please\s+save)\b/i.test(normalizedInput)

      if (isConfirmation) {
        userConfirmed = true
        if (lastDraftContent && lastJobId) {
          const savedPath = saveJob(lastJobId, lastDraftContent, options.baseDir)
          console.log(chalk.bold.green(`\n✓ Job saved to ${savedPath}\n`))
          rl.close()
          return true
        }
      }

      // Add user input to conversation and continue discussion
      activeMessages.push(new HumanMessage(trimmedInput))
    }
  } finally {
    rl.close()
    if (process.stdin.isTTY && wasRaw) {
      process.stdin.setRawMode(true)
    }
  }
}
