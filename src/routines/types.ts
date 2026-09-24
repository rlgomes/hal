export interface RoutineDefinition {
  id: string
  title: string
  cadence: string
  objective: string
  steps: string[]
  rawMarkdown?: string
  executionSteps?: string[]
}
