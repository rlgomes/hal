import * as fs from 'fs'
import * as path from 'path'
import * as YAML from 'yaml'
import { getJarvisDir } from './config'
import { createStore, Store } from 'tinybase'
import { HumanMessage, SystemMessage } from '@langchain/core/messages'
import type { LLM } from './llm'

export interface MemoryEntry {
  fact: string
  timestamp: number
}

function normalizeFact(fact: string): string {
  return fact
    .trim()
    .toLowerCase()
    .replace(/[^\w\s]/g, '')
    .replace(/\s+/g, ' ')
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
    const dir = path.dirname(this.MEMORY_DB)
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true })
    }

    this.db = createStore()

    if (fs.existsSync(this.MEMORY_DB)) {
      const content = fs.readFileSync(this.MEMORY_DB, 'utf-8')
      if (content.trim()) {
        this.db.setJson(content)
      }
    }

    const hasData = Object.keys(this.db.getTable('memories') || {}).length > 0

    if (!hasData) {
      if (fs.existsSync(this.LEGACY_MEMORY_FILE)) {
        this.migrateLegacyYaml()
      }
    }

    this.db.addTableListener('memories', () => {
      fs.writeFileSync(this.MEMORY_DB, this.db.getJson())
    })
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
      throw e
    }
  }

  public store(fact: string): string {
    const cleanedFact = fact.replace(/^(?:please\s+)?(?:remember\s+(?:that\s+)?|store\s+(?:in\s+memory\s+)?(?:exactly\s+)?(?:that\s+)?)/i, '').replace(/^['"]|['"]$/g, '').trim() || fact
    const normalized = normalizeFact(cleanedFact)
    const table = this.db.getTable('memories') || {}
    let existingRowId: string | null = null

    for (const [rowId, row] of Object.entries(table)) {
      const entry = row as unknown as MemoryEntry
      if (entry && normalizeFact(entry.fact) === normalized) {
        existingRowId = rowId
        break
      }
    }

    if (existingRowId !== null) {
      this.db.setRow('memories', existingRowId, {
        fact: cleanedFact,
        timestamp: Date.now()
      })
    } else {
      this.db.addRow('memories', {
        fact: cleanedFact,
        timestamp: Date.now()
      })
    }

    return `Successfully remembered: "${cleanedFact}"`
  }

  public deduplicate(): number {
    const table = this.db.getTable('memories') || {}
    const entriesWithIds = Object.entries(table).map(([id, row]) => ({
      id,
      entry: row as unknown as MemoryEntry
    }))
    const seen = new Map<string, { id: string, entry: MemoryEntry }>()
    const toDeleteIds: string[] = []

    for (const item of entriesWithIds) {
      const key = normalizeFact(item.entry.fact)
      const existing = seen.get(key)
      if (existing) {
        if (item.entry.timestamp >= existing.entry.timestamp) {
          toDeleteIds.push(existing.id)
          seen.set(key, item)
        } else {
          toDeleteIds.push(item.id)
        }
      } else {
        seen.set(key, item)
      }
    }

    for (const id of toDeleteIds) {
      this.db.delRow('memories', id)
    }

    return toDeleteIds.length
  }

  public async consolidate(llm?: LLM): Promise<MemoryEntry[]> {
    this.deduplicate()
    const all = this.getAll()
    if (all.length <= 1 || !llm) {
      return all
    }

    const factsList = all.map((entry, index) => `${index + 1}. ${entry.fact}`).join('\n')
    const systemPrompt = `You are a memory consolidation engine for an AI assistant.
Your task is to review a chronological list of remembered facts (from oldest to newest) and consolidate them into a clean, minimal list of facts.

Guidelines:
1. Resolve updates and contradictions: When a newer fact contradicts or updates an older fact (e.g. "User's name is Alice" followed by "User's name is Bob", or "User lives in New York" followed by "User moved to London"), keep ONLY the newer/updated fact.
2. Remove duplicate or redundant facts.
3. Preserve all distinct, independent, and non-conflicting facts.
4. Output MUST be ONLY a JSON array of strings containing the consolidated facts, e.g. ["Fact 1", "Fact 2"]. Do not include commentary, markdown formatting, or explanations.`

    const userPrompt = `Here is the chronological list of remembered facts:\n\n${factsList}\n\nConsolidate these facts according to the rules and return the JSON array of strings.`

    const messages = [
      new SystemMessage(systemPrompt),
      new HumanMessage(userPrompt)
    ]

    const response = await llm.getDelegate().invoke(messages)
    const rawContent = typeof response.content === 'string' ? response.content : JSON.stringify(response.content)
    const jsonMatch = rawContent.match(/\[[\s\S]*\]/)

    if (!jsonMatch) {
      return this.getAll()
    }

    try {
      const parsed = JSON.parse(jsonMatch[0])
      if (Array.isArray(parsed) && parsed.length > 0 && parsed.every(item => typeof item === 'string')) {
        const baseTimestamp = Date.now() - parsed.length * 1000
        const newTable: Record<string, { fact: string, timestamp: number }> = {}
        parsed.forEach((factText: string, i: number) => {
          newTable[String(i)] = {
            fact: factText.trim(),
            timestamp: baseTimestamp + (i * 1000)
          }
        })
        this.db.setTable('memories', newTable)
      }
    } catch {
      // If parsing fails, preserve existing memories without crashing
    }

    return this.getAll()
  }

  public consolidateInBackground(llm?: LLM): void {
    if (!llm) return
    this.consolidate(llm).catch((err) => {
      if (process.env.DEBUG) {
        console.error('[MemoryManager] Background consolidation error:', err)
      }
    })
  }

  public search(query: string): MemoryEntry[] {
    const lowerQuery = query.toLowerCase().trim()
    const stopWords = new Set(['a', 'an', 'the', 'is', 'are', 'was', 'were', 'what', 'who', 'where', 'when', 'why', 'how', 'my', 'your', 'me', 'you', 'in', 'on', 'at', 'to', 'for', 'of', 'with', 'by', 'from', 'about', 'and', 'or', 'do', 'does', 'did', 'tell'])
    const words = lowerQuery
      .replace(/[^\w\s]/g, '')
      .split(/\s+/)
      .filter(w => w.length > 1 && !stopWords.has(w))

    const all = this.getAll()
    return all.filter(entry => {
      const lowerFact = entry.fact.toLowerCase()
      return lowerFact.includes(lowerQuery) ||
             (words.length > 0 && words.some((word: string) => lowerFact.includes(word)))
    })
  }

  public getAll(): MemoryEntry[] {
    const table = this.db.getTable('memories') || {}
    const entries = Object.values(table) as unknown as MemoryEntry[]
    return entries.sort((a, b) => a.timestamp - b.timestamp)
  }
}
