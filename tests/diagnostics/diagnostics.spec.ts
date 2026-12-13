import {
  test,
  expect,
  describe
} from 'vitest'

import {
  analyzeCommandFailure,
  extractLastOutputLines
} from '../../src/diagnostics'

describe('analyzeCommandFailure', () => {
  test('extractLastOutputLines extracts the trailing non-empty lines', () => {
    const output = 'line 1\n\nline 2\r\nline 3\nline 4\n'
    const last2 = extractLastOutputLines(output, 2)
    expect(last2).toEqual(['line 3', 'line 4'])
    expect(extractLastOutputLines('')).toEqual([])
  })

  test('classifies command not found as bad_command with typo suggestion if available', () => {
    const analysis = analyzeCommandFailure('fnid /tmp', 'bash: fnid: command not found', 127)
    expect(analysis.category).toBe('bad_command')
    expect(analysis.reason).toBe('command_not_found')
    expect(analysis.suggestedCommand).toBe('find /tmp')
  })

  test('classifies command not found without typo as bad_command', () => {
    const analysis = analyzeCommandFailure('completelyunknown12345678', 'zsh: command not found: completelyunknown12345678', 127)
    expect(analysis.category).toBe('bad_command')
    expect(analysis.reason).toBe('command_not_found')
    expect(analysis.suggestedCommand).toBeUndefined()
  })

  test('classifies subcommand typos as bad_command', () => {
    const analysis = analyzeCommandFailure('git comit -m "test"', 'git: \'comit\' is not a git command. See \'git --help\'.', 1)
    expect(analysis.category).toBe('bad_command')
    expect(analysis.reason).toBe('command_typo')
    expect(analysis.suggestedCommand).toBe('git commit -m "test"')
  })

  test('classifies invalid options or syntax errors as bad_command', () => {
    const analysis = analyzeCommandFailure('ls --unknown-flag-xyz', 'ls: unrecognized option \'--unknown-flag-xyz\'\nTry \'ls --help\' for more information.', 2)
    expect(analysis.category).toBe('bad_command')
    expect(analysis.reason).toBe('syntax_error')
  })

  test('classifies permission denied as bad_execution and suggests sudo', () => {
    const analysis = analyzeCommandFailure(
      'find /tmp',
      '/tmp\nfind: ‘/tmp/systemd-private-123’: Permission denied',
      1
    )
    expect(analysis.category).toBe('bad_execution')
    expect(analysis.reason).toBe('permission_denied')
    expect(analysis.suggestedCommand).toBe('sudo find /tmp')
  })

  test('does not double prefix sudo if command already has sudo', () => {
    const analysis = analyzeCommandFailure(
      'sudo cat /etc/shadow',
      'sudo: /etc/shadow: Permission denied',
      1
    )
    expect(analysis.category).toBe('bad_execution')
    expect(analysis.reason).toBe('permission_denied')
    expect(analysis.suggestedCommand).toBeUndefined()
  })

  test('classifies exit code 126 as bad_execution permission error', () => {
    const analysis = analyzeCommandFailure(
      './script.sh',
      'bash: ./script.sh: Permission denied',
      126
    )
    expect(analysis.category).toBe('bad_execution')
    expect(analysis.reason).toBe('permission_denied')
  })

  test('classifies address already in use as bad_execution', () => {
    const analysis = analyzeCommandFailure(
      'node server.js',
      'Error: listen EADDRINUSE: address already in use :::3000\n    at Server.setupListenHandle [as _listen2]',
      1
    )
    expect(analysis.category).toBe('bad_execution')
    expect(analysis.reason).toBe('port_in_use')
    expect(analysis.description).toBe('Port or address already in use')
  })

  test('classifies runtime file not found as bad_execution', () => {
    const analysis = analyzeCommandFailure(
      'cat /var/log/missing.log',
      'cat: /var/log/missing.log: No such file or directory',
      1
    )
    expect(analysis.category).toBe('bad_execution')
    expect(analysis.reason).toBe('file_not_found')
    expect(analysis.description).toBe('File or directory not found')
  })

  test('classifies out of memory / exit code 137 as bad_execution', () => {
    const analysis = analyzeCommandFailure('python train.py', 'Killed', 137)
    expect(analysis.category).toBe('bad_execution')
    expect(analysis.reason).toBe('out_of_memory')
  })

  test('classifies segmentation fault / exit code 139 as bad_execution', () => {
    const analysis = analyzeCommandFailure('./binary', 'Segmentation fault (core dumped)', 139)
    expect(analysis.category).toBe('bad_execution')
    expect(analysis.reason).toBe('segfault')
  })

  test('classifies connection refused as bad_execution', () => {
    const analysis = analyzeCommandFailure(
      'curl http://localhost:8080/api',
      'curl: (7) Failed to connect to localhost port 8080: Connection refused',
      7
    )
    expect(analysis.category).toBe('bad_execution')
    expect(analysis.reason).toBe('network_error')
  })

  test('classifies disk full as bad_execution', () => {
    const analysis = analyzeCommandFailure(
      'cp file.iso /mnt/backup',
      'cp: error writing \'/mnt/backup/file.iso\': No space left on device',
      1
    )
    expect(analysis.category).toBe('bad_execution')
    expect(analysis.reason).toBe('disk_full')
  })

  test('classifies package / dependency missing as bad_execution', () => {
    const analysis = analyzeCommandFailure(
      'python -m app',
      'Traceback (most recent call last):\n  File "app.py", line 1\nModuleNotFoundError: No module named \'requests\'',
      1
    )
    expect(analysis.category).toBe('bad_execution')
    expect(analysis.reason).toBe('missing_dependency')
  })

  test('classifies git repository state errors as bad_execution', () => {
    const analysis = analyzeCommandFailure(
      'git status',
      'fatal: not a git repository (or any of the parent directories): .git',
      128
    )
    expect(analysis.category).toBe('bad_execution')
    expect(analysis.reason).toBe('repo_state_error')
  })

  test('classifies valid executable failing with generic error as bad_execution fallback', () => {
    const analysis = analyzeCommandFailure('git pull', 'error: failed with some unknown internal error', 1)
    expect(analysis.category).toBe('bad_execution')
    expect(analysis.reason).toBe('execution_failure')
  })
})
