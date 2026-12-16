import {
  test,
  expect,
  beforeEach
} from 'vitest'

import {
  damerauLevenshteinDistance,
  findCommandTypoCorrection,
  clearCommandCache
} from '../../src/diagnostics/typos'

beforeEach(() => {
  clearCommandCache()
})

test('damerauLevenshteinDistance calculates transposition, insertion, deletion, and substitution', () => {
  // Exact match
  expect(damerauLevenshteinDistance('git', 'git')).toBe(0)

  // Transpositions (distance 1)
  expect(damerauLevenshteinDistance('gti', 'git')).toBe(1)
  expect(damerauLevenshteinDistance('fnid', 'find')).toBe(1)
  expect(damerauLevenshteinDistance('sl', 'ls')).toBe(1)
  expect(damerauLevenshteinDistance('dc', 'cd')).toBe(1)
  expect(damerauLevenshteinDistance('vmi', 'vim')).toBe(1)
  expect(damerauLevenshteinDistance('pyhton', 'python')).toBe(1)

  // Insertion / deletion (distance 1)
  expect(damerauLevenshteinDistance('cpat', 'cat')).toBe(1)
  expect(damerauLevenshteinDistance('ct', 'cat')).toBe(1)

  // Substitution (distance 1)
  expect(damerauLevenshteinDistance('gut', 'git')).toBe(1)
})

test('findCommandTypoCorrection fixes misspelled command names', () => {
  // gti status -> git status
  const gtiFix = findCommandTypoCorrection('gti status', 'zsh: command not found: gti', 127)
  expect(gtiFix).not.toBeNull()
  expect(gtiFix?.corrected).toBe('git status')
  expect(gtiFix?.label).toBe('git status')

  // fnid . -name "*.ts" -> find . -name "*.ts"
  const fnidFix = findCommandTypoCorrection('fnid . -name "*.ts"', 'bash: fnid: command not found', 127)
  expect(fnidFix).not.toBeNull()
  expect(fnidFix?.corrected).toBe('find . -name "*.ts"')

  // sl -> ls
  const slFix = findCommandTypoCorrection('sl -la', 'zsh: command not found: sl', 127)
  expect(slFix).not.toBeNull()
  expect(slFix?.corrected).toBe('ls -la')

  // dc /tmp -> cd /tmp
  const dcFix = findCommandTypoCorrection('dc /tmp', 'zsh: command not found: dc', 127)
  expect(dcFix).not.toBeNull()
  expect(dcFix?.corrected).toBe('cd /tmp')

  // pyhton script.py -> python script.py
  const pyFix = findCommandTypoCorrection('pyhton script.py', 'bash: pyhton: command not found', 127)
  expect(pyFix).not.toBeNull()
  expect(pyFix?.corrected).toBe('python script.py')

  // dockre ps -> docker ps
  const docFix = findCommandTypoCorrection('dockre ps', 'command not found: dockre', 127)
  expect(docFix).not.toBeNull()
  expect(docFix?.corrected).toBe('docker ps')
})

test('findCommandTypoCorrection preserves prefixes like sudo and environment variables', () => {
  const sudoGti = findCommandTypoCorrection('sudo gti status', 'sudo: gti: command not found', 1)
  expect(sudoGti).not.toBeNull()
  expect(sudoGti?.corrected).toBe('sudo git status')

  const envGti = findCommandTypoCorrection('NODE_ENV=production gti push', 'command not found: gti', 127)
  expect(envGti).not.toBeNull()
  expect(envGti?.corrected).toBe('NODE_ENV=production git push')
})

test('findCommandTypoCorrection fixes misspelled subcommands', () => {
  // git comit -> git commit
  const gitComit = findCommandTypoCorrection(
    'git comit -m "fix"',
    'git: \'comit\' is not a git command. See \'git --help\'.\n\nThe most similar command is\n\tcommit',
    1
  )
  expect(gitComit).not.toBeNull()
  expect(gitComit?.corrected).toBe('git commit -m "fix"')

  // git brnach -> git branch (without output suggestion)
  const gitBrnach = findCommandTypoCorrection('git brnach', '', 1)
  expect(gitBrnach).not.toBeNull()
  expect(gitBrnach?.corrected).toBe('git branch')

  // npm intsall -> npm install
  const npmInstall = findCommandTypoCorrection('npm intsall lodash', 'npm ERR! Unknown command: "intsall"\n\nDid you mean this?\n    npm install', 1)
  expect(npmInstall).not.toBeNull()
  expect(npmInstall?.corrected).toBe('npm install lodash')
})

test('findCommandTypoCorrection ignores valid commands that fail for runtime reasons', () => {
  // cat /missing_file failed because file does not exist, not because cat is a typo
  const validCat = findCommandTypoCorrection('cat /missing_file', 'cat: /missing_file: No such file or directory', 1)
  expect(validCat).toBeNull()

  // git push failed because rejected
  const validGit = findCommandTypoCorrection('git push origin main', 'error: failed to push some refs', 1)
  expect(validGit).toBeNull()

  // Relative or absolute script paths
  const scriptPath = findCommandTypoCorrection('./nonexistent.sh', 'bash: ./nonexistent.sh: No such file or directory', 127)
  expect(scriptPath).toBeNull()

  // Empty or whitespace-only inputs
  expect(findCommandTypoCorrection('')).toBeNull()
  expect(findCommandTypoCorrection('   ')).toBeNull()

  // Non-typo command exceeding maximum edit distance
  expect(findCommandTypoCorrection('completelyunrecognizedcommandxyz', '', 127)).toBeNull()
})

test('findCommandTypoCorrection handles zsh correct suggestions', () => {
  const zshFix = findCommandTypoCorrection(
    'gti status',
    "zsh: correct 'gti' to 'git' [nyae]?",
    127
  )
  expect(zshFix).not.toBeNull()
  expect(zshFix?.corrected).toBe('git status')
})

test('findCommandTypoCorrection handles shell suggestion messages and custom tools', () => {
  // zsh: correct 'gti' to 'git' [nyae]?
  const zshFix = findCommandTypoCorrection('gti branch', 'zsh: correct \'gti\' to \'git\' [nyae]?', 1)
  expect(zshFix).not.toBeNull()
  expect(zshFix?.corrected).toBe('git branch')

  // Subcommand with Did you mean
  const subFix = findCommandTypoCorrection(
    'git brnach',
    'git: \'brnach\' is not a git command. Did you mean this?\n  branch',
    1
  )
  expect(subFix).not.toBeNull()
  expect(subFix?.corrected).toBe('git branch')
})
