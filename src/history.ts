import * as fs from 'fs'
import * as path from 'path'

import { getJarvisDir } from './config'
import { Measure } from './perf'
import { createStore, Store } from 'tinybase'

export interface HistoryEntry {
  timestamp: string
  input: string
  output: string
}

export class ShellHistory {
  private stores: Map<string, Store> = new Map()
  private readonly HISTORY_DIR = process.env.JARVIS_HISTORY_DIR || path.join(getJarvisDir(), 'history')

  constructor() {
    if (!fs.existsSync(this.HISTORY_DIR)) {
      fs.mkdirSync(this.HISTORY_DIR, { recursive: true })
    }
  }

  private getDateString(timestamp: string | number | Date): string {
    const date = new Date(isNaN(Number(timestamp)) ? timestamp : Number(timestamp))
    return date.toISOString().split('T')[0]
  }

  private getStore(dateStr: string): Store {
    if (this.stores.has(dateStr)) {
      return this.stores.get(dateStr)!
    }

    const dateDir = path.join(this.HISTORY_DIR, dateStr)
    const dbFile = path.join(dateDir, 'history.json')

    const store = createStore()

    if (fs.existsSync(dbFile)) {
      const content = fs.readFileSync(dbFile, 'utf-8')
      if (content.trim()) {
        store.setJson(content)
      }
    }

    store.addTableListener('history', () => {
      if (!fs.existsSync(dateDir)) {
        fs.mkdirSync(dateDir, { recursive: true })
      }
      fs.writeFileSync(dbFile, store.getJson())
    })

    this.stores.set(dateStr, store)
    return store
  }

  @Measure()
  logCommandHistory(entry: HistoryEntry) {
    const dateStr = this.getDateString(entry.timestamp)
    const store = this.getStore(dateStr)
    store.addRow('history', {
      timestamp: entry.timestamp,
      input: entry.input,
      output: entry.output
    })
  }

  @Measure()
  getAllHistory(dateStr?: string): HistoryEntry[] {
    const targetDate = dateStr || this.getDateString(new Date())
    const store = this.getStore(targetDate)
    const table = store.getTable('history') || {}
    const entries = Object.values(table) as unknown as HistoryEntry[]
    return entries.sort((a, b) => {
      const timeA = isNaN(Number(a.timestamp)) ? new Date(a.timestamp).getTime() : Number(a.timestamp)
      const timeB = isNaN(Number(b.timestamp)) ? new Date(b.timestamp).getTime() : Number(b.timestamp)
      return timeA - timeB
    })
  }

  @Measure()
  searchHistory(query?: string, limit: number = 10, dateStr?: string): HistoryEntry[] {
    const all = this.getAllHistory(dateStr)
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
