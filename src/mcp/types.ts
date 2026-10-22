export interface SessionManifest {
  id: string
  name: string
  pid: number
  port: number
  url?: string
  token: string
  cwd: string
  startedAt: string
}

export type SessionState = 'idle' | 'running_command' | 'thinking' | 'waiting_input'

export interface SessionActivity {
  id: string
  name: string
  pid: number
  cwd: string
  status: SessionState
  isFocused?: boolean
  activeCommand?: string
  startedAt: string
  uptimeSeconds: number
  recentOutput?: string
}

export interface SessionDirectory {
  id: string
  cwd: string
}

export interface SessionActiveCommand {
  id: string
  status: SessionState
  activeCommand?: string
}

export interface SessionHistoryItem {
  timestamp: string
  input: string
  output?: string
}

export interface SessionCommandResult {
  success: boolean
  message?: string
  error?: string
}

