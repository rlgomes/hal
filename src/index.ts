#!/usr/bin/env node
import { Command } from 'commander'
import chalk from 'chalk'

import { askLLM, LLMProvider } from './llm.js'
import { loadConfig } from './config.js'

const { ShellSession } = await import('./shell.js')
const program = new Command()

program
  .name('jarvis')
  .description('CLI to connect unix tools to LLMs')
  .version('1.0.0')

program
  .command('init')
  .description('Initialize default skills')
  .action(async () => {
    const { SkillManager } = await import('./skills.js')
    new SkillManager().copyDefaultSkills()
    console.log(chalk.green('Initialized default skills in ~/.jarvis/skills'))
  })

program
  .argument('[prompt...]', 'The prompt to send to the LLM')
  .option('-p, --provider <type>', 'The LLM provider to use (ollama, gemini)')
  .option('-m, --model <name>', 'The model name to use')
  .option('-d, --debug', 'Show debug info')
  .action(async (promptParts) => {
    const config = loadConfig()
    const options = program.opts()
    const provider = (options.provider || process.env.LLM_PROVIDER || config.provider || 'ollama') as LLMProvider
    const model = options.model || process.env.LLM_MODEL || config.model

    if (options.debug) {
      console.log(chalk.gray(`Loaded config:`), config)
      console.log(chalk.gray('Effective provider:'), provider)
      console.log(chalk.gray('Effective model:'), model)
    }
    let input = ''

    // Check for piped input
    if (!process.stdin.isTTY) {
      input = await new Promise((resolve) => {
        let data = ''
        process.stdin.on('data', chunk => data += chunk)
        process.stdin.on('end', () => resolve(data))
      })
    }

    // Append args if present
    if (promptParts && promptParts.length > 0) {
      if (input) input += ' '
      input += promptParts.join(' ')
    }

    // Start Shell Mode if no input provided
    if (!input.trim()) {
      const shellSession = new ShellSession({
        provider,
        model,
        debug: options.debug,
        historyLength: config.historyLength
      })
      await shellSession.start()
      return
    }

    if (!input.trim()) {
      console.log(chalk.yellow('No input provided. Exiting.'))
      return
    }

    try {
      const stream = await askLLM(input, {
        provider,
        model,
        debug: options.debug
      })

      for await (const chunk of stream) {
        const content = Array.isArray(chunk.content)
          ? chunk.content.map(c => typeof c === 'string' ? c : '').join('')
          : chunk.content
        process.stdout.write(content as string)
      }
      process.stdout.write('\n')

    } catch (error) {
      const err = error as Error & { code?: string }
      console.error(chalk.red('Error connecting to LLM:'), err.message)
      if (err.code === 'ECONNREFUSED') {
        console.error(chalk.yellow('Is Ollama running? (http://127.0.0.1:11434)'))
      }
    }
  })

program.parse()
