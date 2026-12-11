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

### Code Style
- **TypeScript:** Strict mode enabled.
- **Formatting:** Single quotes, no semicolons, no trailing whitespace.
- **Patterns:** Use functional programming patterns where possible.
- **Exceptions:** Do not swallow and log exceptions anywhere and instead bubble them up.
