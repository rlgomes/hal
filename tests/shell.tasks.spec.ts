import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { Brain } from '../src/brain'
import { NoopInteractionHandler } from '../src/interaction'
import { setHalDir } from '../src/config'
import { isMockLLM } from './util'

export interface ShellTestCase {
  prompt: string
  command?: string
  commands?: {
    linux?: string
    macos?: string
  }
}

export const testCases: ShellTestCase[] = [
  // 1. File Search & Inspection
  {
    prompt: 'List the files in /tmp touched today',
    command: 'find /tmp -maxdepth 1 -type f -mtime -1'
  },
  {
    prompt: 'Find all files larger than 100MB in /var/log',
    command: 'find /var/log -type f -size +100M'
  },
  {
    prompt: 'Show me the 10 largest directories in my current folder',
    command: 'du -ah . | sort -rh | head -n 10'
  },
  {
    prompt: "Search for the string 'TODO' in all .ts files, ignoring node_modules",
    command: 'grep -rn --include="*.ts" --exclude-dir="node_modules" "TODO" .'
  },
  {
    prompt: 'Find all empty files and directories in the current folder and delete them',
    command: 'find . -empty -delete'
  },
  {
    prompt: 'Count the total number of lines of Python code in the src folder',
    command: 'find src -name "*.py" -type f -exec cat {} + | wc -l'
  },
  {
    prompt: 'Find all .log files older than 7 days and delete them',
    command: 'find . -name "*.log" -type f -mtime +7 -delete'
  },
  {
    prompt: 'List all broken symlinks in the current directory',
    command: 'find . -xtype l'
  },

  // 2. Archiving, Compression & File Manipulation
  {
    prompt: 'Tar up the directory /tmp to /home/foo/some.tgz',
    command: 'tar -czvf /home/foo/some.tgz /tmp'
  },
  {
    prompt: 'Extract archive.tar.gz into a new folder called output',
    command: 'mkdir -p output && tar -xzvf archive.tar.gz -C output'
  },
  {
    prompt: 'Zip up the current directory excluding the .git and node_modules folders',
    command: 'zip -r archive.zip . -x "*.git*" -x "*node_modules*"'
  },
  {
    prompt: 'Batch rename all .jpeg files in this folder to .jpg',
    command: 'for f in *.jpeg; do mv -- "$f" "${f%.jpeg}.jpg"; done'
  },
  {
    prompt: 'Sync my local dist folder to /var/www/app on 192.168.1.50 and delete removed files',
    command: 'rsync -avz --delete dist/ user@192.168.1.50:/var/www/app'
  },
  {
    prompt: "Create a backup copy of config.yaml with today's date appended",
    command: 'cp config.yaml "config.yaml.bak-$(date +%F)"'
  },

  // 3. Git & Version Control
  {
    prompt: 'Commit my local changes to a wip branch and push to origin',
    command: 'git checkout -b wip && git add -A && git commit -m "WIP" && git push -u origin wip'
  },
  {
    prompt: 'Commit my local changes to a wip branch and leave me on main',
    command: 'git checkout -b wip && git add -A && git commit -m "WIP" && git checkout main'
  },
  {
    prompt: 'Can we switch to the main branch and update to latest from origin?',
    command: 'git checkout main && git pull origin main'
  },
  {
    prompt: 'Undo my last commit but keep the changes staged',
    command: 'git reset --soft HEAD~1'
  },
  {
    prompt: 'Stash my current changes including untracked files, pull main, and re-apply my stash',
    command: 'git stash -u && git pull origin main && git stash pop'
  },
  {
    prompt: 'Delete all local branches that have already been merged into main',
    command: 'git branch --merged main | grep -v "^\\*\\|main" | xargs -n 1 git branch -d'
  },
  {
    prompt: "Update my last commit message to 'Fix typo in config' without changing the files",
    command: 'git commit --amend -m "Fix typo in config"'
  },
  {
    prompt: 'Show me a clean one-line graph of the last 15 commits',
    command: 'git log --oneline --graph --decorate -n 15'
  },
  {
    prompt: 'Discard all local uncommitted changes and untracked files',
    command: 'git reset --hard HEAD && git clean -fd'
  },
  {
    prompt: 'Fetch a remote branch called feature-login from origin and check it out locally',
    command: 'git fetch origin feature-login:feature-login && git checkout feature-login'
  },

  // 4. Process, Port & System Management
  {
    prompt: 'See what process is listening on port 8080',
    command: 'lsof -i :8080'
  },
  {
    prompt: 'Kill whatever process is running on port 3000',
    command: 'kill -9 $(lsof -t -i :3000)'
  },
  {
    prompt: 'Show the top 5 processes consuming the most memory',
    command: 'ps aux --sort=-%mem | head -n 6'
  },
  {
    prompt: 'Check how much disk space is left on all mounted drives in human-readable format',
    command: 'df -h'
  },
  {
    prompt: "Watch the end of /var/log/nginx/error.log in real time, filtering for '502'",
    command: 'tail -f /var/log/nginx/error.log | grep --line-buffered "502"'
  },
  {
    prompt: 'Run python train.py in the background so it keeps running if I close the terminal, and log output to train.log',
    command: 'nohup python train.py > train.log 2>&1 &'
  },
  {
    prompt: 'Give execution permissions to deploy.sh for the current user only',
    command: 'chmod u+x deploy.sh'
  },

  // 5. Networking, HTTP & SSH
  {
    prompt: 'Get my public IP address',
    command: 'curl -s https://ifconfig.me'
  },
  {
    prompt: 'Check the HTTP response headers and status code of https://example.com',
    command: 'curl -I https://example.com'
  },
  {
    prompt: 'Send a POST request to http://localhost:4000/api/users with JSON body {"name": "alice"}',
    command: 'curl -X POST http://localhost:4000/api/users -H "Content-Type: application/json" -d \'{"name": "alice"}\''
  },
  {
    prompt: 'Create an SSH tunnel forwarding local port 5432 to db.internal:5432 through bastion.example.com',
    command: 'ssh -L 5432:db.internal:5432 user@bastion.example.com -N'
  },
  {
    prompt: 'Test if port 443 is open on 10.0.0.12',
    command: 'nc -zv 10.0.0.12 443'
  },
  {
    prompt: 'Download https://example.com/file.iso and resume if it gets interrupted',
    command: 'curl -C - -O https://example.com/file.iso'
  },

  // 6. Text Processing & Data Extraction
  {
    prompt: 'Pretty print data.json and extract all the .id fields from the users array',
    command: "jq '.users[].id' data.json"
  },
  {
    prompt: 'Replace all occurrences of localhost with 127.0.0.1 in env.conf in-place',
    command: "sed -i 's/localhost/127.0.0.1/g' env.conf"
  },
  {
    prompt: 'Print the 2nd column of access.log (space-delimited), sort it, and count unique occurrences',
    command: "awk '{print $2}' access.log | sort | uniq -c | sort -nr"
  },
  {
    prompt: 'Remove duplicate lines from emails.txt and save to clean_emails.txt',
    command: 'sort -u emails.txt -o clean_emails.txt'
  },
  {
    prompt: 'Show me the difference between config.prod.json and config.staging.json side by side',
    command: 'diff -y config.prod.json config.staging.json'
  },
  {
    prompt: 'Convert input.csv from comma-separated to tab-separated',
    command: "tr ',' '\\t' < input.csv > output.tsv"
  },

  // 7. Docker & Containers
  {
    prompt: 'Stop and remove all running Docker containers',
    command: 'docker rm -f $(docker ps -aq)'
  },
  {
    prompt: 'Clean up all dangling Docker images, stopped containers, and unused networks',
    command: 'docker system prune -f'
  },
  {
    prompt: 'Open an interactive bash shell inside the running postgres-db container',
    command: 'docker exec -it postgres-db /bin/bash'
  },
  {
    prompt: 'Show the last 100 lines of logs for the api-server container and follow the output',
    command: 'docker logs --tail 100 -f api-server'
  },
  {
    prompt: 'Build a Docker image from the current directory tagged as myapp:v1',
    command: 'docker build -t myapp:v1 .'
  },
  {
    prompt: 'Run an ephemeral Ubuntu container that deletes itself when I exit',
    command: 'docker run --rm -it ubuntu /bin/bash'
  },

  // 8. Environment, Crypto & Dev Utilities
  {
    prompt: 'Generate a random 32-character base64 secret key',
    command: 'openssl rand -base64 32'
  },
  {
    prompt: 'Check when the SSL certificate for example.com expires',
    command: 'echo | openssl s_client -servername example.com -connect example.com:443 2>/dev/null | openssl x509 -noout -dates'
  },
  {
    prompt: 'Decode this base64 string SGVsbG8gd29ybGQ=',
    command: 'echo "SGVsbG8gd29ybGQ=" | base64 --decode'
  },
  {
    prompt: 'Spin up a quick local HTTP server in the current directory on port 9000',
    command: 'python3 -m http.server 9000'
  },
  {
    prompt: 'Check the SHA256 checksum of installer.dmg',
    command: 'shasum -a 256 installer.dmg'
  },
  {
    prompt: 'Print all environment variables related to AWS',
    command: 'env | grep -i "AWS"'
  },

  // 9. OS / Platform-Specific Quirks
  {
    prompt: "In-place find and replace 'foo' with 'bar' in file.txt",
    commands: {
      linux: "sed -i 's/foo/bar/g' file.txt",
      macos: "sed -i '' 's/foo/bar/g' file.txt"
    }
  },
  {
    prompt: 'Show what timestamp 1700000000 is in human-readable date',
    commands: {
      linux: 'date -d @1700000000',
      macos: 'date -r 1700000000'
    }
  },
  {
    prompt: 'Copy the contents of id_rsa.pub to my clipboard',
    commands: {
      linux: 'xclip -sel clip < ~/.ssh/id_rsa.pub',
      macos: 'pbcopy < ~/.ssh/id_rsa.pub'
    }
  },
  {
    prompt: 'List all listening TCP ports and the process names',
    commands: {
      linux: 'ss -tulpn',
      macos: 'lsof -iTCP -sTCP:LISTEN -P -n'
    }
  }
]

export function normalizeCommand(cmd: string): string {
  return cmd
    .trim()
    .replace(/^[$#]\s*/, '')
    .replace(/["']/g, '')
    .replace(/\s+/g, ' ')
    .toLowerCase()
}

export function tokenizeCommand(cmd: string): string[] {
  return normalizeCommand(cmd)
    .split(/[\s|&;()><]+/)
    .map(t => t.replace(/^[-]+/, ''))
    .filter(Boolean)
}

export function levenshteinDistance(a: string, b: string): number {
  const m = a.length
  const n = b.length
  const d: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0))

  for (let i = 0; i <= m; i++) d[i][0] = i
  for (let j = 0; j <= n; j++) d[0][j] = j

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      d[i][j] = Math.min(
        d[i - 1][j] + 1,
        d[i][j - 1] + 1,
        d[i - 1][j - 1] + cost
      )
    }
  }

  return d[m][n]
}

export function isSingleCommandSimilar(actual: string, expected: string): { isSimilar: boolean, score: number } {
  const normActual = normalizeCommand(actual)
  const normExpected = normalizeCommand(expected)

  if (!normActual) {
    return { isSimilar: false, score: 0 }
  }

  if (normActual === normExpected) {
    return { isSimilar: true, score: 1.0 }
  }

  const tokensActual = tokenizeCommand(actual)
  const tokensExpected = tokenizeCommand(expected)

  const actualSet = new Set(tokensActual)
  const expectedSet = new Set(tokensExpected)

  let matches = 0
  for (const token of expectedSet) {
    if (actualSet.has(token)) {
      matches++
    }
  }

  const jaccard = (actualSet.size + expectedSet.size - matches) === 0
    ? 0
    : matches / (actualSet.size + expectedSet.size - matches)

  const overlap = expectedSet.size === 0 ? 0 : matches / expectedSet.size

  const maxLen = Math.max(normActual.length, normExpected.length, 1)
  const levRatio = 1 - (levenshteinDistance(normActual, normExpected) / maxLen)

  const primaryExpected = tokensExpected[0] || ''
  const hasPrimary = actualSet.has(primaryExpected)

  const score = Math.max(
    jaccard,
    overlap * (hasPrimary ? 0.9 : 0.6),
    levRatio
  )

  const isSimilar = score >= 0.45 || (hasPrimary && overlap >= 0.4)

  return { isSimilar, score }
}

export function isSimilarCommand(
  actual: string,
  testCase: ShellTestCase
): { isSimilar: boolean, score: number, matchedExpected: string } {
  const candidates: string[] = []

  if (testCase.command) {
    candidates.push(testCase.command)
  }

  if (testCase.commands) {
    const isDarwin = process.platform === 'darwin'
    const primary = isDarwin ? testCase.commands.macos : testCase.commands.linux
    const secondary = isDarwin ? testCase.commands.linux : testCase.commands.macos

    if (primary) candidates.push(primary)
    if (secondary) candidates.push(secondary)
  }

  let bestResult = { isSimilar: false, score: 0, matchedExpected: candidates[0] || '' }

  for (const candidate of candidates) {
    const res = isSingleCommandSimilar(actual, candidate)
    if (res.score > bestResult.score) {
      bestResult = {
        isSimilar: res.isSimilar,
        score: res.score,
        matchedExpected: candidate
      }
    }
  }

  return bestResult
}

export async function askBrainForCommand(brain: Brain, prompt: string, timeoutMs = 15000): Promise<string> {
  const queryPromise = (async () => {
    let command = ''
    let content = ''

    for await (const res of brain.think(prompt)) {
      if (res.type === 'command') {
        command = res.value
      } else if (res.type === 'content') {
        content += res.value
      }
    }

    if (!command && content) {
      const md = content.match(/```(?:bash|sh|shell)?\s*\n([\s\S]*?)\n```/)
      if (md) {
        command = md[1].trim()
      }
    }

    return command.trim()
  })()

  let timer: NodeJS.Timeout
  const timeoutPromise = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve(''), timeoutMs)
  })

  try {
    return await Promise.race([queryPromise, timeoutPromise])
  } finally {
    clearTimeout(timer!)
  }
}

describe('isSimilarCommand helper unit tests', () => {
  it('correctly matches exact commands', () => {
    const res = isSingleCommandSimilar('find /var/log -type f -size +100M', 'find /var/log -type f -size +100M')
    expect(res.isSimilar).toBe(true)
    expect(res.score).toBe(1.0)
  })

  it('correctly matches normalized commands with quotes and spaces differences', () => {
    const actual = "grep -rn --include='*.ts' --exclude-dir='node_modules' 'TODO' ."
    const expected = 'grep -rn --include="*.ts" --exclude-dir="node_modules" "TODO" .'
    const res = isSingleCommandSimilar(actual, expected)
    expect(res.isSimilar).toBe(true)
    expect(res.score).toBe(1.0)
  })

  it('recognizes similar command variations with the same primary utility', () => {
    const actual = 'du -h --max-depth=1 | sort -hr | head -n 10'
    const expected = 'du -ah . | sort -rh | head -n 10'
    const res = isSingleCommandSimilar(actual, expected)
    expect(res.isSimilar).toBe(true)
    expect(res.score).toBeGreaterThan(0.5)
  })

  it('rejects completely unrelated commands', () => {
    const actual = 'echo hello'
    const expected = 'find /var/log -type f -size +100M'
    const res = isSingleCommandSimilar(actual, expected)
    expect(res.isSimilar).toBe(false)
  })

  it('supports platform-specific command candidates', () => {
    const tc: ShellTestCase = {
      prompt: 'List all listening TCP ports and the process names',
      commands: {
        linux: 'ss -tulpn',
        macos: 'lsof -iTCP -sTCP:LISTEN -P -n'
      }
    }
    const resLinux = isSimilarCommand('ss -tulpn', tc)
    expect(resLinux.isSimilar).toBe(true)

    const resMac = isSimilarCommand('lsof -iTCP -sTCP:LISTEN -P -n', tc)
    expect(resMac.isSimilar).toBe(true)
  })
})

describe('Basic shell tasks command generation', () => {
  let brain: Brain
  let tmpDir: string

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hal-shell-tasks-'))
    setHalDir(tmpDir)
    brain = new Brain({
      autonomous: false,
      interaction: new NoopInteractionHandler()
    })
    await brain.init()
  })

  afterAll(() => {
    brain.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  for (const tc of testCases) {
    it(tc.prompt, async () => {
      if (isMockLLM()) {
        const expectedCmd = tc.command || (process.platform === 'darwin' ? tc.commands?.macos : tc.commands?.linux) || ''
        vi.spyOn(brain, 'think').mockImplementation(async function* () {
          yield { type: 'command', value: expectedCmd }
        })
      }
      const actualCommand = await askBrainForCommand(brain, tc.prompt)
      const similarity = isSimilarCommand(actualCommand, tc)

      expect(
        similarity.isSimilar,
        `Prompt: "${tc.prompt}"\nExpected: "${similarity.matchedExpected}"\nActual:   "${actualCommand || '(no command generated)'}"\nSimilarity score: ${similarity.score.toFixed(2)}`
      ).toBe(true)
    }, 30000)
  }
})
