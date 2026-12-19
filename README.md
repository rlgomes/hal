# Hal

An interactive AI-powered Unix shell assistant that connects command-line
workflows, tabs, sessions, and tools to LLMs.

## Prerequisites

- **Node.js** 22+
- **npm**
- An LLM backend configured in `src/config.yaml` or `~/.hal/config.yaml` (e.g., Ollama or Google Gemini)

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

- Launch an interactive Hal shell with `hal`.
- Run `/info` (or ask Hal `"what version are you running?"`) to open the build
  info dialog (version, commit, build time, Node version, and platform). Press
  `Esc`, `Enter`, or `q` to close it.
- Check for or install updates anytime with `hal update --check`, `hal update`,
  or `/update` inside a Hal session. Hal also checks GitHub Releases in the
  background (cached for 12 hours; set `HAL_DISABLE_UPDATE_CHECK=1` to disable).

### Daemon Mode & Shared Sessions

Hal can run as a persistent background daemon and accept multiple simultaneous
clients on both daemon and foreground sessions:

```bash
hal --daemon                      # Start a background session and attach
hal --daemon --no-attach          # Start a background session without attaching
hal --daemon --session work       # Start or restore a named background session
hal ls                            # List active and saved sessions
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
hal ls --host user@host                        # List sessions on a remote machine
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
`hal ls --host prod`). Setting `hal_bin` bypasses the default `PATH` search and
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
