import * as fs from 'fs'
import * as path from 'path'
import { getHalDir } from '../config'

export function getRoutinesBaseDir(baseDir?: string): string {
  const root = baseDir || getHalDir()
  return path.join(root, 'routines')
}

export function getRoutineDir(id: string, baseDir?: string): string {
  const cleanId = id.trim().replace(/[^a-zA-Z0-9_-]/g, '-')
  return path.join(getRoutinesBaseDir(baseDir), cleanId)
}

export function getRoutineFilePath(id: string, baseDir?: string): string {
  return path.join(getRoutineDir(id, baseDir), 'ROUTINE.md')
}

export function saveRoutine(id: string, content: string, baseDir?: string): string {
  const targetDir = getRoutineDir(id, baseDir)
  const targetPath = getRoutineFilePath(id, baseDir)

  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true })
  }

  fs.writeFileSync(targetPath, content.trim() + '\n', 'utf8')
  return targetPath
}

export function loadRoutine(id: string, baseDir?: string): string | null {
  const targetPath = getRoutineFilePath(id, baseDir)
  if (!fs.existsSync(targetPath)) {
    return null
  }
  try {
    return fs.readFileSync(targetPath, 'utf8')
  } catch {
    return null
  }
}

export function listRoutines(baseDir?: string): string[] {
  const routinesDir = getRoutinesBaseDir(baseDir)
  if (!fs.existsSync(routinesDir)) {
    return []
  }

  const entries = fs.readdirSync(routinesDir, { withFileTypes: true })
  return entries
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .filter(name => fs.existsSync(path.join(routinesDir, name, 'ROUTINE.md')))
}
