import { MemoryManager } from './memory'
import { SkillManager } from '../skills'
import {
  RecipeManager,
  RecipeRunResult,
  matchRecipeForRunIntent
} from '../recipes'
import { LLM } from '../llm'
import chalk from 'chalk'
import {
  Measure,
  logPerf
} from '../perf'
import {
  getTools,
  selectToolsForInput,
  isRecipeTeachingIntent,
  executeDirectTabIntent,
  ScreenReader,
  TabController
} from '../tools/index'
import { formatToolResultForConsole } from '../tools/formatters'
import { listActiveSessions } from '../mcp/registry'
import { ShellHistory } from '../shell/history'
import { isRoutineCreationIntent } from '../routines/prompts'
import {
  AIMessage,
  HumanMessage,
  ToolMessage,
  SystemMessage,
  BaseMessage,
  BaseMessageChunk
} from '@langchain/core/messages'
import { v4 as uuidv4 } from 'uuid'
import { exec } from 'child_process'

import {
  InteractionHandler,
  ConsoleInteractionHandler,
  NoopInteractionHandler
} from '../interaction'
import {
  analyzeCommandFailure,
  FailureAnalysis
} from '../diagnostics'
import { checkCommandSecurity } from '../security'
import {
  getOllamaHost,
  getPersonalityConfig,
  isCommandAllowed,
  loadConfig
} from '../config'
import { buildPersonalityPrompt } from './personality'

export interface BrainOptions {
  showThinking?: boolean
  interaction?: InteractionHandler
  autonomous?: boolean
  sessionId?: string
  getScreenText?: ScreenReader
  configPath?: string
  recipeManager?: RecipeManager
  getCwd?: () => string
  onRecipeComplete?: (result: RecipeRunResult) => void
  tabController?: TabController
}

export type BrainResponse =
  | { type: 'content', value: string }
  | { type: 'command', value: string }
  | { type: 'output', value: string }
  | { type: 'error', value: string }
  | { type: 'stats', tokensIn: number, tokensOut: number, timeMs: number, ttftMs?: number, evalDurationMs?: number }

export interface ParseOptions {
  showThinking: boolean
}

export type ToolCall = { type: 'tool_call', name: string, args: string, id?: string }
export type ParsedResponse = BrainResponse | ToolCall

export function mentionsScreen(input: string): boolean {
  return /\b(screen|console|terminal\s+(?:output|display|buffer)|what(?:'s|s|\s+is)\s+(?:showing|displayed)|what\s+am\s+i\s+looking\s+at)\b/i.test(input)
}

export function formatToolOutputForLLM(
  text: string,
  maxChars = 3000,
  maxLines = 60
): string {
  if (!text) return ''

  const normalized = text
    .split(/\r?\n/)
    .map((line) => {
      if (line.includes('\r')) {
        const parts = line.split('\r').filter(Boolean)
        return parts.length > 0 ? parts[parts.length - 1] : ''
      }
      return line
    })
    .join('\n')

  const lines = normalized.split('\n')
  if (normalized.length <= maxChars && lines.length <= maxLines) {
    return normalized
  }

  const headLinesCount = Math.floor(maxLines / 3)
  const tailLinesCount = maxLines - headLinesCount

  const headLines = lines.slice(0, headLinesCount)
  const tailLines = lines.slice(-tailLinesCount)
  const omittedLines = lines.length - headLinesCount - tailLinesCount

  const headLimit = Math.floor(maxChars * 0.4)
  const tailLimit = Math.floor(maxChars * 0.6)

  let headText = headLines.join('\n')
  let tailText = tailLines.join('\n')

  if (headText.length > headLimit) {
    headText = headText.slice(0, headLimit)
  }
  if (tailText.length > tailLimit) {
    tailText = tailText.slice(-tailLimit)
  }

  const omittedChars = normalized.length - headText.length - tailText.length

  return `${headText}\n\n[... Output truncated: ${omittedLines > 0 ? `${omittedLines} lines and ` : ''}${omittedChars} characters omitted to preserve LLM context ...]\n\n${tailText}`
}

export function extractMarkdownCommand(content: string): ToolCall | null {
  const markdownMatch = content.match(/```(?:bash|sh|shell)\s*\n([\s\S]*?)\n```/)
  if (!markdownMatch) return null

  const command = markdownMatch[1].trim().replace(/^\$\s+/gm, '')
  return {
    type: 'tool_call',
    name: 'execute_command',
    args: JSON.stringify({ command })
  }
}

export function extractJsonToolCall(content: string): ToolCall | null {
  const jsonMatch = content.match(/\{[\s\S]*\}/)
  if (!jsonMatch) return null

  try {
    const contentCandidate = jsonMatch[0]
    const parsed = JSON.parse(contentCandidate)

    if (parsed.name) {
      return {
        type: 'tool_call',
        name: parsed.name,
        args: JSON.stringify(parsed.args || parsed.arguments || {})
      }
    }

    const textBeforeJson = content.substring(0, jsonMatch.index).trim()
    if (textBeforeJson) {
      const possibleToolNameMatch = textBeforeJson.match(/([a-zA-Z0-9_-]+)[^a-zA-Z0-9_-]*$/)
      const possibleToolName = possibleToolNameMatch ? possibleToolNameMatch[1] : null
      if (possibleToolName) {
        return {
          type: 'tool_call',
          name: possibleToolName,
          args: JSON.stringify(parsed)
        }
      }
    }
  } catch {
    // Not valid JSON or doesn't match tool call schema
  }
  return null
}

export function extractRegexToolCall(content: string, autonomous = false): ToolCall | null {
  const toolArgKeys: Record<string, string | null> = {
    search_skills: 'query',
    install_skill: 'skill',
    list_skills: 'query',
    update_skills: 'skill',
    execute_command: 'command',
    search_memory: 'query',
    store_memory: 'fact',
    search_command_history: 'query',
    clear_command_history: 'olderThanDays',
    create_routine: 'prompt',
    save_routine: 'content',
    list_routines: null,
    get_routine: 'id',
    list_peer_sessions: null,
    inspect_peer_session: 'sessionId',
    get_peer_directory: 'sessionId',
    get_peer_active_command: 'sessionId',
    get_peer_history: 'sessionId',
    get_peer_info: 'sessionId',
    execute_peer_command: 'command',
    check_command_security: 'command',
    read_console_screen: null,
    save_recipe: 'name',
    list_recipes: null,
    delete_recipe: 'name',
    run_recipe: 'name'
  }
  let matchedToolName = ''
  let matchedArgs = ''

  if (autonomous) {
    delete toolArgKeys['create_routine']
    delete toolArgKeys['save_routine']
  }

  for (const toolName of Object.keys(toolArgKeys)) {
    // 1. Matches: toolName("arg") or toolName(arg) or toolName()
    const parenRegex = new RegExp(`(?:\\*\\*|\`|)?${toolName}(?:\\*\\*|\`|)?\\s*\\((.*?)\\)`)
    const parenMatch = content.match(parenRegex)
    if (parenMatch) {
      matchedToolName = toolName
      matchedArgs = parenMatch[1].trim().replace(/^["']|["']$/g, '')
      break
    }

    // 2. Matches: toolName "arg" or toolName 'arg'
    const quoteRegex = new RegExp(`(?:\\*\\*|\`|)?${toolName}(?:\\*\\*|\`|)?\\s+(["'])(.*?)\\1`)
    const quoteMatch = content.match(quoteRegex)
    if (quoteMatch) {
      matchedToolName = toolName
      matchedArgs = quoteMatch[2].trim()
      break
    }

    // 3. Matches: toolName (if it is by itself on a line)
    const bareRegex = new RegExp(`^\\s*(?:\\*\\*|\`|)?${toolName}(?:\\*\\*|\`|)?\\s*$`, 'm')
    const bareMatch = content.match(bareRegex)
    if (bareMatch) {
      matchedToolName = toolName
      matchedArgs = ''
      break
    }
  }

  if (matchedToolName) {
    const argsObj: Record<string, unknown> = {}
    const key = toolArgKeys[matchedToolName]
    if (key && matchedArgs) {
      argsObj[key] = matchedArgs
    }
    return {
      type: 'tool_call',
      name: matchedToolName,
      args: JSON.stringify(argsObj)
    }
  }

  return null
}

export function extractFallbackToolCall(content: string, autonomous = false): ToolCall | null {
  return extractMarkdownCommand(content) || extractJsonToolCall(content) || extractRegexToolCall(content, autonomous)
}

export class Brain {
  private memoryManager: MemoryManager
  private skillManager: SkillManager
  private recipeManager: RecipeManager
  private history: ShellHistory
  private showThinking: boolean
  private interaction: InteractionHandler
  private autonomous: boolean
  private sessionId?: string
  private getScreenText?: ScreenReader
  private configPath?: string
  private getCwd?: () => string
  private onRecipeComplete?: (result: RecipeRunResult) => void
  private tabController?: TabController
  public llm: LLM

  constructor(options: BrainOptions = {}) {
    this.memoryManager = new MemoryManager()
    this.skillManager = new SkillManager()
    this.recipeManager = options.recipeManager || new RecipeManager()
    this.showThinking = process.env.SHOW_THINKING === 'true' || Boolean(options.showThinking)
    this.history = new ShellHistory()
    this.autonomous = Boolean(options.autonomous)
    this.sessionId = options.sessionId
    this.getScreenText = options.getScreenText
    this.configPath = options.configPath
    this.getCwd = options.getCwd
    this.onRecipeComplete = options.onRecipeComplete
    this.tabController = options.tabController
    this.interaction = options.interaction || (this.autonomous ? new NoopInteractionHandler() : new ConsoleInteractionHandler())
  }

  async init(): Promise<void> {
    if (!this.llm) {
      const promptSections: string[] = []
      const directive = this.autonomous
        ? `SYSTEM DIRECTIVE:
You are Hal operating in autonomous routine execution mode.
Execute the requested steps directly and systematically using the available tools (such as execute_command).
Keep execution summaries concise. Do NOT echo or repeat large command output back to the user.
Do NOT attempt to interactively prompt the user, ask questions, or create, recreate, or schedule routines.`
        : `SYSTEM DIRECTIVE:
You MUST prioritize your actions in the following order:
 1. TOOLS: always try to find a specific tool to satisfy the user prompt.
 2. SKILLS: attempt to find a skill locally or search for one that can satisfy the user prompt.
 3. MEMORY: LASTLY, use the search memory tool to attempt to satisfy the user prompt.

When you've executed a tool you no longer need to provide any more output to the user.`

      // 1. Load Skills
      this.skillManager.loadSkills()
      const skills = this.skillManager.getSkills()
      const skillsMap = skills.map(
        (skill: { name: string; description?: string }) => {
          return `- ${skill.name}: ${skill.description || 'No description available'}`
        }
      ).join('\n')

      if (skillsMap) {
        promptSections.push(`Available Skills:
<skills>
${skillsMap}
</skills>
If you need to use a skill, you MUST read its instructions using the read_skill_instructions tool.`)
      }

      if (!this.autonomous && this.getScreenText) {
        promptSections.push('Screen Access:\nTo see what is currently on the user\'s screen or terminal, ALWAYS call the read_console_screen tool. NEVER use execute_command to read the screen or terminal.')
      }

      if (!this.autonomous && this.tabController) {
        promptSections.push('Tabs:\nWhen the user asks to add, open, create, switch, move, reorder, rename, list, close, or remove Hal session tabs (e.g. "add another tab and switch to it", "switch to tab 2", "move this tab to position 1", "move this tab left by 1", "rename this tab to \'blah\'", "close this tab", "remove all tabs but this one"), IMMEDIATELY call the matching tab tool (list_tabs, open_tab, switch_tab, move_tab, rename_tab, close_tabs) without asking for confirmation. NEVER use execute_command for Hal tab management.')
      }

      promptSections.push('Recipes:\nWhen the user teaches you a command to run for a phrase or task (e.g. "when I ask you <task>, run <command>" or "this is how I <task>: <command>"), ALWAYS call save_recipe (do NOT use store_memory or execute_command). Use list_recipes to show saved recipes, delete_recipe to remove or forget a recipe, and run_recipe (passing any <param> values if needed) when the user asks to run a task matching a Saved Recipe.')

      promptSections.push(directive)

      this.llm = new LLM({
        agentName: 'core',
        systemPromptSuffix: promptSections.join('\n\n'),
        ollamaHost: getOllamaHost(loadConfig(this.configPath))
      })
    }
    await this.llm.preload()
    if (this.memoryManager.getAll().length > 1) {
      this.memoryManager.consolidateInBackground(this.llm)
    }
  }

  @Measure()
  async *diagnose(
    failure: { command: string, output: string, exitCode?: number, cwd?: string },
    analysis?: FailureAnalysis
  ): AsyncGenerator<BrainResponse> {
    const failureAnalysis = analysis || analyzeCommandFailure(failure.command, failure.output, failure.exitCode)
    const promptParts = [
      `A shell command failed with exit code ${failure.exitCode ?? 'unknown'}. Propose a concise fix for the status bar.`,
      `Command: ${failure.command}`,
      failure.cwd ? `Working Directory: ${failure.cwd}` : '',
      failure.output ? `Output:\n${failure.output.slice(-1000)}` : 'Output:\n(no output produced)',
      `Classification: ${failureAnalysis.category === 'bad_execution' ? 'Bad Execution (Runtime / Environmental Failure)' : (failureAnalysis.category === 'bad_command' ? 'Bad Command (Syntax / Option / Typo Error)' : 'Unknown Failure')}`,
      `Detected Issue: ${failureAnalysis.description} (${failureAnalysis.reason})`
    ].filter(Boolean)

    let guidance = ''
    if (failureAnalysis.category === 'bad_execution') {
      guidance = `The command syntax itself is valid, but its execution failed at runtime (${failureAnalysis.description}). Do NOT treat this as a misspelled command or syntax error. Propose an operational or runtime fix (for example, elevating permissions, fixing file paths, installing dependencies, or freeing resources).`
    } else if (failureAnalysis.category === 'bad_command') {
      guidance = `The command failed because a command name, subcommand, or option was misspelled or invalid (${failureAnalysis.description}). Propose the corrected command syntax.`
    } else {
      guidance = 'Analyze the failure and determine whether it failed due to bad command syntax or runtime execution.'
    }

    const query = `${promptParts.join('\n')}\n\n${guidance}\nProvide a very short solution (under 8 words) followed by the exact shell command in a \`\`\`bash ... \`\`\` block to fix it.`
    yield* this.think(query)
  }

  @Measure()
  async *think(input: string): AsyncGenerator<BrainResponse> {
    try {
      if (!this.autonomous && this.tabController && !isRecipeTeachingIntent(input)) {
        const directTabResult = await executeDirectTabIntent(input, this.tabController)
        if (directTabResult !== null) {
          yield { type: 'content', value: directTabResult }
          return
        }
      }

      await this.init()

      // 3. Construct Context
      const inputSections: string[] = []
      const personality = getPersonalityConfig(loadConfig(this.configPath))
      inputSections.push(buildPersonalityPrompt(personality))

      const relevantMemories = this.memoryManager.search(input)
      if (relevantMemories.length > 0) {
        // deduplicate and filter
        const uniqueFacts = Array.from(new Set(relevantMemories.map(m => m.fact)))
        inputSections.push(`Relevant Context from Memory:\n${uniqueFacts.map(fact => `- ${fact}`).join('\n')}`)
      }

      const savedRecipes = this.recipeManager.getAll()
      if (savedRecipes.length > 0) {
        const recipesSummary = savedRecipes.map(r => {
          const paramsPart = r.params && r.params.length > 0 ? ` (params: ${r.params.map(p => `<${p}>`).join(', ')})` : ''
          return `- ${r.name}: ${r.description} -> ${r.command}${paramsPart}`
        }).join('\n')
        inputSections.push(`Saved Recipes (ALWAYS call run_recipe with the matching recipe name when the user asks to perform one of these tasks — do NOT just reply in text):\n${recipesSummary}`)
      }

      const teachingRecipe = !this.autonomous && isRecipeTeachingIntent(input)
      if (teachingRecipe) {
        inputSections.push('Instruction: The user is teaching you a recipe to save for future use, NOT asking you to run the command right now. Call save_recipe with a short kebab-case name, a concise description, and the exact command.')
      }

      if (!this.autonomous && this.getScreenText && mentionsScreen(input)) {
        const snapshot = await this.getScreenText()
        const screenContent = snapshot.content.trim()
        const formattedScreen = screenContent
          ? formatToolOutputForLLM(screenContent, 4000, 80)
          : '(screen is currently empty)'
        inputSections.push(
          `Current Terminal Screen (${snapshot.cols}x${snapshot.rows}, buffer: ${snapshot.bufferType}):\n<screen>\n${formattedScreen}\n</screen>`
        )
      }

      inputSections.push(`User Input: ${input}`)
      const finalInput = inputSections.join('\n\n')

      const tools = getTools({
        memoryManager: this.memoryManager,
        shellHistory: this.history,
        skillManager: this.skillManager,
        recipeManager: this.recipeManager,
        interaction: this.interaction,
        autonomous: this.autonomous,
        sessionId: this.sessionId,
        getScreenText: this.getScreenText,
        configPath: this.configPath,
        getCwd: this.getCwd,
        onRecipeComplete: this.onRecipeComplete,
        tabController: this.tabController
      })
      const boundTools = selectToolsForInput(tools, {
        input,
        hasInstalledSkills: this.skillManager.getSkills().length > 0,
        hasActivePeers: listActiveSessions(this.sessionId).length > 0,
        hasRecipes: savedRecipes.length > 0
      })

      const baseMessages: BaseMessage[] = []
      // The system prompt is now entirely handled by Ollama Modelfile (including skills and directives); tools are bound natively via bindTools
      // We still append it here if the provider is gemini or it's an override, which LLM class handles.
      const systemPrompt = this.llm.getSystemPrompt()
      const provider = (this.llm as { provider?: string }).provider
      const isOverride = (this.llm as { isOverride?: boolean }).isOverride
      if (systemPrompt && (provider === 'gemini' || isOverride)) {
        baseMessages.push(new SystemMessage(systemPrompt))
      }
      baseMessages.push(new HumanMessage(finalInput))
      let messages = [...baseMessages]

      const toolsByName = Object.fromEntries(boundTools.map((t) => [t.name, t]))
      if (process.env.DEBUG) {
        console.log(chalk.green(`--- DEBUG: bind tools to LLM (${boundTools.length}/${tools.length}: ${boundTools.map((t) => t.name).join(', ')}) ---`))
      }
      const bindToolStart = Date.now()
      const modelWithTools = this.llm.getDelegate().bindTools(boundTools)
      logPerf('--- PERF: [LLM.getDelegate().bindTools]', Date.now() - bindToolStart)

      let totalTokensIn = 0
      let totalTokensOut = 0
      let totalEvalDurationMs = 0
      const startTime = Date.now()
      let ttftMs: number | undefined

      let turns = 0
      const maxTurns = 25

      // Loop to allow model to call tools, receive output, and continue
      for (; ;) {
        turns++
        if (turns > maxTurns) {
          yield { type: 'error', value: 'Maximum tool execution turns exceeded.' }
          break
        }
        if (process.env.DEBUG) {
          console.log(chalk.green('--- DEBUG: Sending Messages to LLM ---'))
          const hasSystemMessage = messages.some((m) => m instanceof SystemMessage)
          if (!hasSystemMessage && systemPrompt) {
            console.log(chalk.green('[Message (System / Modelfile) - SystemMessage]:'))
            console.log(chalk.gray(systemPrompt))
          }
          messages.forEach((m, i) => {
            console.log(chalk.green(`[Message ${i} - ${m.constructor.name}]:`))
            console.log(chalk.gray(typeof m.content === 'string' ? m.content : JSON.stringify(m.content, null, 2)))
            if (m.name) console.log(chalk.blue(`Name: ${m.name}`))
            /* eslint-disable @typescript-eslint/no-explicit-any */
            if ((m as any).tool_calls) console.log(chalk.gray(`Tool Calls: ${JSON.stringify((m as any).tool_calls)}`))
            /* eslint-enable @typescript-eslint/no-explicit-any */
          })
          console.log(chalk.green('--------------------------------------'))
        }
        let streamChunkResponse = ''
        const streamSetupStart = Date.now()
        const stream = await modelWithTools.stream(messages)
        if (process.env.DEBUG) {
          logPerf('--- PERF: [LLM.stream]', Date.now() - streamSetupStart)
        }

        // We need to parse the stream while yielding content and handling tool calls
        const parsedStream = this.parseLLMStream(stream, { showThinking: this.showThinking })
        const toolCallsToExecute: ParsedResponse[] = []

        for await (const response of parsedStream) {
          if (ttftMs === undefined && (response.type === 'content' || response.type === 'tool_call')) {
            ttftMs = Date.now() - startTime
          }
          if (response.type === 'tool_call') {
            if (teachingRecipe && response.name === 'execute_command') {
              continue
            }
            toolCallsToExecute.push({ ...response, id: response.id || uuidv4() })
          } else if (response.type === 'stats') {
            totalTokensIn += response.tokensIn
            totalTokensOut += response.tokensOut
            if (response.evalDurationMs) {
              totalEvalDurationMs += response.evalDurationMs
            }
          } else if (response.type === 'content') {
            streamChunkResponse += response.value
            yield response
          } else {
            yield response
          }
        }

        if (toolCallsToExecute.length > 0) {
          // Model made tool calls
          const formattedCallIds = new Set<string>()
          const latestTurnMessages: BaseMessage[] = []
          /* eslint-disable @typescript-eslint/no-explicit-any */
          const assistantMessage = new AIMessage({
            content: streamChunkResponse,
            tool_calls: toolCallsToExecute.map(tc => {
              if (tc.type !== 'tool_call') return null
              let args = tc.args
              if (typeof args === 'string') {
                args = JSON.parse(args)
              }
              return { name: tc.name, args, id: tc.id! }
            }).filter(Boolean) as any
          })

          latestTurnMessages.push(assistantMessage)
          /* eslint-enable @typescript-eslint/no-explicit-any */

          const terminalCommandsToYield = []
          for (const toolCall of toolCallsToExecute) {
            if (toolCall.type !== 'tool_call') continue

            let parsedArgs: Record<string, unknown> = {}
            if (typeof toolCall.args === 'string') {
              parsedArgs = JSON.parse(toolCall.args)
            } else {
              parsedArgs = toolCall.args as unknown as Record<string, unknown>
            }

            const selectedTool = toolsByName[toolCall.name]
            const callId = toolCall.id!

            if (selectedTool) {
              if (process.env.DEBUG) {
                console.log(chalk.gray(`[DEBUG] Executing tool: ${toolCall.name} with args: ${JSON.stringify(parsedArgs)}`))
              }
              const toolStartTime = Date.now()

              // Special case: if it's execute_command and not autonomous, we yield it back to the shell and don't continue the LLM loop
              if (toolCall.name === 'execute_command') {
                let cmd = typeof parsedArgs.command === 'string' ? parsedArgs.command : JSON.stringify(parsedArgs)
                if (!cmd && typeof parsedArgs === 'string') cmd = parsedArgs

                if (this.autonomous) {
                  const cfg = loadConfig(this.configPath)
                  const securityReport = checkCommandSecurity(cmd, cfg)
                  if (!securityReport.isSafe) {
                    const reason = securityReport.warningSummary || 'Security check failed'
                    const blockedMsg = `Refused autonomous command "${cmd}": ${reason}`
                    yield { type: 'error', value: blockedMsg }
                    latestTurnMessages.push(new ToolMessage({
                      content: formatToolOutputForLLM(blockedMsg),
                      tool_call_id: callId
                    }))
                    continue
                  }
                  if (!isCommandAllowed(cmd, cfg.permissions)) {
                    const deniedMsg = `Refused autonomous command "${cmd}": command is not in allowed auto-run commands.`
                    yield { type: 'error', value: deniedMsg }
                    latestTurnMessages.push(new ToolMessage({
                      content: formatToolOutputForLLM(deniedMsg),
                      tool_call_id: callId
                    }))
                    continue
                  }
                  yield { type: 'command', value: cmd }
                  try {
                    const execResult = await new Promise<{ stdout: string; stderr: string; status: number }>((resolve) => {
                      exec(cmd, { encoding: 'utf8', maxBuffer: 15 * 1024 * 1024 }, (error, stdout, stderr) => {
                        resolve({
                          stdout: stdout || '',
                          stderr: stderr || '',
                          status: error ? (typeof error.code === 'number' ? error.code : 1) : 0
                        })
                      })
                    })
                    const output = (execResult.stdout || '') + (execResult.stderr || '')
                    const statusText = execResult.status === 0 ? 'Command completed' : `Command exited with code ${execResult.status}`
                    const resultText = output.trim() ? output : statusText
                    yield { type: 'output', value: resultText }
                    const tm = new ToolMessage({
                      content: formatToolOutputForLLM(resultText),
                      tool_call_id: callId
                    })
                    latestTurnMessages.push(tm)
                  } catch (err: unknown) {
                    const errMsg = err instanceof Error ? err.message : String(err)
                    yield { type: 'error', value: `Execution error: ${errMsg}` }
                    const tm = new ToolMessage({
                      content: formatToolOutputForLLM(`Execution error: ${errMsg}`),
                      tool_call_id: callId
                    })
                    latestTurnMessages.push(tm)
                  }
                } else {
                  terminalCommandsToYield.push(cmd)
                  const tm = new ToolMessage({ content: `Command yielded to user shell: ${cmd}`, tool_call_id: callId })
                  latestTurnMessages.push(tm)
                }

                if (process.env.DEBUG) {
                  const duration = Date.now() - toolStartTime
                  console.log(chalk.gray(`[DEBUG] Tool ${toolCall.name} execution time: ${duration}ms`))
                }
              } else {
                // Execute other memory tools without blocking
                if (this.autonomous) {
                  yield { type: 'command', value: `Tool ${toolCall.name}: ${JSON.stringify(parsedArgs)}` }
                }
                try {
                  const result = await selectedTool.invoke(parsedArgs)
                  if (process.env.DEBUG) {
                    const duration = Date.now() - toolStartTime
                    console.log(chalk.gray(`[DEBUG] Tool ${toolCall.name} execution time: ${duration}ms`))
                  }
                  const resultStr = typeof result === 'string' ? result : JSON.stringify(result)
                  if (this.autonomous) {
                    yield { type: 'output', value: resultStr }
                  }

                  const tm = new ToolMessage({
                    content: formatToolOutputForLLM(resultStr),
                    tool_call_id: callId
                  })
                  latestTurnMessages.push(tm)
                  if (toolCall.name === 'store_memory') {
                    this.memoryManager.consolidateInBackground(this.llm)
                  }
                  const formattedConsoleOutput = !this.autonomous && !selectedTool?.metadata?.directUIOutput
                    ? formatToolResultForConsole(toolCall.name, resultStr)
                    : null
                  // If the tool produces content for the UI directly (like list_background_tasks):
                  if (selectedTool?.metadata?.directUIOutput) {
                    yield { type: 'content', value: `\n> ${result}\n` }
                  } else if (formattedConsoleOutput) {
                    formattedCallIds.add(callId)
                    yield { type: 'content', value: `\n> ${formattedConsoleOutput}\n` }
                  }
                } catch (e: unknown) {
                  if (process.env.DEBUG) {
                    const duration = Date.now() - toolStartTime
                    console.log(chalk.red(`[DEBUG] Tool ${toolCall.name} failed after ${duration}ms`))
                    if (e instanceof Error && e.stack) {
                      console.log(chalk.red(e.stack))
                    } else {
                      console.log(chalk.red(String(e)))
                    }
                  }
                  const errorMessage = e instanceof Error ? e.message : String(e)
                  if (this.autonomous) {
                    yield { type: 'error', value: `Tool ${toolCall.name} error: ${errorMessage}` }
                  }
                  const tm = new ToolMessage({ content: `Error: ${errorMessage}`, tool_call_id: callId })
                  latestTurnMessages.push(tm)
                }
              }
            } else {
              const tm = new ToolMessage({
                content: `Tool ${toolCall.name} not found`,
                tool_call_id: callId
              })
              latestTurnMessages.push(tm)
            }
          }

          // Yield the terminal commands separately
          for (const cmd of terminalCommandsToYield) {
            yield { type: 'command', value: cmd }
          }

          // If the only tools called were execute_command or tools that break, we can break as the
          // shell will evaluate and run it, or the UI has already printed the exact output.
          if (toolCallsToExecute.every(tc => {
            if (tc.type !== 'tool_call') return false
            if (tc.name === 'execute_command') return !this.autonomous
            const tool = toolsByName[tc.name]
            return Boolean(tool?.metadata?.breaksLoop) || (tc.id ? formattedCallIds.has(tc.id) : false)
          })) {
            break
          }

          // Reset messages to keep base messages and the latest turn's messages
          messages = [...baseMessages, ...latestTurnMessages]

        } else {
          // No tool calls made by LLM: check fallback intents (routine creation, recipes)
          if (!this.autonomous && isRoutineCreationIntent(input) && toolsByName['create_routine']) {
            const createTool = toolsByName['create_routine']
            try {
              const result = await createTool.invoke({ prompt: input })
              if (createTool?.metadata?.directUIOutput) {
                yield { type: 'content', value: `\n> ${result}\n` }
              }
            } catch (e: unknown) {
              const errorMessage = e instanceof Error ? e.message : String(e)
              yield { type: 'error', value: errorMessage }
            }
          } else if (!this.autonomous && !teachingRecipe && savedRecipes.length > 0 && toolsByName['run_recipe']) {
            const matchedRecipe = matchRecipeForRunIntent(input, savedRecipes)
            if (matchedRecipe) {
              const runRecipeTool = toolsByName['run_recipe']
              try {
                const result = await runRecipeTool.invoke({ name: matchedRecipe.name })
                if (runRecipeTool?.metadata?.directUIOutput) {
                  yield { type: 'content', value: `\n> ${result}\n` }
                }
              } catch (e: unknown) {
                const errorMessage = e instanceof Error ? e.message : String(e)
                yield { type: 'error', value: errorMessage }
              }
            }
          }
          break
        }
      }

      if (totalTokensIn > 0 || totalTokensOut > 0) {
        yield {
          type: 'stats',
          tokensIn: totalTokensIn,
          tokensOut: totalTokensOut,
          timeMs: Date.now() - startTime,
          ...(ttftMs !== undefined ? { ttftMs } : {}),
          ...(totalEvalDurationMs > 0 ? { evalDurationMs: totalEvalDurationMs } : {})
        }
      }

    } catch (error) {
      const err = error as Error
      const value = process.env.DEBUG && err.stack ? err.stack : err.message
      yield { type: 'error', value }
    } finally {
      this.close()
    }
  }

  close(): void {
    this.interaction.close?.()
  }

  @Measure()
  private async *parseLLMStream(
    stream: AsyncIterableIterator<BaseMessageChunk>,
    options: ParseOptions
  ): AsyncGenerator<ParsedResponse> {
    let buffer = ''
    let isExecution = false
    let isStreaming = false
    const toolCalls: Record<number, { name: string; args: string }> = {}

    let isThinking = false
    let streamBuffer = ''
    let tokensIn = 0
    let tokensOut = 0
    let evalDurationMs = 0

    for await (const chunk of stream) {
      if (chunk.usage_metadata) {
        tokensIn += chunk.usage_metadata.input_tokens || 0
        tokensOut += chunk.usage_metadata.output_tokens || 0
      }
      const meta = (chunk as { response_metadata?: Record<string, unknown> }).response_metadata
      if (meta && typeof meta.eval_duration === 'number' && meta.eval_duration > 0) {
        evalDurationMs += meta.eval_duration / 1e6
      }

      if (chunk.tool_call_chunks && chunk.tool_call_chunks.length > 0) {
        isExecution = true
        isStreaming = false
        for (const tc of chunk.tool_call_chunks) {
          const index = tc.index || 0
          if (!toolCalls[index]) {
            toolCalls[index] = { name: '', args: '' }
          }
          if (tc.name) toolCalls[index].name += tc.name
          if (tc.args) toolCalls[index].args += tc.args
        }
        continue
      }

      const content = typeof chunk.content === 'string' ? chunk.content : (chunk.text || '')

      if (isStreaming) {
        if (!content) continue

        const text = content as string
        streamBuffer += text

        if (options.showThinking) {
          yield { type: 'content', value: text }
          continue
        }

        while (streamBuffer.length > 0) {
          if (isThinking) {
            const endIdx = streamBuffer.indexOf('</think>')
            if (endIdx !== -1) {
              isThinking = false
              streamBuffer = streamBuffer.substring(endIdx + '</think>'.length)
            } else {
              const possibleMatch = streamBuffer.lastIndexOf('<')
              if (possibleMatch !== -1 && '</think>'.startsWith(streamBuffer.substring(possibleMatch))) {
                break
              }
              if (possibleMatch !== -1) {
                streamBuffer = streamBuffer.substring(possibleMatch)
              } else {
                streamBuffer = ''
              }
              break
            }
          } else {
            const startIdx = streamBuffer.indexOf('<think>')
            if (startIdx !== -1) {
              // const yieldText = streamBuffer.substring(0, startIdx)
              // Still yield conversational text before a think block if we aren't showing thinking?
              isThinking = true
              streamBuffer = streamBuffer.substring(startIdx + '<think>'.length)
            } else {
              // Check for potential start of think block
              const possibleMatch = streamBuffer.lastIndexOf('<')
              if (possibleMatch !== -1 && '<think>'.startsWith(streamBuffer.substring(possibleMatch))) {
                break
              }
              // We are NOT showing thinking, so we buffer the text to check for tool calls at the end.
              // If we want to support streaming conversational text, we'd need to be more complex.
              // For now, let's buffer the whole thing to make the fallback reliable.
              break
            }
          }
        }
        continue
      }

      buffer += content as string
      if (buffer) {
        if (options.showThinking) {
          yield { type: 'content', value: buffer }
        } else {
          streamBuffer += buffer
        }
        buffer = ''
      }
      isStreaming = true
    }

    if (isExecution) {
      if (!isStreaming && buffer.length > 0) {
        yield { type: 'content', value: buffer }
      } else if (streamBuffer.length > 0) {
        yield { type: 'content', value: streamBuffer }
      }
      for (const idx of Object.keys(toolCalls)) {
        const tc = toolCalls[parseInt(idx, 10)]
        yield { type: 'tool_call', name: tc.name, args: tc.args }
      }
    } else {
      if (!isStreaming && buffer.length > 0) {
        yield { type: 'content', value: buffer }
      }

      const finalContent = streamBuffer
      if (!options.showThinking && finalContent.length > 0 && !isThinking) {
        const fallbackToolCall = extractFallbackToolCall(finalContent, this.autonomous)
        if (fallbackToolCall) {
          yield fallbackToolCall
          return
        }

        yield { type: 'content', value: finalContent }
      }
    }

    if (tokensIn > 0 || tokensOut > 0) {
      yield {
        type: 'stats',
        tokensIn,
        tokensOut,
        timeMs: 0,
        ...(evalDurationMs > 0 ? { evalDurationMs } : {})
      }
    }
  }
}
