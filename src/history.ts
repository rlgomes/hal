import * as fs from 'fs'
import * as path from 'path'
import * as yaml from 'yaml'
import { LLM } from './llm'
import { getJarvisDir } from './config'
import { Measure } from './perf'
import chalk from 'chalk'
import { getDatabaseSync, type DatabaseSync } from './sqlite'

export interface HistoryEntry {
  timestamp: string
  input: string
  output: string
}

export class ShellHistory {
  private llm: LLM
  private db: DatabaseSync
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

    const DatabaseSync = getDatabaseSync()
    this.db = new DatabaseSync(this.HISTORY_DB)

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
        this.db.exec('BEGIN TRANSACTION')
        try {
          for (const entry of parsed) {
            insert.run(entry.timestamp, entry.input, entry.output)
          }
          this.db.exec('COMMIT')
        } catch (error) {
          this.db.exec('ROLLBACK')
          throw error
        }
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
      const results = stmt.all(lowerQuery, lowerQuery, limit) as HistoryEntry[]
      return results.reverse()
    }

    const stmt = this.db.prepare('SELECT timestamp, input, output FROM history ORDER BY id DESC LIMIT ?')
    const results = stmt.all(limit) as HistoryEntry[]
    return results.reverse()
  }
}
