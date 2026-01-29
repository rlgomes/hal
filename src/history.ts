import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import * as YAML from 'yaml'

export interface HistoryEntry {
  command: string
  output: string
  timestamp: number
}

export class HistoryManager {
  private history: HistoryEntry[] = []
  private readonly MAX_HISTORY = 256
  private readonly HISTORY_FILE = process.env.JARVIS_HISTORY_FILE ??
    path.join(os.homedir(), '.jarvis.history.yaml')

  constructor() {
    this.loadHistory()
  }

  private loadHistory() {
    if (fs.existsSync(this.HISTORY_FILE)) {
      const fileContent = fs.readFileSync(this.HISTORY_FILE, 'utf-8')
      const parsed = YAML.parse(fileContent)
      if (Array.isArray(parsed)) {
        this.history = parsed.map((entry) => ({
          ...entry,
          output: this.sanitizeOutput(entry.output || '')
        }))
      }
    }
  }

  public saveHistory() {
    const trimmedHistory = this.history.map(entry => ({
      ...entry,
      output: this.cleanupOutput(entry.output)
    }))
    fs.writeFileSync(this.HISTORY_FILE, YAML.stringify(trimmedHistory))
  }

  public addEntry(command: string) {
    const entry: HistoryEntry = {
      command,
      output: '',
      timestamp: Date.now()
    }
    this.history.push(entry)
    this.enforceLimit()
  }

  public updateLastEntryOutput(output: string) {
    if (this.history.length > 0) {
      const lastEntry = this.history[this.history.length - 1]
      lastEntry.output += this.sanitizeOutput(output)
    }
  }

  public getLastEntry(): HistoryEntry | undefined {
    return this.history[this.history.length - 1]
  }

  public getEntries(): HistoryEntry[] {
    return this.history
  }

  public getHistoryContext(): string {
    return this.history.map(entry => {
      return `<entry><input>${entry.command}</input><output>${entry.output}</output></entry>`
    }).join('\n')
  }

  public finalizeLastEntry() {
    if (this.history.length > 0) {
      const lastEntry = this.history[this.history.length - 1]
      lastEntry.output = this.cleanupOutput(lastEntry.output)
    }
  }

  private enforceLimit() {
    if (this.history.length > this.MAX_HISTORY) {
      this.history.shift()
    }
  }

  private cleanupOutput(text: string): string {
    const lines = text.split('\n')
    // The last line is always the prompt + user input for the NEXT command
    // We want to remove it.
    if (lines.length > 0) {
      lines.pop()
    }
    return lines
      .map(line => line.trimEnd())
      .filter(line => line.length > 0)
      .join('\n')
  }

  private sanitizeOutput(text: string): string {
    return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  }
}
