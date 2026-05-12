import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import * as yaml from 'yaml'
import { LLM } from './llm'
import { getJarvisDir } from './config'
import { Measure } from './perf'
import chalk from 'chalk'

export interface HistoryEntry {
  timestamp: string
  input: string
  output: string
}

export class ShellHistory {
  private llm: LLM

  constructor(llm: LLM) {
    this.llm = llm
  }

  private getHistoryPath(): string {
    return path.join(getJarvisDir(), 'shell_history.yaml')
  }

  @Measure()
  logCommandHistory(entry: HistoryEntry) {
    const jarvisDir = getJarvisDir()
    if (!fs.existsSync(jarvisDir)) {
      fs.mkdirSync(jarvisDir, { recursive: true })
    }
    const historyPath = this.getHistoryPath()

    const yamlStr = yaml.stringify([entry])
    fs.appendFileSync(historyPath, yamlStr)
  }

  @Measure()
  getAllHistory(): HistoryEntry[] {
    const historyPath = this.getHistoryPath()
    if (!fs.existsSync(historyPath)) {
      return []
    }

    try {
      const content = fs.readFileSync(historyPath, 'utf8')
      const parsed = yaml.parse(content) as HistoryEntry[]
      return Array.isArray(parsed) ? parsed : []
    } catch (error) {
      console.error(chalk.red(`Failed to parse history: ${error instanceof Error ? error.message : String(error)}`))
      return []
    }
  }

  @Measure()
  searchHistory(query?: string, limit: number = 10): HistoryEntry[] {
    const history = this.getAllHistory()
    if (!history.length) return []

    let matches = history
    if (query && query.trim() !== '') {
      const lowerQuery = query.toLowerCase()
      matches = history.filter(entry =>
        entry.input.toLowerCase().includes(lowerQuery) ||
        entry.output.toLowerCase().includes(lowerQuery)
      )
    }

    return matches.slice(-limit)
  }

  @Measure()
  async getContext(userInput: string): Promise<string> {
    const parsed = this.getAllHistory()
    if (parsed.length === 0) {
      return ''
    }

    // Skip LLM call for obviously conversational input
    const words = userInput.toLowerCase().trim().split(/\s+/)
    if (words.length <= 3 && !/[\/\-_\.]/.test(userInput)) {
      const conversational = ['hi', 'hello', 'hey', 'how', 'what', 'who', 'why', 'thanks', 'thank', 'bye', 'good', 'yes', 'no', 'ok', 'okay']
      if (words.every(w => conversational.includes(w))) {
        return ''
      }
    }

    const prompt = `
Analyze the user's input and extract any literal text that the user wants to
search for in their shell command history (e.g., 'git', 'npm', a file name).
If the user is asking for their general recent history (like "what history do you see" or "show last commands") without a
specific search term, return 'NONE'. Return ONLY a comma-separated list of keywords.
If none are found, return 'NONE'.

User Input: ${userInput}`

    let keywordsResult = ''
    const pStream = await this.llm.getDelegate().stream(prompt)
    for await (const chunk of pStream) {
      if (chunk.content && typeof chunk.content === 'string') {
        keywordsResult += chunk.content
      }
    }

    keywordsResult = keywordsResult.trim()
    let keywords: string[] = []
    if (keywordsResult.toUpperCase() !== 'NONE' && keywordsResult.length > 0) {
      keywords = keywordsResult.split(',').map(k => k.trim().toLowerCase()).filter(k => k.length > 0)
    }

    if (keywords.length === 0) {
      return ''
    }

    const filteredHistory = parsed.filter(entry => {
      const entryText = (entry.input + ' ' + entry.output).toLowerCase()
      return keywords.some((kw: string) => entryText.includes(kw))
    })

    const last3 = filteredHistory.slice(-3)
    let recentHistory = ''
    if (last3.length > 0) {
      recentHistory = last3.map((entry, idx) => `<command index="${idx + 1}">\n  <input>${entry.input}</input>\n  <output>\n${entry.output}\n  </output>\n</command>`).join('\n')
    }

    return recentHistory
  }
}

