import * as fs from 'fs'
import * as path from 'path'
import * as YAML from 'yaml'
import { getJarvisDir } from './config'
import { createStore, Store } from 'tinybase'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)

export interface MemoryEntry {
  fact: string
  timestamp: number
}

export class MemoryManager {
  private db: Store
  private readonly MEMORY_DB = process.env.JARVIS_MEMORY_FILE ||
        path.join(getJarvisDir(), 'memory.json')
  private readonly LEGACY_SQLITE_FILE = path.join(getJarvisDir(), 'memory.db')
  private readonly LEGACY_MEMORY_FILE = path.join(getJarvisDir(), 'memory.yaml')

  constructor() {
    this.initDb()
  }

  private initDb() {
    if (this.MEMORY_DB !== ':memory:') {
      const dir = path.dirname(this.MEMORY_DB)
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true })
      }
    }

    this.db = createStore()

    if (this.MEMORY_DB !== ':memory:' && fs.existsSync(this.MEMORY_DB)) {
      const content = fs.readFileSync(this.MEMORY_DB, 'utf-8')
      if (content.trim()) {
        this.db.setJson(content)
      }
    }

    const hasData = Object.keys(this.db.getTable('memories') || {}).length > 0

    if (!hasData && this.MEMORY_DB !== ':memory:') {
      if (fs.existsSync(this.LEGACY_MEMORY_FILE)) {
        this.migrateLegacyYaml()
      }
    }

    if (this.MEMORY_DB !== ':memory:') {
      this.db.addTableListener('memories', () => {
        fs.writeFileSync(this.MEMORY_DB, this.db.getJson())
      })
    }
  }

  private migrateLegacyYaml() {
    try {
      const fileContent = fs.readFileSync(this.LEGACY_MEMORY_FILE, 'utf-8')
      const parsed = YAML.parse(fileContent)
      if (Array.isArray(parsed)) {
        for (const mem of parsed) {
          this.db.addRow('memories', {
            fact: mem.fact,
            timestamp: mem.timestamp
          })
        }
        fs.writeFileSync(this.MEMORY_DB, this.db.getJson())
      }
    } catch (e) {
      console.error('[MemoryManager] Failed to migrate legacy memory:', e)
    }
  }

  public store(fact: string): string {
    console.log(`[MemoryManager] store called with: ${fact}`)
    this.db.addRow('memories', {
      fact: fact,
      timestamp: Date.now()
    })
    return `Successfully remembered: "${fact}"`
  }

  public search(query: string): MemoryEntry[] {
    const lowerQuery = query.toLowerCase()
    const all = this.getAll()
    return all.filter(entry => entry.fact.toLowerCase().includes(lowerQuery))
  }

  public getAll(): MemoryEntry[] {
    const table = this.db.getTable('memories') || {}
    const entries = Object.values(table) as unknown as MemoryEntry[]
    return entries.sort((a, b) => a.timestamp - b.timestamp)
  }
}
