import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import * as YAML from 'yaml'
import { getJarvisDir } from './config'

export interface MemoryEntry {
  fact: string
  timestamp: number
}

export class MemoryManager {
  private memories: MemoryEntry[] = []
  private readonly MEMORY_FILE = process.env.JARVIS_MEMORY_FILE ||
        path.join(getJarvisDir(), 'memory.yaml')

  constructor() {
    this.loadMemory()
  }

  private loadMemory() {
    if (fs.existsSync(this.MEMORY_FILE)) {
      const fileContent = fs.readFileSync(this.MEMORY_FILE, 'utf-8')
      const parsed = YAML.parse(fileContent)
      if (Array.isArray(parsed)) {
        this.memories = parsed
      }
    }
  }

  public saveMemory() {
    const dir = path.dirname(this.MEMORY_FILE)
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true })
    }
    fs.writeFileSync(this.MEMORY_FILE, YAML.stringify(this.memories))
  }

  public store(fact: string): string {
    console.log(`[MemoryManager] store called with: ${fact}`);
    const entry: MemoryEntry = {
      fact,
      timestamp: Date.now()
    }
    this.memories.push(entry)
    this.saveMemory()
    return `Successfully remembered: "${fact}"`
  }

  public search(query: string): MemoryEntry[] {
    const lowerQuery = query.toLowerCase()

    return this.memories.filter((entry) => {
      // Basic fuzzy/substring search
      return entry.fact.toLowerCase().includes(lowerQuery)
    })
  }

  public getAll(): MemoryEntry[] {
    return this.memories
  }
}
