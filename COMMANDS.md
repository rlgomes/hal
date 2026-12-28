# Command Reference

Almost every CLI capability is also available directly from the Hal chat prompt in natural language (for example, `"push this session"`, `"list remote sessions"`, `"set status_bar_position to bottom"`, or `"allow git status"`).

## Shell & One-Shot Prompts

| Command | Description |
|---|---|
| `hal` | Start an interactive Hal shell session |
| `hal "<prompt>"` | Run a one-shot LLM prompt (also accepts piped stdin) |
| `hal -c, --config <dir>` | Use an alternate config directory (default: `~/.hal`) |
| `hal -m, --model <provider/model>` | Override the configured model for this run |
| `hal -r, --restore` | Restore the most recently saved session |
| `hal --session <id>` | Start or restore a named persistent session |
| `hal --daemon [--no-attach] [--json]` | Run a persistent background daemon (optionally without attaching, or outputting JSON) |
| `hal --daemon --host <target> [--session <id>]` | Start or restore a daemon on a remote SSH host |
| `hal --show-thinking` | Display model reasoning/think tags |
| `hal -d, --debug` | Print debug information including loaded config |
| `hal init` | Initialize `~/.hal` with default config and skills |
| `hal notify "<message>" [-c, --color <color>] [-d, --duration <sec>] [--clear]` | Display or clear a temporary banner in the active Hal status bar |

## In-Shell Slash Commands

| Command | Description |
|---|---|
| `/help` | Show available slash commands and help |
| `/shortcuts` | Show configured keyboard shortcuts |
| `/info` (alias: `/version`) | Open build info dialog (version, commit, build time, Node, platform) |
| `/update [check\|<tag>]` | Check for and install updates from GitHub Releases (or a specific tag) |
| `/config [show\|sync\|get <key>\|set <key> <value>\|unset <key>]` | View, sync, or update Hal configuration |
| `/allow [command\|list\|remove <cmd>]` | Manage auto-run allowed commands |
| `/block [command\|list\|remove <cmd>]` | Manage blocked commands |
| `/history [clear [--all\|--older-than <days>\|--before <date>]]` | View or prune command history |
| `/messages [-n <count>] [-k <kind>] [clear [--older-than <hours>]]` | View or clear logged Hal status-bar messages and state changes |
| `/notify [-c <color>] [-d <sec>] <message>` / `/notify clear` | Display or clear a temporary banner in the Hal status bar |
| `/remotes` | List named SSH host profiles from `~/.hal/config.yaml` |
| `/recipes [list\|add\|remove\|auto-run\|run\|logs]` (alias: `/recipe`) | Manage and run saved command recipes |
| `/sessions [list\|remote\|info\|push\|pull\|rename\|delete\|purge\|store]` (alias: `/session`) | Manage local and remote Hal sessions |
| `/security [status\|sign\|cve\|watch]` | Inspect security services, run CVE/watch checks, and verify policy signatures |
| `/sign` | Verify security signatures, view changes, and re-sign pending policy updates |
| `/personality [preset\|trait <0-100>\|commentary <off\|subtle\|active>\|prompt <text>]` (alias: `/mood`) | View or update Hal's personality calibration |
| `/tab <new\|close\|next\|previous\|1-9\|move <1-9\|left\|right> [steps]\|split [n1 n2]\|vsplit [n1 n2]\|split switch\|unsplit>` | Manage and split shell tabs |
| `/position [top\|bottom]` | Move the status bar and tabs to the top or bottom (toggles when omitted) |
| `/clear` | Clear the chat window history |
| `/reload` | Reload Hal while preserving the current session |
| `/exit` | Exit the Hal shell (saves the session for restore) |

## Sessions & Listing

| Command | Description |
|---|---|
| `hal attach [target] [id]` / `hal attach --host <target> [id]` | Attach to a running local or remote session (`Ctrl+]` detaches) |
| `hal remotes` | List named SSH host profiles from `~/.hal/config.yaml` |
| `hal sessions [-H, --host <target>] [--json]` (alias: `session`) | List locally saved sessions (or sessions on a remote SSH host) |
| `hal sessions info [id] [-r, --remote] [--json]` | Show detailed metadata (cwd, tabs, running commands, timestamps) for a local or remote session |
| `hal sessions purge [-d, --days <n>] [-a, --all] [-n, --dry-run] [-r, --remote]` (aliases: `prune`, `clean`) | Purge older inactive saved local sessions (or remote sessions with `-r, --remote`) |

## Remote Session Store (Encrypted with `age` + SSH Keys)

Back up and sync saved sessions across machines using a private Git repository over SSH. Sessions are always archived and encrypted with your SSH public key (`sessions/<id>/session.tar.gz.age`) using the standard [`age`](https://github.com/FiloSottile/age) CLI, and decrypted with your matching SSH private key.

```bash
brew install age
hal sessions store set git@github.com:you/hal-sessions.git
```

| Command | Description |
|---|---|
| `hal sessions store [show]` | Show the currently configured remote session store |
| `hal sessions store set <url>` | Configure a remote store (`--type git`, `--branch main`, `--path <dir>`, `--identity-file <file>`, `--public-key <file>`, repeatable `--ssh-option <opt>`) |
| `hal sessions store unset` (aliases: `clear`, `remove`) | Remove the remote session store configuration |
| `hal sessions remote [--json]` (alias: `remote-ls`) | List sessions stored in the remote repository (decrypts metadata) |
| `hal sessions push [id]` | Encrypt and push a saved local session (defaults to active `HAL_SESSION_ID`) |
| `hal sessions pull <id> [-f, --force]` | Pull and decrypt a remote session locally (`--force` overwrites existing) |
| `hal sessions rename <old-id> <new-id> [-r, --remote]` (alias: `mv`) | Rename a saved local session (or a remote session with `-r, --remote`) |
| `hal sessions delete <id> [--local]` (alias: `rm`) | Delete a session from the remote store (or locally with `-l, --local`) |

Because Hal uses the standard `age` format, any session can also be recovered outside Hal:

```bash
age -d -i ~/.ssh/id_ed25519 sessions/<id>/session.tar.gz.age | tar -xzf -
```

> **Note:** Key lookup defaults to `~/.ssh/id_ed25519(.pub)` or `~/.ssh/id_rsa(.pub)` unless `--identity-file` / `--public-key` is configured. Both `git@github.com:you/repo.git` and `ssh://git@github.com/you/repo.git` (or `git+ssh://...`) URLs are accepted—do not mix `ssh://` with `:owner/repo`.

## Configuration, Permissions & Security

| Command | Description |
|---|---|
| `hal config show` | Show effective configuration (defaults merged with user overrides) |
| `hal config sync` | Append newly added commented defaults to `config.yaml` without overwriting existing values |
| `hal allow [command] [-l, --list] [-r, --remove <cmd>]` | Manage auto-run allowed commands |
| `hal block [command] [-l, --list] [-r, --remove <cmd>]` | Manage blocked commands |
| `hal security status [--json]` | Show combined status of all Hal security services (CVE & Watch) |
| `hal security cve check [workspace] [--no-toolchain] [--no-brew] [--json]` | Run an immediate `osv-scanner` CVE check on the workspace and local toolchain/Brew packages |
| `hal security cve list [workspace] [--json]` | Show cached CVE findings for the workspace and toolchain |
| `hal security cve ignore <id> [--reason <text>]` | Ignore a CVE or GHSA identifier in future scans |
| `hal security cve unignore <id>` | Remove a CVE or GHSA identifier from the ignore list |
| `hal security cve <start\|stop\|status\|run>` | Manage or run the external Hal background CVE scanning service |
| `hal security cve logs [-n, --lines <n>] [--clear] [--json]` | View or clear background CVE scanner logs |
| `hal security cve <enabled\|disabled>` | Enable or disable CVE monitoring in config |
| `hal security watch <start\|stop\|status\|run>` | Manage or run the background security watcher (ports, auth logs, persistence, processes) |
| `hal security watch <enabled\|disabled>` | Enable or disable security watch in config |
| `hal security watch once [-w, --watcher <id>] [--json]` | Run an immediate single security watch sweep |
| `hal security watch logs [-n, --lines <n>] [-s, --severity <level>] [-w, --watcher <id>] [--clear] [--older-than <days>] [--json]` | View or wipe recorded security watch events |
| `hal security watch baseline [show\|update] [--json]` | Show or update the known-good security watch baseline |
| `hal security watch ignore <fingerprint> [--reason <text>]` | Ignore a security watch event fingerprint in future sweeps |
| `hal security sign [--verify] [--json]` | Sign or verify Hal security policy, watch baseline/ignores, and CVE state |
| `hal security sign init [--key <path>] [--mode <enforce\|warn>]` | Initialize passphrase-protected security policy signing |

## History, Personality, Recipes & Updates

| Command | Description |
|---|---|
| `hal history [--clear] [--all] [--older-than <days>] [--before <date>]` | View or prune command history |
| `hal messages [-n, --lines <count>] [-k, --kind <kind>] [--clear] [--older-than <hours>] [--json]` | View or clear logged Hal status-bar messages and state changes |
| `hal personality [--preset <name>] [--humor <n>] [--sarcasm <n>] [--honesty <n>] [--verbosity <n>] [--warmth <n>]` | View or calibrate Hal's personality (`default`, `tars`, `hal9000`, `unix_purist`, `mentor`) |
| `hal recipes [list\|ls]` | List saved command recipes |
| `hal recipes add <name> <command> [-d, --description <text>] [--auto-run]` | Save or update a command recipe |
| `hal recipes remove <name>` (alias: `rm`) | Delete a saved recipe |
| `hal recipes auto-run <name> <on\|off>` | Toggle auto-run for a recipe |
| `hal recipes run <name> [params...] [-y, --yes]` | Execute a saved recipe (`-y` skips confirmation) |
| `hal recipes logs [-n, --lines <count>]` | View recipe execution logs (default: last 50 lines) |
| `hal update [--check] [--version <tag>]` | Check for or install a Hal release (background check cached 12h; set `HAL_DISABLE_UPDATE_CHECK=1` to disable) |
