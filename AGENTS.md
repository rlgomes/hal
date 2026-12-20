## AGENTS.md

Always prioritize the formatting rules in CONVENTIONS.md

## Development Setup

### Commands
- **Install dependencies:** `npm install`
- **Build Hal:** `npm run build`
- **Run tests with coverage:** `npm run test:coverage`
- **Lint:** `npm run lint`

### Versioning
- Follow Semantic Versioning starting at `v0.1.0` (see `README.md` for the full release checklist).
- Use `npm version <patch|minor|major>` followed by `npm run build` so build metadata (`src/build-info.ts`) reflects the new version and commit.

### Testing
- **Code Coverage:** When implementing new code, always add enough tests to keep
  coverage at or above the current configured thresholds in `vitest.config.ts`.

## Code Style
- **TypeScript:** Strict mode enabled.
- **Formatting:** Single quotes, no semicolons, no trailing whitespace.
- **Patterns:** Use functional programming patterns where possible.
- **Exceptions:** Do not swallow and log exceptions anywhere and instead bubble them up.

## Commands, Tools & Prompting Design

### CLI / Prompt Parity
- Every user-facing CLI command in Hal should also be accessible from the Hal prompt via a matching LLM tool (registered in `src/tools/index.ts`).
- Whenever you add or change a CLI command, subcommand, flag, or slash command, update the **Command Reference** section in `README.md` in the same change.
- Reuse shared logic between CLI handlers (e.g., `src/sessions/cli.ts`, `src/recipes/cli.ts`) and tool handlers (e.g., `src/tools/sessions.ts`, `src/tools/recipes.ts`) rather than duplicating behavior.
- In tools, prefer reading `context.configPath` and defaulting optional target IDs to `context.sessionId` when appropriate (for example, `push_session` defaults to the active session so prompts like `"push this session"` work without requiring the user to paste an ID).
- Return concise, structured JSON strings from tools so both local (Ollama) and hosted (Gemini) models can reliably interpret and summarize results.

### Tool Registration & Intent Routing
- Add every new tool group to `OPTIONAL_TOOLS` in `src/tools/router.ts` and gate it with a focused intent regex so unrelated prompts stay lean and accurate.
- Guard against cross-domain routing collisions in `selectToolsForInput`:
  - Pure tab actions exclude `execute_command` and `PEER_TOOLS`.
  - Pure session-store prompts (e.g., `"list remote sessions"`, `"push this session"`) exclude `PEER_TOOLS` unless the prompt explicitly refers to peers, active sessions, other/another sessions, or a PID.
  - Recipe-teaching prompts exclude `execute_command` and `run_recipe`.
- Always add routing tests in `tests/tools/` confirming both positive matches and exclusion of unrelated/colliding tools.

### Configuration Conventions
- Accept both `snake_case` and `camelCase` keys in config parsers inside `src/config.ts`.
- Document new config sections/options as commented defaults in `src/config.yaml` so `hal config sync` can surface them without overwriting user settings.
- Only include optional resolved config fields when explicitly set so existing default shape assertions remain stable.

### Remote Session Store & Standard Tooling
- Hal prefers delegating to standard Unix CLI tools (`git`, `ssh`, `tar`, `age`, `lsof`, `pgrep`, `ps`) instead of reimplementing complex or non-standard wire formats in Node.
- Keep remote session storage behind the `SessionStore` interface and factory (`src/sessions/store.ts`) so additional backends can be added cleanly alongside `GitSessionStore` (`src/sessions/git-store.ts`).
- Always encrypt remote session archives using the standard `age` CLI (`sessions/<id>/session.tar.gz.age`) and the user's SSH keys (`sessions.store.public_key` / `<identity_file>.pub` / `~/.ssh/id_ed25519(.pub)` / `~/.ssh/id_rsa(.pub)`) so archives remain recoverable outside Hal.
- When `age` is missing (`ENOENT`), fail clearly with the install hint: `brew install age`.
- Exclude runtime/ephemeral files (`active.pid`, `attach.sock`, `*.tmp.*`, sockets/FIFOs) before archiving, and refuse to overwrite active or existing local sessions on pull unless `--force` is passed.
