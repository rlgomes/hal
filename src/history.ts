import * as fs from 'fs'
import * as path from 'path'
import * as yaml from 'yaml'
import { LLM } from './llm'
import { getJarvisDir } from './config'
import { Measure } from './perf'
import chalk from 'chalk'
import { createStore, Store } from 'tinybase'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)

export interface HistoryEntry {
  timestamp: string
  input: string
  output: string
}

export class ShellHistory {
  private llm: LLM
  private store: Store
  private readonly HISTORY_DB = process.env.JARVIS_HISTORY_FILE ||
        path.join(getJarvisDir(), 'history.json')
  private readonly LEGACY_SQLITE_FILE = path.join(getJarvisDir(), 'history.db')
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

    this.store = createStore()

    if (fs.existsSync(this.HISTORY_DB)) {
      const content = fs.readFileSync(this.HISTORY_DB, 'utf-8')
      if (content.trim()) {
        this.store.setJson(content)
      }
    }

    const hasData = Object.keys(this.store.getTable('history') || {}).length > 0

    if (!hasData) {
      if (fs.existsSync(this.LEGACY_HISTORY_FILE)) {
        this.migrateLegacyYaml()
      }
    }

    // Auto-save on every change
    this.store.addTableListener('history', () => {
      fs.writeFileSync(this.HISTORY_DB, this.store.getJson())
    })
  }

  private migrateLegacyYaml() {
    try {
      const fileContent = fs.readFileSync(this.LEGACY_HISTORY_FILE, 'utf-8')
      const parsed = yaml.parse(fileContent)
      if (Array.isArray(parsed)) {
        for (const entry of parsed) {
          this.store.addRow('history', {
            timestamp: entry.timestamp,
            input: entry.input,
            output: entry.output
          })
        }
        fs.writeFileSync(this.HISTORY_DB, this.store.getJson())
      }
    } catch (e) {
      console.error(chalk.red(`[ShellHistory] Failed to migrate legacy history: ${e instanceof Error ? e.message : String(e)}`))
    }
  }

  @Measure()
  logCommandHistory(entry: HistoryEntry) {
    this.store.addRow('history', {
      timestamp: entry.timestamp,
      input: entry.input,
      output: entry.output
    })
  }

  @Measure()
  getAllHistory(): HistoryEntry[] {
    const table = this.store.getTable('history') || {}
    const entries = Object.values(table) as unknown as HistoryEntry[]
    return entries.sort((a, b) => {
      const timeA = isNaN(Number(a.timestamp)) ? new Date(a.timestamp).getTime() : Number(a.timestamp)
      const timeB = isNaN(Number(b.timestamp)) ? new Date(b.timestamp).getTime() : Number(b.timestamp)
      return timeA - timeB
    })
  }

  @Measure()
  searchHistory(query?: string, limit: number = 10): HistoryEntry[] {
    const all = this.getAllHistory()
    let filtered = all
    if (query && query.trim() !== '') {
      const lowerQuery = query.toLowerCase()
      filtered = all.filter(entry => 
        entry.input.toLowerCase().includes(lowerQuery) || 
        entry.output.toLowerCase().includes(lowerQuery)
      )
    }
    return filtered.slice(-limit)
  }
}
