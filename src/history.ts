import * as fs from 'fs'
import * as path from 'path'
import * as yaml from 'yaml'
import { LLM } from './llm'
import { getJarvisDir } from './config'
import { Measure } from './perf'
import chalk from 'chalk'
import Database from 'better-sqlite3'

export interface HistoryEntry {
  timestamp: string
  input: string
  output: string
}

export class ShellHistory {
  private llm: LLM
  private db: Database.Database
  private readonly HISTORY_DB = process.env.JARVIS_HISTORY_FILE ||
        path.join(getJarvisDir(), 'history.db')
  private readonly LEGACY_HISTORY_FILE = path.join(getJarvisDir(), 'shell_history.yaml')

  constructor(llm: LLM) {
    this.llm = llm
    this.initDb()
  }

  private initDb() {
    const dir = path.dirname(this.HISTORY_DB)
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true })
    }

    this.db = new Database(this.HISTORY_DB)

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        timestamp TEXT NOT NULL,
        input TEXT NOT NULL,
        output TEXT NOT NULL
      )
    `)

    // Migrate from legacy yaml if found and db is empty
    const countQuery = this.db.prepare('SELECT count(*) as count FROM history').get() as { count: number }
    if (countQuery.count === 0 && fs.existsSync(this.LEGACY_HISTORY_FILE)) {
      this.migrateLegacy()
    }
  }

  private migrateLegacy() {
    try {
      const fileContent = fs.readFileSync(this.LEGACY_HISTORY_FILE, 'utf-8')
      const parsed = yaml.parse(fileContent)
      if (Array.isArray(parsed)) {
        const insert = this.db.prepare('INSERT INTO history (timestamp, input, output) VALUES (?, ?, ?)')
        const transaction = this.db.transaction((entries: HistoryEntry[]) => {
          for (const entry of entries) {
            insert.run(entry.timestamp, entry.input, entry.output)
          }
        })
        transaction(parsed)
      }
    } catch (e) {
      console.error(chalk.red(`[ShellHistory] Failed to migrate legacy history: ${e instanceof Error ? e.message : String(e)}`))
    }
  }

  private getHistoryPath(): string {
    return this.LEGACY_HISTORY_FILE
  }

  @Measure()
  logCommandHistory(entry: HistoryEntry) {
    const insert = this.db.prepare('INSERT INTO history (timestamp, input, output) VALUES (?, ?, ?)')
    insert.run(entry.timestamp, entry.input, entry.output)
  }

  @Measure()
  getAllHistory(): HistoryEntry[] {
    const stmt = this.db.prepare('SELECT timestamp, input, output FROM history ORDER BY id ASC')
    return stmt.all() as HistoryEntry[]
  }

  @Measure()
  searchHistory(query?: string, limit: number = 10): HistoryEntry[] {
    if (query && query.trim() !== '') {
      const lowerQuery = `%${query.toLowerCase()}%`
      const stmt = this.db.prepare(`
        SELECT timestamp, input, output 
        FROM history 
        WHERE LOWER(input) LIKE ? OR LOWER(output) LIKE ? 
        ORDER BY id DESC 
        LIMIT ?
      `)
      // results are ordered DESC but we want them ASC for context usually, 
      // though slice(-limit) in original code took the *last* matches.
      // So DESC LIMIT ? will give us the most recent matches.
      const results = stmt.all(lowerQuery, lowerQuery, limit) as HistoryEntry[]
      return results.reverse() // Reverse to return in chronological order
    }

    const stmt = this.db.prepare('SELECT timestamp, input, output FROM history ORDER BY id DESC LIMIT ?')
    const results = stmt.all(limit) as HistoryEntry[]
    return results.reverse()
  }

  @Measure()
  async getContext(userInput: string): Promise<string> {
    const historyCount = (this.db.prepare('SELECT count(*) as count FROM history').get() as { count: number }).count
    if (historyCount === 0) {
      return ''
    }

    // Skip LLM call for obviously conversational input
    const words = userInput.toLowerCase().trim().split(/\s+/)
    if (words.length <= 3 && !/[/-_.]/.test(userInput)) {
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

    // Use SQL for keyword search instead of in-memory filter
    const searchConditions = keywords.map(() => '(LOWER(input) LIKE ? OR LOWER(output) LIKE ?)').join(' OR ')
    const searchParams = keywords.flatMap(kw => [`%${kw}%`, `%${kw}%`])

    const stmt = this.db.prepare(`
      SELECT timestamp, input, output 
      FROM history 
      WHERE ${searchConditions} 
      ORDER BY id DESC 
      LIMIT 3
    `)
    const filteredHistory = stmt.all(...searchParams) as HistoryEntry[]
    const last3 = filteredHistory.reverse()

    let recentHistory = ''
    if (last3.length > 0) {
      recentHistory = last3.map((entry, idx) => `<command index="${idx + 1}">\n  <input>${entry.input}</input>\n  <output>\n${entry.output}\n  </output>\n</command>`).join('\n')
    }

    return recentHistory
  }
}
