---
title: Security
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
5. **MCP** — allowlists and admin restrictions for external code.
6. **Request provenance and fail-closed capabilities** — runtime `WeakMap`
   part provenance (`user-request.ts`) prevents untrusted files, skills, hooks,
   or MCP payloads from forging user directives; `taskShellPolicy.ts` and
   `TaskExecutionController` enforce `authorizedWriteScope` and fail-closed
   read-only shell checks before confirmation and execution.

See [Sandboxing](/en/guides/sandboxing) and
[Approval modes](/en/guides/approval-modes) for configuration.

## Safe contribution practices

- Never commit API keys, tokens, or webhook URLs.
- Treat hook commands, MCP servers, and skills as executable code.
- Keep credentials in environment variables or the local credential store.
- Avoid `--raw-output` with untrusted model output.
- Use a sandbox when evaluating unfamiliar repositories.
- Enable `security.environmentVariableRedaction.enabled` when sharing logs.

## Dependency and CI policy

- GitHub Actions are pinned to 40-character commit SHAs and checked in CI.
- Dependencies are monitored by Dependabot.
- Release artifacts include a `SHA256SUMS` file for verification.
- Supply-chain transparency artifacts (`dependency-inventory.json`, CycloneDX
  1.6 SBOM at `sbom/cyclonedx.json`, and `THIRD_PARTY_NOTICES.md`) are
  generated and validated via `npm run transparency:generate`,
  `npm run transparency:validate`, and `npm run transparency:verify-package`.

## Next steps

Read the root `SECURITY.md` in the repository and the
[Troubleshooting](/en/guides/troubleshooting) guide.
