#!/usr/bin/env node
import { Command } from 'commander'
import chalk from 'chalk'

import { Brain, BrainResponse } from './brain'
import { ShellSession } from './shell'
import { LLMProvider } from './llm'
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
    const { SkillManager } = await import('./skills')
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

    const brain = new Brain({
      provider,
      model,
      debug: options.debug,
      historyLength: config.historyLength
    })

    const stream = brain.think(input)

    for await (const response of stream) {
      switch (response.type) {
        case 'content':
          process.stdout.write(response.value)
          break

        case 'command': {
          const command = response.value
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
            // If not TTY (e.g. piped output?), just output command?
            // Original code: process.stdout.write(command)
            process.stdout.write(command)
          }
          break
        }

        case 'error':
          throw response.value
          break
      }
    }

    // Add newline at end if successful content
    process.stdout.write('\n')
  })

program.parse()
