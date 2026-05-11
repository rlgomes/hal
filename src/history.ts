import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import * as yaml from 'yaml'
import { Brain } from './brain'
import { getJarvisDir } from './config'
import { Measure } from './perf'

export class ShellHistory {
  private brain: Brain

  constructor(brain: Brain) {
    this.brain = brain
  }

  @Measure()
  logCommandHistory(entry: { timestamp: string; input: string; output: string }) {
    const jarvisDir = getJarvisDir()
    if (!fs.existsSync(jarvisDir)) {
      fs.mkdirSync(jarvisDir, { recursive: true })
    }
    const historyPath = path.join(jarvisDir, 'shell_history.yaml')

    const yamlStr = yaml.stringify([entry])
    fs.appendFileSync(historyPath, yamlStr)
  }

  @Measure()
  async getContext(userInput: string): Promise<string> {
    const historyPath = path.join(getJarvisDir(), 'shell_history.yaml')
    if (!fs.existsSync(historyPath)) {
      return ''
    }

    const content = fs.readFileSync(historyPath, 'utf8')
    const parsed = yaml.parse(content) as Array<{ timestamp: string, input: string, output: string }>
    if (!parsed || !Array.isArray(parsed) || parsed.length === 0) {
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
    const pStream = await this.brain.llm.getDelegate().stream(prompt)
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

