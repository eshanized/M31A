---
id: security
title: Security
sidebar_label: Security
description: How to report vulnerabilities and how M31A's security controls fit together.
---

## Reporting a vulnerability

Please **do not** open a public issue for security vulnerabilities. Use a
private [GitHub Security Advisory](https://github.com/eshanized/M31A/security/advisories)
and include:

- steps to reproduce,
- affected versions,
- relevant logs or environment details with credentials redacted.

For non-security bugs, open a
[GitHub issue](https://github.com/eshanized/M31A/issues/new?template=bug_report.yml).

## Security model

M31A executes code and edits files in your workspace. Its controls are layered:

1. **Workspace trust** — a gate before file and shell tools act freely.
2. **Approval modes and policies** — `default`, `auto_edit`, `yolo`, `plan`,
   plus declarative policy files.
3. **Sandboxing** — macOS Seatbelt profiles and container sandboxes.
4. **Secret hygiene** — environment variable redaction and excluded variables.
5. **Extensions and MCP** — allowlists and admin restrictions for external code.

See [Sandboxing](../guides/sandboxing.md) and
[Approval modes](../guides/approval-modes.md) for configuration.

## Safe contribution practices

- Never commit API keys, tokens, or webhook URLs.
- Treat hook commands, MCP servers, skills, and extensions as executable code.
- Keep credentials in environment variables or the local credential store.
- Avoid `--raw-output` with untrusted model output.
- Use a sandbox when evaluating unfamiliar repositories.
- Enable `security.environmentVariableRedaction.enabled` when sharing logs.

## Dependency and CI policy

- GitHub Actions are pinned to 40-character commit SHAs and checked in CI.
- Dependencies are monitored by Dependabot.
- Release artifacts include a `SHA256SUMS` file for verification.

## Next steps

Read the root `SECURITY.md` in the repository and the
[Troubleshooting](../guides/troubleshooting.md) guide.
