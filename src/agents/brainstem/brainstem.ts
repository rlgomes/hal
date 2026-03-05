import { Agent, type IterableAIStream } from '../base'
import { LLM, type ChatContext } from '../../llm'
import { spawn } from 'child_process'
import * as fs from 'fs'
import chalk from 'chalk'
import prettyMilliseconds from 'pretty-ms'

export class BrainStem extends Agent {
  constructor(llm: LLM) {
    super('brainstem', llm)
  }

  async process(input: string, context: ChatContext): Promise<IterableAIStream> {
    return this.llm.chat(input, context)
  }

  executeBackground(command: string): void {
    const logFile = '/tmp/jarvis-command.log'
    const outStream = fs.createWriteStream(logFile, { flags: 'a' })
    const startTime = Date.now()

    const child = spawn(command, { shell: true })

    child.stdout.pipe(outStream)
    child.stderr.pipe(outStream)

    child.on('close', (code) => {
      const durationMs = Date.now() - startTime
      const durationStr = prettyMilliseconds(durationMs).replace(/ /g, '')

      if (code === 0) {
        console.log(chalk.bold.green(`\n> Jarvis (Background): `) + ` '${command}' completed successfully in ${durationStr}\n`)
      } else {
        console.log(chalk.bold.red(`\n> Jarvis (Background): `) + ` '${command}' failed with exit code ${code} in ${durationStr}. See ${logFile} for details.\n`)
      }
    })
  }
}
