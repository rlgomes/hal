import { Agent, type IterableAIStream } from '../base'
import { LLM, type ChatContext } from '../../llm'
import { spawn } from 'child_process'
import * as fs from 'fs'
import chalk from 'chalk'
import * as crypto from 'crypto'
import prettyMilliseconds from 'pretty-ms'
import { tool } from '@langchain/core/tools'
import { z } from 'zod'

const executeBackgroundCommandTool = tool(
  async ({ command }) => {
    return command
  },
  {
    name: "execute_background_command",
    description: "Executes a command line in the background based on the user request. Best for long-running tasks.",
    schema: z.object({
      command: z.string().describe("The exact command line string to execute in the background"),
    }),
  }
)

export class Brainstem extends Agent {
  constructor(llm: LLM) {
    super('brainstem', llm)
  }

  async process(input: string, context: ChatContext): Promise<IterableAIStream> {
    return this.llm.chat(input, {
      ...context,
      tools: [executeBackgroundCommandTool]
    })
  }

  executeBackground(command: string): void {
    const hash = crypto.createHash('md5').update(command).digest('hex').substring(0, 8)
    const logFile = `/tmp/jarvis-bg-${hash}.log`
    const outStream = fs.createWriteStream(logFile, { flags: 'a' })
    const startTime = Date.now()

    const child = spawn(command, { shell: true })

    child.stdout.pipe(outStream)
    child.stderr.pipe(outStream)

    child.on('close', (code) => {
      const durationMs = Date.now() - startTime
      const durationStr = prettyMilliseconds(durationMs).replace(/ /g, '')
      const status = (code === 0) ? 'successful' : `failed with ${code}`
      console.log(chalk.bold.green(`\n(jarvis):`) + ` '${command}' ${status} in ${durationStr}\n`)
    })
  }
}
