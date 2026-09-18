import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { formatJobDefinition, parseJobMarkdown } from '../src/jobs/format'
import { saveJob, loadJob, listJobs, getJobFilePath } from '../src/jobs/storage'
import { isTaskCreationIntent } from '../src/jobs/prompts'
import { JobDefinition } from '../src/jobs/types'

describe('Job Specification, Formatting & Storage', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-jobs-test-'))
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('formats a JobDefinition matching the required JOB.md specification', () => {
    const job: JobDefinition = {
      frontmatter: {
        id: 'job-daily-health-check',
        title: 'Synthetic Endpoint & Service Health Monitor',
        enabled: true,
        schedule: {
          cron: '0 8 * * 1-5',
          timezone: 'America/Los_Angeles',
          catch_up: false
        },
        execution: {
          concurrency: 'forbid',
          timeout: 300,
          max_retries: 2
        },
        agent: {
          model: 'default',
          tools: ['bash', 'curl', 'slack_notifier'],
          skills: ['promql-queries']
        },
        state: {
          file: '.agent/state/health-check.json',
          track_last_run: true
        }
      },
      objective: 'Verify production synthetic endpoint uptime, inspect latency spikes over the past 24 hours, and alert the team only if action is needed.',
      executionSteps: [
        'Query Prometheus via `bash` for p99 latency on `/api/v2` endpoints over the last 24h: `histogram_quantile(0.99, sum(rate(http_request_duration_seconds_bucket[24h])) by (le))`',
        'Fetch status codes from health-check targets defined in `config/targets.json`.',
        'Compare latency numbers with the values recorded in `.agent/state/health-check.json`.'
      ],
      alertingAndExitCriteria: {
        silentExit: 'If all endpoints return `200` and p99 latency < 250ms, update the state file and terminate with exit code 0.',
        alert: 'If any endpoint is failing or p99 exceeds 500ms, use `slack_notifier` to post a summary to `#infra-alerts` and set state status to `degraded`.'
      }
    }

    const formatted = formatJobDefinition(job)

    expect(formatted).toContain('id: job-daily-health-check')
    expect(formatted).toContain('title: Synthetic Endpoint & Service Health Monitor')
    expect(formatted).toContain('cron: "0 8 * * 1-5"')
    expect(formatted).toContain('timezone: America/Los_Angeles')
    expect(formatted).toContain('catch_up: false')
    expect(formatted).toContain('concurrency: forbid')
    expect(formatted).toContain('timeout: 300')
    expect(formatted).toContain('max_retries: 2')
    expect(formatted).toContain('- bash')
    expect(formatted).toContain('- curl')
    expect(formatted).toContain('- slack_notifier')
    expect(formatted).toContain('- promql-queries')
    expect(formatted).toContain('file: .agent/state/health-check.json')
    expect(formatted).toContain('track_last_run: true')
    expect(formatted).toContain('# Objective')
    expect(formatted).toContain('## Execution Steps')
    expect(formatted).toContain('1. Query Prometheus via `bash`')
    expect(formatted).toContain('## Alerting & Exit Criteria')
    expect(formatted).toContain('- **Silent Exit:**')
    expect(formatted).toContain('- **Alert:**')
  })

  it('parses a formatted JOB.md string back into a JobDefinition', () => {
    const rawMarkdown = `---
id: job-daily-health-check
title: Synthetic Endpoint & Service Health Monitor
enabled: true
schedule:
  cron: "0 8 * * 1-5"
  timezone: "America/Los_Angeles"
  catch_up: false
execution:
  concurrency: forbid
  timeout: 300
  max_retries: 2
agent:
  model: default
  tools:
    - bash
    - curl
    - slack_notifier
  skills:
    - promql-queries
state:
  file: .agent/state/health-check.json
  track_last_run: true
---

# Objective
Verify production synthetic endpoint uptime, inspect latency spikes over the past 24 hours, and alert the team only if action is needed.

## Execution Steps
1. Query Prometheus via \`bash\` for p99 latency on \`/api/v2\` endpoints over the last 24h:
   \`histogram_quantile(0.99, sum(rate(http_request_duration_seconds_bucket[24h])) by (le))\`
2. Fetch status codes from health-check targets defined in \`config/targets.json\`.
3. Compare latency numbers with the values recorded in \`.agent/state/health-check.json\`.

## Alerting & Exit Criteria
- **Silent Exit:** If all endpoints return \`200\` and p99 latency < 250ms, update the state file and terminate with exit code 0.
- **Alert:** If any endpoint is failing or p99 exceeds 500ms, use \`slack_notifier\` to post a summary to \`#infra-alerts\` and set state status to \`degraded\`.
`

    const parsed = parseJobMarkdown(rawMarkdown)
    expect(parsed).not.toBeNull()
    expect(parsed?.frontmatter.id).toBe('job-daily-health-check')
    expect(parsed?.frontmatter.title).toBe('Synthetic Endpoint & Service Health Monitor')
    expect(parsed?.frontmatter.schedule.cron).toBe('0 8 * * 1-5')
    expect(parsed?.frontmatter.agent.tools).toEqual(['bash', 'curl', 'slack_notifier'])
    expect(parsed?.frontmatter.agent.skills).toEqual(['promql-queries'])
    expect(parsed?.executionSteps.length).toBe(3)
    expect(parsed?.alertingAndExitCriteria?.silentExit).toContain('all endpoints return `200`')
    expect(parsed?.alertingAndExitCriteria?.alert).toContain('use `slack_notifier`')
  })

  it('saves and loads job from disk at ~/.hal/jobs/<id>/JOB.md', () => {
    const jobId = 'test-backup-job'
    const content = '---\nid: test-backup-job\ntitle: Backup Job\n---\n# Objective\nBackup files'

    const savedPath = saveJob(jobId, content, tmpDir)
    expect(savedPath).toBe(getJobFilePath(jobId, tmpDir))
    expect(fs.existsSync(savedPath)).toBe(true)

    const loaded = loadJob(jobId, tmpDir)
    expect(loaded?.trim()).toBe(content)

    const jobs = listJobs(tmpDir)
    expect(jobs).toEqual([jobId])
  })

  it('identifies task creation intent from various user prompts', () => {
    expect(isTaskCreationIntent('create a task to monitor endpoint health')).toBe(true)
    expect(isTaskCreationIntent('lets create a task')).toBe(true)
    expect(isTaskCreationIntent('hel lets create a task')).toBe(true)
    expect(isTaskCreationIntent('hal lets create a task')).toBe(true)
    expect(isTaskCreationIntent('create a job to check database backup')).toBe(true)
    expect(isTaskCreationIntent('new task for daily report')).toBe(true)
    expect(isTaskCreationIntent('schedule a task every day')).toBe(true)
    expect(isTaskCreationIntent('prompt it to create a task')).toBe(true)
    expect(isTaskCreationIntent('task create daily-check')).toBe(true)
    expect(isTaskCreationIntent('what is the current time?')).toBe(false)
    expect(isTaskCreationIntent('list the files in /tmp')).toBe(false)
  })

  it('lists and inspects configured jobs using list_jobs and get_job tools', async () => {
    const { setHalDir } = await import('../src/config')
    const { getJobTools } = await import('../src/tools/jobs')
    setHalDir(tmpDir)

    const tools = getJobTools()
    const listTool = tools.find(t => t.name === 'list_jobs')!
    const getTool = tools.find(t => t.name === 'get_job')!

    expect(listTool).toBeDefined()
    expect(getTool).toBeDefined()

    // 1. When no jobs configured
    const emptyResult = await listTool.invoke({})
    expect(emptyResult).toContain('No background tasks')

    // 2. Save a job
    const jobId = 'daily-backup'
    const jobContent = `---
id: daily-backup
title: Daily Database Backup
enabled: true
schedule:
  cron: "0 2 * * *"
  timezone: UTC
execution:
  concurrency: forbid
  timeout: 600
agent:
  model: default
  tools:
    - bash
state:
  file: state.json
---

# Objective
Perform daily database backup to S3.

## Execution Steps
1. Dump postgres database.
2. Upload compressed dump to S3 bucket.
`
    saveJob(jobId, jobContent, tmpDir)

    // Also write a mock state file
    const statePath = path.join(tmpDir, 'jobs', jobId, 'state.json')
    fs.writeFileSync(statePath, JSON.stringify({ last_run: '2026-09-18T02:00:00Z', status: 'success' }))

    // 3. List jobs
    const listResult = await listTool.invoke({})
    const parsedList = JSON.parse(listResult)
    expect(Array.isArray(parsedList)).toBe(true)
    expect(parsedList.length).toBe(1)
    expect(parsedList[0].id).toBe('daily-backup')
    expect(parsedList[0].title).toBe('Daily Database Backup')
    expect(parsedList[0].enabled).toBe(true)
    expect(parsedList[0].schedule.cron).toBe('0 2 * * *')
    expect(parsedList[0].state).toEqual({ last_run: '2026-09-18T02:00:00Z', status: 'success' })

    // 4. Get specific job
    const getResult = await getTool.invoke({ id: 'daily-backup' })
    const parsedJob = JSON.parse(getResult)
    expect(parsedJob.id).toBe('daily-backup')
    expect(parsedJob.title).toBe('Daily Database Backup')
    expect(parsedJob.objective).toContain('Perform daily database backup to S3.')
    expect(parsedJob.executionSteps).toEqual([
      'Dump postgres database.',
      'Upload compressed dump to S3 bucket.'
    ])
    expect(parsedJob.state).toEqual({ last_run: '2026-09-18T02:00:00Z', status: 'success' })

    // 5. Get non-existent job
    const notFoundResult = await getTool.invoke({ id: 'non-existent' })
    expect(notFoundResult).toContain('not found')
  })
})
