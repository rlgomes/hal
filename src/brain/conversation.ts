import * as fs from 'fs'
import * as path from 'path'
import stripAnsi from 'strip-ansi'
import { getHalDir } from '../config'

export interface ConversationLoggerOptions {
  dir?: string
  sessionId?: string
}

export interface ConversationEntry {
  timestamp: string
  role: 'user' | 'hal'
  text: string
  action?: string
}

export class ConversationLogger {
  private readonly dir: string

  constructor(options: ConversationLoggerOptions = {}) {
    const baseDir = options.dir || process.env.HAL_CONVERSATIONS_DIR || path.join(getHalDir(), 'conversations')
    if (options.sessionId) {
      const safeId = options.sessionId.replace(/[^a-zA-Z0-9._-]/g, '_')
      this.dir = path.join(baseDir, 'sessions', safeId)
    } else {
      this.dir = baseDir
    }
  }

  getDirectory(): string {
    return this.dir
  }

  getDateString(date: Date = new Date()): string {
    return date.toISOString().split('T')[0]
  }

  getLogFilePath(date: Date | string = new Date()): string {
    const dateStr = typeof date === 'string' ? date : this.getDateString(date)
    return path.join(this.dir, `${dateStr}.log`)
  }

  logPrompt(prompt: string, date: Date = new Date()): void {
    const cleanPrompt = stripAnsi(prompt).trim()
    if (!cleanPrompt) return
    this.appendEntry({
      timestamp: date.toISOString(),
      role: 'user',
      text: cleanPrompt
    }, date)
  }

  logResponse(response: string, actionMsg?: string, date: Date = new Date()): void {
    let cleanResponse = stripAnsi(response).trim()
    if (actionMsg) {
      cleanResponse = cleanResponse.replace(/```[\w]*\n?[\s\S]*?```/g, '').trim()
    } else {
      cleanResponse = cleanResponse.replace(/```[\w]*\n?/g, '').replace(/```/g, '').trim()
    }
    const cleanAction = actionMsg ? stripAnsi(actionMsg).trim() : undefined
    if (!cleanResponse && !cleanAction) return

    this.appendEntry({
      timestamp: date.toISOString(),
      role: 'hal',
      text: cleanResponse || (cleanAction ? '' : 'Done'),
      action: cleanAction
    }, date)
  }

  formatEntry(entry: ConversationEntry): string {
    const roleLabel = entry.role === 'user' ? 'User' : 'Hal'
    let content = `[${entry.timestamp}] [${roleLabel}]\n${entry.text}`
    if (entry.action) {
      content += `\nAction: ${entry.action}`
    }
    return content + '\n\n'
  }

  parseLog(content: string): ConversationEntry[] {
    const entries: ConversationEntry[] = []
    if (!content.trim()) return entries

    const headerRegex = /^\[(\d{4}-\d{2}-\d{2}T[^\]]+)\] \[(User|Hal)\]$/gm
    const matches = [...content.matchAll(headerRegex)]

    matches.forEach((m, i) => {
      const timestamp = m[1]
      const role = m[2].toLowerCase() as 'user' | 'hal'
      const start = m.index + m[0].length
      const end = i < matches.length - 1 ? matches[i + 1].index : content.length
      let body = content.slice(start, end).trim()
      let action: string | undefined

      const actionMatch = body.match(/\nAction:\s*([\s\S]+)$/)
      if (actionMatch && actionMatch.index !== undefined) {
        action = actionMatch[1].trim()
        body = body.slice(0, actionMatch.index).trim()
      } else if (body.startsWith('Action:')) {
        action = body.slice(7).trim()
        body = ''
      }

      entries.push({
        timestamp,
        role,
        text: body,
        ...(action ? { action } : {})
      })
    })

    return entries
  }

  getEntries(date: Date | string = new Date()): ConversationEntry[] {
    const filePath = this.getLogFilePath(date)
    if (!fs.existsSync(filePath)) {
      return []
    }
    const content = fs.readFileSync(filePath, 'utf-8')
    return this.parseLog(content)
  }

  getDates(): string[] {
    if (!fs.existsSync(this.dir)) {
      return []
    }
    return fs.readdirSync(this.dir)
      .filter(f => /^\d{4}-\d{2}-\d{2}\.log$/.test(f))
      .map(f => f.slice(0, 10))
      .sort()
  }

  getAllEntries(limit?: number): ConversationEntry[] {
    const dates = this.getDates()
    const all: ConversationEntry[] = dates.flatMap(date => this.getEntries(date))
    if (limit !== undefined && limit > 0) {
      return all.slice(-limit)
    }
    return all
  }

  rotate(): string[] {
    const dates = this.getDates()
    return dates.map(date => {
      const sourcePath = this.getLogFilePath(date)
      let index = 1
      let targetPath = path.join(this.dir, `${date}.${index}.log`)
      while (fs.existsSync(targetPath)) {
        index += 1
        targetPath = path.join(this.dir, `${date}.${index}.log`)
      }
      fs.renameSync(sourcePath, targetPath)
      return targetPath
    })
  }

  private appendEntry(entry: ConversationEntry, date: Date = new Date()): void {
    if (!fs.existsSync(this.dir)) {
      fs.mkdirSync(this.dir, { recursive: true })
    }
    const filePath = this.getLogFilePath(date)
    const formatted = this.formatEntry(entry)
    fs.appendFileSync(filePath, formatted, 'utf-8')
  }
}
