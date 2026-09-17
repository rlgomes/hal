export interface JobSchedule {
  cron: string
  timezone?: string
  catch_up?: boolean
}

export interface JobExecution {
  concurrency?: 'forbid' | 'allow' | 'replace'
  timeout?: number
  max_retries?: number
}

export interface JobAgent {
  model?: string
  tools?: string[]
  skills?: string[]
}

export interface JobState {
  file?: string
  track_last_run?: boolean
}

export interface JobFrontmatter {
  id: string
  title: string
  enabled: boolean
  schedule: JobSchedule
  execution: JobExecution
  agent: JobAgent
  state?: JobState
}

export interface JobAlertingCriteria {
  silentExit?: string
  alert?: string
}

export interface JobDefinition {
  frontmatter: JobFrontmatter
  objective: string
  executionSteps: string[]
  alertingAndExitCriteria?: JobAlertingCriteria
  rawMarkdown?: string
}
