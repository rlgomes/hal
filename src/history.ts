import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import * as yaml from 'yaml'
import { Brain } from './brain'

export class ShellHistory {
  private brain: Brain

  constructor(brain: Brain) {
    this.brain = brain
  }

  logCommandHistory(entry: { timestamp: string; input: string; output: string }) {
    const jarvisDir = path.join(os.homedir(), '.jarvis')
    if (!fs.existsSync(jarvisDir)) {
      fs.mkdirSync(jarvisDir, { recursive: true })
    }
    const historyPath = path.join(jarvisDir, 'shell_history.yaml')

    const yamlStr = yaml.stringify([entry])
    fs.appendFileSync(historyPath, yamlStr)
  }

  async getContext(userInput: string): Promise<string> {
    const historyPath = path.join(os.homedir(), '.jarvis', 'shell_history.yaml')
    if (!fs.existsSync(historyPath)) {
      return ''
    }

    const content = fs.readFileSync(historyPath, 'utf8')
    const parsed = yaml.parse(content) as Array<{ timestamp: string, input: string, output: string }>
    if (!parsed || !Array.isArray(parsed) || parsed.length === 0) {
      return ''
    }

    // Rely on Parietal agent from Brain to extract keywords from user input
    await this.brain.parietal.preload()
    const parietalPrompt = `Analyze the user's input and extract any keywords, commands, or timeframes (e.g., 'yesterday', 'last week', 'git') that could be used to filter shell history. Return ONLY a comma-separated list of keywords. If none are found, return 'NONE'.

User Input: ${userInput}`

    let keywordsResult = ''
    const pStream = await this.brain.parietal.process(parietalPrompt)
    for await (const chunk of pStream) {
      if (chunk.content && typeof chunk.content === 'string') {
        keywordsResult += chunk.content
      }
    }

    keywordsResult = keywordsResult.trim()
    let keywords: string[] = []
    if (keywordsResult !== 'NONE' && keywordsResult.length > 0) {
      keywords = keywordsResult.split(',').map(k => k.trim().toLowerCase()).filter(k => k.length > 0)
    }

    let filteredHistory = parsed
    if (keywords.length > 0) {
      filteredHistory = parsed.filter(entry => {
        const entryText = (entry.input + ' ' + entry.output).toLowerCase()
        return keywords.some((kw: string) => entryText.includes(kw))
      })
    }

    const last3 = filteredHistory.slice(-3)
    let recentHistory = ''
    if (last3.length > 0) {
      recentHistory = last3.map((entry, idx) => `<command index="${idx + 1}">\n  <input>${entry.input}</input>\n  <output>\n${entry.output}\n  </output>\n</command>`).join('\n')
    }

    return recentHistory
  }
}

