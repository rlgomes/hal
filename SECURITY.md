# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in Hal (for example, command-execution bypasses, prompt-injection escapes, or unsafe defaults), please **do not** open a public GitHub issue.

Instead, report it privately via GitHub Security Advisories on the `rlgomes/hal` repository (or contact the maintainer directly). Please include:

- A clear description of the issue and potential impact
- Steps to reproduce or a minimal proof of concept
- Any suggested mitigation or fix

## Security Model

Hal wraps an interactive Unix shell and can suggest or execute commands on your behalf. By design:

- **Read-only vs. mutating commands:** Safe read-only commands may be auto-executed according to your permission rules, while mutating or potentially destructive commands require explicit confirmation.
- **Security checks:** Hal inspects commands for dangerous patterns and homoglyph/obfuscation attacks before execution.
- **Local configuration:** API keys and session state live under `~/.hal/` (or your configured `--config` directory) and are never uploaded by Hal itself.
