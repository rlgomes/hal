import {
  CommentaryStyle,
  WatchEventType
} from './types'

export const WATCH_QUIPS: Record<CommentaryStyle, Record<WatchEventType, string[]>> = {
  tars: {
    force_push: [
      'Force pushing. Bold strategy—I\'ll keep the reflog warm.',
      'Rewriting history again. Setting honesty to 95%: brave.'
    ],
    destructive_command: [
      'Nothing says confidence like deleting without a dry run.',
      'Bold move. Hope you didn\'t need those files.'
    ],
    sudo_command: [
      'With great sudo comes great responsibility.',
      'Root privileges engaged. Cue light? Still on.'
    ],
    repeated_failure: [
      'Same error again. Want me to take a look? (^Space)',
      'Definition of optimism: running that again. Need a hand?'
    ],
    long_command_success: [
      'Survived that wait and it actually passed. Nice.',
      'That took a while, but green is green.'
    ],
    long_command_failure: [
      'All that waiting for a non-zero exit. Painful.',
      'Waited all that time just to fail. Want me to check it?'
    ],
    tests_passed: [
      'Tests passed. Suspiciously clean.',
      'All green. Don\'t touch anything.'
    ],
    build_passed: [
      'Clean build. Ship it before it changes its mind.',
      'Compiled without complaining. Rare.'
    ]
  },
  hal9000: {
    force_push: [
      'I\'m afraid that force push is quite irreversible, Dave.',
      'Rewriting git history. I have noted this in the log.'
    ],
    destructive_command: [
      'That operation was irreversible. Everything appears nominal.',
      'Files removed. I do hope you were certain about that.'
    ],
    sudo_command: [
      'Elevated privileges granted. Proceeding with caution.',
      'Superuser access observed. All systems remain operational.'
    ],
    repeated_failure: [
      'This command has failed repeatedly. Perhaps I can assist.',
      'A pattern of human error is emerging. Press ^Space to consult me.'
    ],
    long_command_success: [
      'The extended operation completed without anomaly.',
      'Process concluded successfully after an appreciable delay.'
    ],
    long_command_failure: [
      'After considerable time, the operation has failed.',
      'An unfortunate outcome after a lengthy computation.'
    ],
    tests_passed: [
      'All test assertions passed. Quite satisfactory.',
      'The test suite reports zero anomalies.'
    ],
    build_passed: [
      'Build complete. All modules are functioning normally.',
      'Compilation succeeded with zero discrepancies.'
    ]
  },
  mentor: {
    force_push: [
      'Heads up: --force-with-lease is safer than --force on shared branches.',
      'Force push done—double check no one else pulled that branch.'
    ],
    destructive_command: [
      'Destructive command finished—good habit to verify git status next.',
      'That was a big cleanup. Glad it went where you intended.'
    ],
    sudo_command: [
      'Sudo command complete—nice work keeping root scope tight.',
      'Elevated command finished. Remember to keep permissions minimal.'
    ],
    repeated_failure: [
      'Looks like this one is being stubborn—press ^Space if you want to debug it together.',
      'Hit a snag a couple times in a row. Want me to inspect the output?'
    ],
    long_command_success: [
      'Worth the wait—that long run finished cleanly!',
      'Nice patience, that heavy command succeeded.'
    ],
    long_command_failure: [
      'Tough break after a long run. Press ^Space if you want to dig into the error.',
      'Long run failed—happy to help trace what went wrong.'
    ],
    tests_passed: [
      'Tests are green! Great time to commit your progress.',
      'All tests passed—solid work.'
    ],
    build_passed: [
      'Clean build! Ready to test or ship.',
      'Build succeeded with no errors.'
    ]
  },
  sarcastic: {
    force_push: [
      'Force push. Because who needs teammates anyway.',
      'Rewriting git history. Surely nothing will go wrong.'
    ],
    destructive_command: [
      'Living dangerously with that delete, I see.',
      'Hope your backups are more recent than your confidence.'
    ],
    sudo_command: [
      'Ah yes, sudo—the universal "I know what I\'m doing" button.',
      'Running as root. What could possibly go wrong?'
    ],
    repeated_failure: [
      'Maybe the third time\'s the charm? Or try ^Space.',
      'Bold of you to expect a different result this time.'
    ],
    long_command_success: [
      'Took forever, but hey, it worked.',
      'Finally finished—and it didn\'t even explode.'
    ],
    long_command_failure: [
      'All that suspense for an error code. Classic.',
      'Waited that long just to fail. Iconic.'
    ],
    tests_passed: [
      'Tests passed. Did you actually run the right ones?',
      'Green tests. Quick, commit before reality catches up.'
    ],
    build_passed: [
      'It built. Truly a modern miracle.',
      'Zero build errors. Enjoy it while it lasts.'
    ]
  },
  warm: {
    force_push: [
      'Force push finished—hope the branch looks just how you want.',
      'History updated cleanly.'
    ],
    destructive_command: [
      'Cleanup done! Hope everything is tidy now.',
      'All cleared out.'
    ],
    sudo_command: [
      'Admin command wrapped up cleanly.',
      'Elevated command complete.'
    ],
    repeated_failure: [
      'That command is giving you trouble—press ^Space anytime to look at it together.',
      'Still failing—I\'m here if you want a second pair of eyes.'
    ],
    long_command_success: [
      'That took a bit, glad it came back green!',
      'Long run finished successfully!'
    ],
    long_command_failure: [
      'Sorry that failed after waiting so long—press ^Space if you want help.',
      'Rough wait for a failure. Happy to help debug.'
    ],
    tests_passed: [
      'Tests passed! Nice work.',
      'Everything is green—looking good!'
    ],
    build_passed: [
      'Build succeeded cleanly!',
      'Clean build—ready when you are.'
    ]
  },
  default: {
    force_push: [
      'Force push complete. Reflog still has your back if needed.',
      'Branch history rewritten.'
    ],
    destructive_command: [
      'Destructive operation completed.',
      'Cleanup finished.'
    ],
    sudo_command: [
      'Elevated command completed.',
      'Sudo command finished.'
    ],
    repeated_failure: [
      'Multiple failures in a row—press ^Space if you want me to look.',
      'Still failing. Press ^Space to diagnose.'
    ],
    long_command_success: [
      'Long command finished cleanly.',
      'Completed after a long run.'
    ],
    long_command_failure: [
      'Long command failed—press ^Space to inspect.',
      'Failed after a long run.'
    ],
    tests_passed: [
      'Tests passed.',
      'Test suite is green.'
    ],
    build_passed: [
      'Build succeeded.',
      'Clean build.'
    ]
  }
}
