#!/usr/bin/env node
import { Command } from 'commander'
import chalk from 'chalk'
import inquirer from 'inquirer'
import { ChatOllama } from "@langchain/ollama"
import { ChatGoogleGenerativeAI } from "@langchain/google-genai"

const program = new Command()

program
  .name('jarvis')
  .description('CLI to connect unix tools to LLMs')
  .version('1.0.0')
  .argument('[prompt...]', 'The prompt to send to the LLM')
  .option('-p, --provider <type>', 'The LLM provider to use (ollama, gemini)')
  .option('-m, --model <name>', 'The model name to use')
  .action(async (promptParts) => {
    const options = program.opts()
    const provider = options.provider || process.env.LLM_PROVIDER || 'ollama'
    const envModel = process.env.LLM_MODEL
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

    // Interactive fallback
    if (!input.trim()) {
      console.log(chalk.green('Starting Jarvis chat...'))
      const answers = await inquirer.prompt([
        {
          type: 'input',
          name: 'query',
          message: 'How can I help you?',
        },
      ])
      input = answers.query
    }

    if (!input.trim()) {
      console.log(chalk.yellow('No input provided. Exiting.'))
      return
    }

    try {
      let chat;

      if (provider === 'gemini') {
        const model = options.model || envModel || 'gemini-3-flash-preview'
        chat = new ChatGoogleGenerativeAI({
          model: model,
          apiKey: process.env.GOOGLE_API_KEY
        });
      } else {
        // Ollama (default)
        let model = options.model || envModel;

        if (!model) {
          // Auto-detect model if not provided
          model = 'gemma3'; // Default fallback
          try {
            const response = await fetch('http://127.0.0.1:11434/api/tags');
            if (response.ok) {
              const data = await response.json() as { models: { name: string }[] };
              if (data.models && data.models.length > 0) {
                model = data.models[0].name;
              }
            }
          } catch {
            // Ignore connection errors
          }
        }

        chat = new ChatOllama({
          baseUrl: "http://127.0.0.1:11434",
          model: model,
        });
      }

      const stream = await chat.stream(input)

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
