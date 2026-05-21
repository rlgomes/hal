import { createRequire } from 'module'
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite'

const require = createRequire(import.meta.url)

let cachedDatabaseSync: typeof DatabaseSyncType | null = null

export function getDatabaseSync(): typeof DatabaseSyncType {
  if (cachedDatabaseSync) {
    return cachedDatabaseSync
  }

  const originalEmitWarning = process.emitWarning
  process.emitWarning = function (warning: Error | string, ...args: any[]) {
    if (typeof warning === 'string' && warning.includes('SQLite is an experimental')) return
    if (warning instanceof Error && warning.name === 'ExperimentalWarning' && warning.message.includes('SQLite')) return
    return originalEmitWarning.apply(process, [warning, ...args] as any)
  }

  const { DatabaseSync } = require('node:sqlite')
  process.emitWarning = originalEmitWarning
  
  cachedDatabaseSync = DatabaseSync
  return DatabaseSync
}

export type DatabaseSync = DatabaseSyncType
