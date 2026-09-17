import * as fs from 'fs'
import * as path from 'path'
import { getHalDir } from '../config'

export function getJobsBaseDir(baseDir?: string): string {
  const root = baseDir || getHalDir()
  return path.join(root, 'jobs')
}

export function getJobDir(id: string, baseDir?: string): string {
  const cleanId = id.trim().replace(/[^a-zA-Z0-9_-]/g, '-')
  return path.join(getJobsBaseDir(baseDir), cleanId)
}

export function getJobFilePath(id: string, baseDir?: string): string {
  return path.join(getJobDir(id, baseDir), 'JOB.md')
}

export function saveJob(id: string, content: string, baseDir?: string): string {
  const targetDir = getJobDir(id, baseDir)
  const targetPath = getJobFilePath(id, baseDir)

  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true })
  }

  fs.writeFileSync(targetPath, content.trim() + '\n', 'utf8')
  return targetPath
}

export function loadJob(id: string, baseDir?: string): string | null {
  const targetPath = getJobFilePath(id, baseDir)
  if (!fs.existsSync(targetPath)) {
    return null
  }
  return fs.readFileSync(targetPath, 'utf8')
}

export function listJobs(baseDir?: string): string[] {
  const jobsDir = getJobsBaseDir(baseDir)
  if (!fs.existsSync(jobsDir)) {
    return []
  }

  const entries = fs.readdirSync(jobsDir, { withFileTypes: true })
  return entries
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .filter(name => fs.existsSync(path.join(jobsDir, name, 'JOB.md')))
}
