#!/usr/bin/env node
import { Command } from 'commander'
import chalk from 'chalk'

import { PrefrontalCortex } from './agents/prefrontal'
import { ShellSession } from './shell'
import { HistoryManager } from './history'
import { SkillManager } from './skills'
import { LLM, LLMProvider } from './llm'
import { loadConfig } from './config'
import inquirer from 'inquirer'
import { spawnSync } from 'child_process'
const program = new Command()

program
  .name('jarvis')
  .description('CLI to connect unix tools to LLMs')
  .version('1.0.0')

program
  .command('init')
  .description('Initialize default skills')
  .action(async () => {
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
      if (process.env.JARVIS_SHELL) {
        console.error(chalk.red('Error: Nested Jarvis shell sessions are not supported.'))
        process.exit(1)
      }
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
      const historyManager = new HistoryManager(config.historyLength)
      const skillManager = new SkillManager()
      skillManager.loadSkills()

      const historyContext = historyManager.getHistoryContext()
      const skills = skillManager.getRelevantSkills(input)
      const skillsMap = skills.length > 0
        ? skills.map((s: { name: string; instructions: string }) => `## ${s.name}\n${s.instructions}`).join('\n\n')
        : ''

      const llm = new LLM({
        provider,
        model,
        debug: options.debug
      })

      // Use the PrefrontalCortex to orchestrate the response
      const prefrontal = new PrefrontalCortex(llm)

      const context = {
        history: historyContext,
        skills: skillsMap
      }

      const stream = await prefrontal.process(input, context)

      let buffer = ''
      let isExecution = false
      let isStreaming = false

      for await (const chunk of stream) {
        const content = Array.isArray(chunk.content)
          ? chunk.content.map((c: any) => typeof c === 'string' ? c : '').join('')
          : chunk.content

        if (isStreaming) {
          process.stdout.write(content as string)
          continue
        }

        buffer += content as string
        const trimmed = buffer.trimStart()
        const matchPrefix = 'EXECUTE:'

        if (trimmed.startsWith(matchPrefix)) {
          isExecution = true
          isStreaming = false // Stop streaming, gather full command
          continue
        }

        if (matchPrefix.startsWith(trimmed)) {
          // Partial match, wait for more
          continue
        }

        // Mismatch, flush buffer and stream
        process.stdout.write(buffer)
        buffer = ''
        isStreaming = true
      }

      // If we finished stream and were capturing command
      if (isExecution) {
        const command = buffer.replace(/^\s*EXECUTE:\s*/, '').trim()
        if (command) {
          if (process.stdin.isTTY) {
            console.log(chalk.bold.yellow(`\n> Execute: `) + chalk.cyan(command) + chalk.bold.yellow(` ?`))
            const { confirm } = await inquirer.prompt([{
              type: 'confirm',
              name: 'confirm',
              message: 'Do you want to run this command?',
              default: true
            }])

            if (confirm) {
              spawnSync(command, { shell: true, stdio: 'inherit' })
            }
          } else {
            process.stdout.write(command)
          }
        }
      } else {
        // Flush any remaining buffer if we weren't in execution mode
        if (!isStreaming && buffer.length > 0) {
          process.stdout.write(buffer)
        }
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
