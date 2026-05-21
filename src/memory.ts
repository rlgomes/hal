import * as fs from 'fs'
import * as path from 'path'
import * as YAML from 'yaml'
import { getJarvisDir } from './config'
import { getDatabaseSync, type DatabaseSync } from './sqlite'

export interface MemoryEntry {
  fact: string
  timestamp: number
}

export class MemoryManager {
  private db: DatabaseSync
  private readonly MEMORY_DB = process.env.JARVIS_MEMORY_FILE ||
        path.join(getJarvisDir(), 'memory.db')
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

    const DatabaseSync = getDatabaseSync()
    this.db = new DatabaseSync(this.MEMORY_DB)
    
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        fact TEXT NOT NULL,
        timestamp INTEGER NOT NULL
      )
    `)

    // Migrate from legacy yaml if found and db is empty
    const countQuery = this.db.prepare('SELECT count(*) as count FROM memories').get() as { count: number }
    if (countQuery.count === 0 && this.MEMORY_DB !== ':memory:' && fs.existsSync(this.LEGACY_MEMORY_FILE)) {
      this.migrateLegacy()
    }
  }

  private migrateLegacy() {
    try {
      const fileContent = fs.readFileSync(this.LEGACY_MEMORY_FILE, 'utf-8')
      const parsed = YAML.parse(fileContent)
      if (Array.isArray(parsed)) {
        const insert = this.db.prepare('INSERT INTO memories (fact, timestamp) VALUES (?, ?)')
        this.db.exec('BEGIN TRANSACTION')
        try {
          for (const mem of parsed) {
            insert.run(mem.fact, mem.timestamp)
          }
          this.db.exec('COMMIT')
        } catch (error) {
          this.db.exec('ROLLBACK')
          throw error
        }
      }
    } catch (e) {
      console.error('[MemoryManager] Failed to migrate legacy memory:', e)
    }
  }

  public store(fact: string): string {
    console.log(`[MemoryManager] store called with: ${fact}`)
    const insert = this.db.prepare('INSERT INTO memories (fact, timestamp) VALUES (?, ?)')
    insert.run(fact, Date.now())
    return `Successfully remembered: "${fact}"`
  }

  public search(query: string): MemoryEntry[] {
    const lowerQuery = `%${query.toLowerCase()}%`
    const stmt = this.db.prepare('SELECT fact, timestamp FROM memories WHERE LOWER(fact) LIKE ?')
    return stmt.all(lowerQuery) as MemoryEntry[]
  }

  public getAll(): MemoryEntry[] {
    const stmt = this.db.prepare('SELECT fact, timestamp FROM memories ORDER BY timestamp ASC')
    return stmt.all() as MemoryEntry[]
  }
}
