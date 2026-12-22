# Hal

An interactive AI-powered Unix shell assistant that connects command-line
workflows, tabs, sessions, and tools to LLMs.

## Prerequisites

- **Node.js** 26.15.1+
- **npm**
- An LLM backend configured in `src/config.yaml` or `~/.hal/config.yaml` (e.g., Ollama or Google Gemini)

### Terminal & Shortcut Support

- **Letters (`Ctrl+T`, `Ctrl+N`, `Ctrl+P`, `Ctrl+W`, `Ctrl+Space`)** work in virtually every terminal.
- **`Alt` shortcuts (`Alt+1..9`, `Alt+T`, `Alt+Space`)** also work broadly because terminals send `\x1b<key>`.
- **`Ctrl+1..9`, `Super`/`Cmd`, and `Meta`** have no legacy ASCII control codes, so they require a terminal that supports the **Kitty keyboard protocol** or **xterm `modifyOtherKeys`** (for example: Kitty, WezTerm, Ghostty, Alacritty, or Foot).
  - If you run Hal inside **`tmux`**, enable extended keys in `~/.tmux.conf`:
    ```tmux
    set -s extended-keys on
    set -as terminal-features ',*:extkeys'
    ```
  - On Linux, the Windows key appears as `super` (which maps to the same modifier as `cmd`). Desktop environments/WMs often intercept `Super+<key>` before it reaches the terminal.
- You can configure alternative modifiers to work alongside `ctrl` in `~/.hal/config.yaml`:
  ```yaml
  shortcut_modifiers:
    - ctrl
    - alt
  ```
  (Leave `tabs.modifier` commented out unless you want to override `shortcut_modifiers` for tabs specifically.)

## Setup & Installation

### Quick Install (recommended)

```bash
curl -fsSL https://raw.githubusercontent.com/rlgomes/hal/main/scripts/install.sh | sh
```

This downloads the latest GitHub Release tarball into `~/.hal/install`, installs
runtime dependencies, and links `hal` to `~/.local/bin/hal`.

To install a specific version:

```bash
HAL_VERSION=v0.1.0 curl -fsSL https://raw.githubusercontent.com/rlgomes/hal/main/scripts/install.sh | sh
```

### Install from Source

```bash
git clone git@github.com:rlgomes/hal.git
cd hal
npm install
npm run build
```

Building bundles `src/index.ts` into `dist/index.js`, injects build metadata
(version, git commit, build timestamp), and links the `hal` binary to
`node_modules/.bin/hal`.

To make `hal` available globally on your `PATH`:

```bash
npm link
```

Or run it directly from the repo:

```bash
./node_modules/.bin/hal
```

## Configuration

Hal reads its configuration from `~/.hal/config.yaml` (initialized from `src/config.yaml` on first run).

- **Google Gemini:** Set `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) in your environment and configure a `gemini/...` model.
- **Ollama (local):** Run Ollama locally and configure an `ollama/...` model in `~/.hal/config.yaml`.

Inspect or sync your effective configuration at any time:

```bash
hal config show
hal config sync
```

## Usage

- Launch an interactive Hal shell with `hal` (or pass a one-shot prompt: `hal "find large files in /var/log"`).
- Almost every CLI capability is also available directly from the Hal chat prompt in natural language (for example, `"push this session"`, `"list remote sessions"`, `"set status_bar_position to bottom"`, or `"allow git status"`).

### Command Reference

#### Shell & One-Shot Prompts

| Command | Description |
|---|---|
| `hal` | Start an interactive Hal shell session |
| `hal "<prompt>"` | Run a one-shot LLM prompt (also accepts piped stdin) |
| `hal -c, --config <dir>` | Use an alternate config directory (default: `~/.hal`) |
| `hal -m, --model <provider/model>` | Override the configured model for this run |
| `hal -r, --restore` | Restore the most recently saved session |
| `hal --session <id>` | Start or restore a named persistent session |
| `hal --daemon [--no-attach]` | Run a persistent background daemon (and optionally attach) |
| `hal --daemon --host <target> [--session <id>]` | Start or restore a daemon on a remote SSH host |
| `hal --show-thinking` | Display model reasoning/think tags |
| `hal -d, --debug` | Print debug information including loaded config |
| `hal init` | Initialize `~/.hal` with default config and skills |
| `hal notify "<message>" [-c, --color <color>] [-d, --duration <sec>] [--clear]` | Display or clear a temporary banner in the active Hal status bar |

#### In-Shell Slash Commands

| Command | Description |
|---|---|
| `/help` | Show available slash commands and help |
| `/shortcuts` | Show configured keyboard shortcuts |
| `/info` (alias: `/version`) | Open build info dialog (version, commit, build time, Node, platform) |
| `/update` | Check for and install updates from GitHub Releases |
| `/config [args]` | View or update Hal configuration |
| `/personality [args]` (alias: `/mood`) | View or update Hal's personality calibration |
| `/tab [args]` | Manage shell tabs (new, switch, move, rename, close, list) |
| `/clear` | Clear the chat window history |
| `/reload` | Reload Hal while preserving the current session |
| `/exit` | Exit the Hal shell (saves the session for restore) |

#### Sessions & Listing

| Command | Description |
|---|---|
| `hal attach [target] [id]` / `hal attach --host <target> [id]` | Attach to a running local or remote session (`Ctrl+]` detaches) |
| `hal remotes` | List named SSH host profiles from `~/.hal/config.yaml` |
| `hal sessions [-H, --host <target>] [--json]` (alias: `session`) | List locally saved sessions (or sessions on a remote SSH host) |
| `hal sessions info [id] [-r, --remote] [--json]` | Show detailed metadata (cwd, tabs, running commands, timestamps) for a local or remote session |
| `hal sessions purge [-d, --days <n>] [-a, --all] [-n, --dry-run] [-r, --remote]` (aliases: `prune`, `clean`) | Purge older inactive saved local sessions (or remote sessions with `-r, --remote`) |

#### Remote Session Store (Encrypted with `age` + SSH Keys)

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

#### Configuration, Permissions & Security

| Command | Description |
|---|---|
| `hal config show` | Show effective configuration (defaults merged with user overrides) |
| `hal config sync` | Append newly added commented defaults to `config.yaml` without overwriting existing values |
| `hal allow [command] [-l, --list] [-r, --remove <cmd>]` | Manage auto-run allowed commands |
| `hal block [command] [-l, --list] [-r, --remove <cmd>]` | Manage blocked commands |
| `hal security cve check [workspace] [--no-toolchain] [--no-brew] [--json]` | Run an immediate `osv-scanner` CVE check on the workspace and local toolchain/Brew packages |
| `hal security cve list [workspace] [--json]` | Show cached CVE findings for the workspace and toolchain |
| `hal security cve ignore <id> [--reason <text>]` | Ignore a CVE or GHSA identifier in future scans |
| `hal security cve unignore <id>` | Remove a CVE or GHSA identifier from the ignore list |
| `hal security cve service <start\|stop\|status>` | Manage the external Hal background CVE scanning service |

#### History, Personality, Recipes & Updates

| Command | Description |
|---|---|
| `hal history [--clear] [--all] [--older-than <days>] [--before <date>]` | View or prune command history |
| `hal personality [--preset <name>] [--humor <n>] [--sarcasm <n>] [--honesty <n>] [--verbosity <n>] [--warmth <n>]` | View or calibrate Hal's personality (`default`, `tars`, `hal9000`, `unix_purist`, `mentor`) |
| `hal recipes [list\|ls]` | List saved command recipes |
| `hal recipes add <name> <command> [-d, --description <text>] [--auto-run]` | Save or update a command recipe |
| `hal recipes remove <name>` (alias: `rm`) | Delete a saved recipe |
| `hal recipes auto-run <name> <on\|off>` | Toggle auto-run for a recipe |
| `hal recipes run <name> [params...]` | Execute a saved recipe |
| `hal recipes logs` | View recipe execution logs |
| `hal update [--check] [--version <tag>]` | Check for or install a Hal release (background check cached 12h; set `HAL_DISABLE_UPDATE_CHECK=1` to disable) |

### Auto-Start Hal in Every Shell

If you want Hal to launch automatically whenever you open a new interactive terminal (without recursing inside Hal), add one of the following snippets to your shell rc file:

- **Zsh (`~/.zshrc`):**
  ```zsh
  if [[ -o interactive ]] && [[ -z "$HAL_SHELL" ]] && command -v hal &>/dev/null; then
    exec hal
  fi
  ```
- **Bash (`~/.bashrc` or `~/.bash_profile`):**
  ```bash
  if [[ $- == *i* ]] && [[ -z "$HAL_SHELL" ]] && command -v hal &>/dev/null; then
    exec hal
  fi
  ```
- **Fish (`~/.config/fish/config.fish`):**
  ```fish
  if status is-interactive; and test -z "$HAL_SHELL"; and type -q hal
      exec hal
  end
  ```

### Daemon Mode & Shared Sessions

Hal can run as a persistent background daemon and accept multiple simultaneous
clients on both daemon and foreground sessions:

```bash
hal --daemon                      # Start a background session and attach
hal --daemon --no-attach          # Start a background session without attaching
hal --daemon --session work       # Start or restore a named background session
hal sessions                      # List active and saved sessions
hal attach [id]                   # Attach to a session (defaults to latest active)
```

- **Detach without closing:** Press `Ctrl+]` to detach from an attached session
  while leaving it running in the background.
- **Multi-client sharing:** Attaching from multiple terminals shares input and
  output in real time across all connected clients, automatically sized to the
  smallest attached terminal.

### Remote Daemon Sessions over SSH

Connect to Hal daemons running on remote machines over SSH without opening
extra ports (uses your existing SSH keys and `~/.ssh/config`):

```bash
hal sessions --host user@host                  # List sessions on a remote machine
hal attach user@host                           # Attach to the active session on a remote machine
hal attach user@host work                      # Attach to a named remote session
hal attach user@host:work                      # Same as above (host:session shorthand)
hal attach --host user@host work               # Same as above (explicit --host flag)
hal --daemon --host user@host --session work   # Start/restore a daemon ON user@host and attach
hal --daemon --host user@host --no-attach      # Start a daemon ON user@host without attaching
hal remotes                                    # List named remote profiles from ~/.hal/config.yaml
```

#### Sharing a session between two machines
- **On Machine A (host):** Start a normal daemon with **no `--host`**:
  ```bash
  hal --daemon --session work
  ```
- **On Machine B (client):** Attach to Machine A over SSH:
  ```bash
  hal attach user@machine-a work
  ```
- Both machines stay live and share input/output in real time, sized to the
  smallest attached terminal. Press `Ctrl+]` to detach without stopping the
  daemon.
- **`--host` on `--daemon`:** Passing `--host <target>` to `hal --daemon`
  tells Hal to SSH into `<target>` and start (or restore) the daemon **on that
  remote host**, then attach to it over `hal bridge`.

#### Finding `hal` over SSH & Remote Profiles
Because non-interactive SSH skips your shell rc files, Hal automatically
prepends common install directories (`~/.local/bin`, `~/.npm-global/bin`,
`~/.volta/bin`, `/opt/homebrew/bin`, `/home/linuxbrew/.linuxbrew/bin`, and
`/usr/local/bin`) when invoking the default `hal` binary remotely.

For custom installs or reusable connection settings, define named profiles in
`~/.hal/config.yaml` under `remotes:`:

```yaml
remotes:
  prod:
    host: prod.example.com
    user: deploy
    port: 2222
    identity_file: ~/.ssh/id_ed25519
    hal_bin: /custom/path/to/hal
    ssh_options: ['-o', 'ServerAliveInterval=30']
```

You can then reference the profile by name (e.g., `hal attach prod work` or
`hal sessions --host prod`). Setting `hal_bin` bypasses the default `PATH` search and
runs that exact binary path on the remote host.

## Development

See [AGENTS.md](./AGENTS.md) and [CONVENTIONS.md](./CONVENTIONS.md) for full
development conventions, code style, and AI agent guidelines.

Quick commands:

```bash
npm install            # Install dependencies
npm run dev            # Run from TypeScript source
npm run build          # Bundle dist/index.js and link hal binary
npm run test:coverage  # Run tests with coverage thresholds
npm run lint           # Run ESLint
```

## Versioning & Releases

Hal follows [Semantic Versioning](https://semver.org/) starting at **`v0.1.0`**:

- **Patch (`0.1.x`)** — bug fixes and small internal improvements:
  ```bash
  npm version patch
  ```
- **Minor (`0.x.0`)** — backwards-compatible features and enhancements:
  ```bash
  npm version minor
  ```
- **Major (`x.0.0`)** — breaking changes to CLI flags, config format, or behavior:
  ```bash
  npm version major
  ```

### Release Checklist

1. Ensure `main` is clean and all tests pass:
   ```bash
   npm run test:coverage && npm run lint
   ```
2. Bump the version (this updates `package.json`, creates a release commit, and
   creates a `vX.Y.Z` git tag):
   ```bash
   npm version <patch|minor|major>
   ```
3. Rebuild so the bundled binary embeds the new version and commit hash:
   ```bash
   npm run build
   ```
4. Push the commit and tag to remote:
   ```bash
   git push && git push --tags
   ```
