import * as fs from 'fs'
import * as path from 'path'

import { getHalDir } from '../config'
import { Measure } from '../perf'
import {
  createStore,
  Store
} from 'tinybase'

export interface HistoryEntry {
  timestamp: string
  input: string
  output: string
}

export interface ClearHistoryOptions {
  all?: boolean
  olderThanDays?: number
  beforeDate?: string
}

export interface ClearHistoryResult {
  deletedFolders: string[]
  deletedEntriesCount: number
}

export class ShellHistory {
  private stores: Map<string, Store> = new Map()
  private readonly HISTORY_DIR = process.env.HAL_HISTORY_DIR || path.join(getHalDir(), 'history')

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

  @Measure()
  clearHistory(options: ClearHistoryOptions = {}): ClearHistoryResult {
    const deletedFolders: string[] = []
    let deletedEntriesCount = 0
    const { all, olderThanDays, beforeDate } = options
    const isAll = all === true || (all !== false && olderThanDays === undefined && !beforeDate)

    if (!fs.existsSync(this.HISTORY_DIR)) {
      return { deletedFolders, deletedEntriesCount }
    }

    let cutoffDateStr: string | null = null
    if (!isAll) {
      if (beforeDate) {
        cutoffDateStr = beforeDate
      } else if (olderThanDays !== undefined) {
        const msPerDay = 24 * 60 * 60 * 1000
        const cutoffTime = Date.now() - olderThanDays * msPerDay
        cutoffDateStr = new Date(cutoffTime).toISOString().split('T')[0]
      }
    }

    const dirEntries = fs.readdirSync(this.HISTORY_DIR, { withFileTypes: true })
    for (const dirEntry of dirEntries) {
      if (!dirEntry.isDirectory()) continue
      const folderName = dirEntry.name
      const isDateFolder = /^\d{4}-\d{2}-\d{2}$/.test(folderName)

      let shouldDelete = false
      if (isAll) {
        shouldDelete = true
      } else if (cutoffDateStr && isDateFolder) {
        if (beforeDate) {
          shouldDelete = folderName < cutoffDateStr
        } else if (olderThanDays !== undefined) {
          shouldDelete = olderThanDays === 0 ? folderName < cutoffDateStr : folderName <= cutoffDateStr
        }
      }

      if (shouldDelete) {
        const folderPath = path.join(this.HISTORY_DIR, folderName)
        const table = this.getStore(folderName).getTable('history') || {}
        deletedEntriesCount += Object.keys(table).length

        fs.rmSync(folderPath, { recursive: true, force: true })
        this.stores.delete(folderName)
        deletedFolders.push(folderName)
      }
    }

    if (isAll) {
      const rootDbFile = path.join(this.HISTORY_DIR, 'history.json')
      if (fs.existsSync(rootDbFile)) {
        fs.rmSync(rootDbFile, { force: true })
      }
      this.stores.clear()
    }

    return { deletedFolders, deletedEntriesCount }
  }
}
