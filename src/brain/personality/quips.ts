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
    ],
    git_commit: [
      'Committed. Another chapter in git history.',
      'Snapshot locked in. Clean commit.'
    ],
    git_push: [
      'Pushed to remote. No take-backs now.',
      'Code is in orbit. Nice push.'
    ],
    git_merge_rebase: [
      'Branches reconciled with zero drama.',
      'Clean merge. Git gods are pleased.'
    ],
    package_install: [
      'Dependencies installed. Node_modules grew another zip code.',
      'New packages aboard. Everything still fits.'
    ],
    container_action: [
      'Container maneuver complete. All pods nominal.',
      'Docker did its thing. Smooth sailing.'
    ],
    repeated_command: [
      'You\'ve run that a few times—want me to save it as a recipe? (^Space)',
      'Seeing déjà vu here. Hit ^Space to turn that into a recipe.'
    ],
    repeated_workflow: [
      'Same multi-step dance again—^Space to automate it as a recipe.',
      'I can run that whole sequence for you as a recipe. (^Space)'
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
    ],
    git_commit: [
      'Commit recorded in the repository log.',
      'Changeset preserved. Proceeding nominally.'
    ],
    git_push: [
      'Transmission to remote repository complete.',
      'Remote branch updated without incident.'
    ],
    git_merge_rebase: [
      'Branch histories unified without conflict.',
      'Repository integration complete.'
    ],
    package_install: [
      'External packages integrated into the environment.',
      'Dependency installation concluded.'
    ],
    container_action: [
      'Container subsystem command executed.',
      'Virtualization operation complete.'
    ],
    repeated_command: [
      'I notice you repeating that command. I can store it as a recipe (^Space).',
      'Repetitive execution detected. Consult me (^Space) to automate it.'
    ],
    repeated_workflow: [
      'You have repeated this sequence. Shall I save it as a recipe? (^Space)',
      'A recurring workflow is evident. Press ^Space to automate it.'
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
    ],
    git_commit: [
      'Nice commit—clean, focused checkpoints pay off later.',
      'Changes committed cleanly.'
    ],
    git_push: [
      'Pushed cleanly! Good time to check CI.',
      'Remote is up to date.'
    ],
    git_merge_rebase: [
      'Clean branch integration—nice work.',
      'History merged/rebased without a hitch.'
    ],
    package_install: [
      'Packages installed cleanly.',
      'Dependencies updated—good to test next.'
    ],
    container_action: [
      'Container command finished cleanly.',
      'Container state updated.'
    ],
    repeated_command: [
      'Run that a few times now—press ^Space to save it as a Hal recipe!',
      'Tip: we can turn that repeated command into a recipe (^Space).'
    ],
    repeated_workflow: [
      'Repeated that same workflow—press ^Space to automate it as a recipe.',
      'Tip: save that multi-step sequence as a recipe with ^Space!'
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
    ],
    git_commit: [
      'Committed. Future you will judge that commit message.',
      'In git we trust. Committed.'
    ],
    git_push: [
      'Pushed. Let\'s see what CI thinks of that.',
      'Shipped to remote. Fingers crossed.'
    ],
    git_merge_rebase: [
      'Merged without conflicts? Who are you and what did you do with git?',
      'Rebased cleanly. Show-off.'
    ],
    package_install: [
      'More dependencies. What\'s another few hundred megabytes?',
      'Installed. Surely none of those have CVEs.'
    ],
    container_action: [
      'Container wrangled. Still works on your machine.',
      'Containers behaved—for once.'
    ],
    repeated_command: [
      'Still typing that manually? ^Space to make it a recipe.',
      'Your keyboard called—it wants a recipe for that. (^Space)'
    ],
    repeated_workflow: [
      'Same 2-3 commands again. ^Space and I\'ll automate that for you.',
      'You know I do recipes, right? ^Space to automate that sequence.'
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
    ],
    git_commit: [
      'Committed cleanly! Nice progress.',
      'Changes saved to git!'
    ],
    git_push: [
      'Pushed cleanly to remote!',
      'All pushed up—nice work!'
    ],
    git_merge_rebase: [
      'Merged cleanly—smooth sailing!',
      'Branch updated without any conflicts!'
    ],
    package_install: [
      'Packages installed cleanly!',
      'Dependencies are all set.'
    ],
    container_action: [
      'Container update finished cleanly!',
      'Container command wrapped up nicely.'
    ],
    repeated_command: [
      'I noticed you running that often—press ^Space if you want to save a recipe!',
      'Happy to automate that repeated command as a recipe (^Space).'
    ],
    repeated_workflow: [
      'You\'ve run that sequence a couple times—want to save it as a recipe? (^Space)',
      'I can automate that workflow for you as a recipe—just hit ^Space!'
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
    ],
    git_commit: [
      'Changes committed.',
      'Git commit complete.'
    ],
    git_push: [
      'Pushed to remote.',
      'Git push complete.'
    ],
    git_merge_rebase: [
      'Branch merge/rebase complete.',
      'Git history updated.'
    ],
    package_install: [
      'Packages installed.',
      'Dependency install complete.'
    ],
    container_action: [
      'Container command complete.',
      'Container operation finished.'
    ],
    repeated_command: [
      'Repeated command detected—press ^Space to save it as a recipe.',
      'Tip: press ^Space to automate that repeated command as a recipe.'
    ],
    repeated_workflow: [
      'Repeated workflow detected—press ^Space to save it as a recipe.',
      'Tip: press ^Space to automate this sequence as a recipe or routine.'
    ]
  }
}
