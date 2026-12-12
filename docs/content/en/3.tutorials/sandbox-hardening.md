---
title: Harden an untrusted repository
description: Layer folder trust, approval modes, policies, containers or Seatbelt, and proxy networking before letting the agent work on unfamiliar code.
---

This tutorial sets up a defensive configuration for a repository you do not
trust. It combines the layers described in
[Sandboxing and trust](/en/guides/sandboxing) and
[Policy evaluation](/en/concepts/policy-evaluation).

No single control is sufficient: trust decides what context is loaded, policies
decide what calls are allowed, and a sandbox limits what a permitted call can
reach.

## 1. Start with the smallest surface

Clone the repository into a disposable directory and begin in Plan Mode:

```bash
git clone https://example.com/untrusted.git /tmp/untrusted-review
cd /tmp/untrusted-review
m31a --approval-mode plan
```

Plan Mode denies writes and shell tools through the default policies, while
read-only tools such as `read_file`, `glob`, and `grep_search` remain available.
A `plan-mode-command-guard` safety checker is a backstop that rejects command
separators, redirects, substitution, and known mutating binaries even if a
future rule were to allow shell execution in Plan Mode.

Do not trust the folder permanently yet. Use `--skip-trust` only for the
current session when you do need project context.

## 2. Keep trust explicit

```json
{
  "security": {
    "folderTrust": {"enabled": true},
    "disableYoloMode": true,
    "disableAlwaysAllow": true,
    "enableConseca": false
  },
  "admin": {"secureModeEnabled": true}
}
```

- `security.folderTrust.enabled` keeps the trust gate active.
- `security.disableYoloMode` blocks `--yolo` and `--approval-mode yolo`.
- `security.disableAlwaysAllow` removes "always allow" choices.
- `admin.secureModeEnabled` enforces both organization-wide.

In CI, `M31A_TRUST_WORKSPACE=true` is an explicit override; do not set it for
interactive work with unfamiliar code.

## 3. Add deny rules

Create `<project>/.m31a/policies/hardening.toml`:

```toml
[[rule]]
toolName = "run_shell_command"
argsPattern = ".*(curl|wget|ssh|nc|bash -c).*"
decision = "deny"
priority = 500
denyMessage = "Network and interpreter commands are blocked in this repository."

[[rule]]
toolName = ["read_file", "grep_search", "glob"]
argsPattern = ".*(\\.env|id_rsa|\\.aws/credentials|gha-creds-.*\\.json).*"
decision = "deny"
priority = 500
denyMessage = "Credential files are out of scope."

[[safety_checker]]
toolName = ["write_file", "replace", "apply_patch"]
priority = 600
[safety_checker.checker]
type = "in-process"
name = "allowed-path"
required_context = ["environment"]
```

Workspace rules sit at tier 3, so they override the built-in tier 1 rules. Use
`/policies list` to confirm that they are loaded. Remember that argument
patterns must be compiled as safe, linear-time regular expressions; do not use
catastrophic backtracking constructs.

For a single invocation, you can also pass a file:

```bash
m31a --policy ./hardening.toml
```

## 4. Constrain tools and extensions

```json
{
  "tools": {
    "core": ["read_file", "glob", "grep_search", "list_directory"],
    "exclude": ["web_fetch"]
  },
  "mcp": {"allowed": [], "excluded": ["*"]},
  "skills": {"enabled": false},
  "extensions": {"disabled": ["*"]},
  "security": {
    "blockGitExtensions": true,
    "allowedExtensions": [],
    "toolSandboxing": true,
    "environmentVariableRedaction": {
      "enabled": true,
      "blocked": ["NVIDIA_API_KEY", "AWS_SECRET_ACCESS_KEY"]
    }
  },
  "advanced": {"ignoreLocalEnv": true}
}
```

Effects:

- `tools.core` restricts the built-in set and adds a catch-all deny at slightly
  lower priority.
- `mcp.excluded` denies every MCP server; `--allowed-mcp-server-names` can
  narrow this further for one run.
- Disabling skills and extensions removes executable content bundled with the repository.
- `security.toolSandboxing` isolates individual tools rather than the whole process.
- Environment redaction and `advanced.ignoreLocalEnv` keep secrets out of context.

## 5. Add process isolation

### Container sandbox (macOS and Linux)

```bash
export M31A_SANDBOX=docker      # or podman, or true for auto-detect
```

Build the image once from a checkout with `npm run build:all`. The default
image is `ghcr.io/eshanized/m31a-sandbox:0.2.5`; override it with
`M31A_SANDBOX_IMAGE`. The project directory and system temp directory are
mounted read-write, and created files are mapped to your host user.

Session and checkpoint state persists across container invocations: a
dedicated host runtime directory (`~/.m31a/sandbox-runtime`, overridable with
an absolute `M31A_RUNTIME_DIR`) is mounted at `/home/node/.m31a-runtime`,
separate from the ephemeral sanitized-settings mount, which is still deleted
on exit. The host `~/.m31a` root, including OAuth credentials, is never
mounted into the container.

Additional controls:

| Variable | Purpose |
| --- | --- |
| `SANDBOX_MOUNTS` | Extra mounts. |
| `M31A_RUNTIME_DIR` | Absolute host path for the persistent sandbox runtime directory; must not be `~/.m31a` or its parent. |
| `SANDBOX_PORTS` | Exposed ports. |
| `SANDBOX_ENV` | Extra environment variables. |
| `M31A_SANDBOX_PROXY_COMMAND` | Proxy command listening on `:::8877`. |

Provider credentials are forwarded provider-aware in both Docker and LXC
sandboxes: only the active provider's own credential/configuration variables
(and the separately configured embedding provider's, when set) enter the
sandbox, plus `SANDBOX_ENV`. Unrelated providers' secrets are never forwarded;
the default `nvidia-nim` provider retains its legacy `NVIDIA_API_KEY` /
`NVIDIA_NIM_*` forwarding.

### macOS Seatbelt

```bash
export SEATBELT_PROFILE=restrictive-closed
```

Profiles come in `permissive-*`, `restrictive-*`, and `strict-*` groups, each
with `-open`, `-proxied`, and closed variants. Built-in definitions live in
`packages/cli/src/utils/sandboxBuiltinProfiles.ts`. For a custom profile create
`.m31a/sandbox-macos-<profile>.sb` and set `SEATBELT_PROFILE=<profile>`.

### Proxied networking

Set `M31A_SANDBOX_PROXY_COMMAND` to a command that starts a proxy on port
`8877`. M31A starts and stops it with the sandbox. Use a proxy you control to
allowlist destinations; the `-proxied` Seatbelt profiles and container sandboxes
both support this.

## 6. Verification checklist

Run this before accepting any change:

```bash
# Confirm the mode and effective rules inside the TUI:
# /policies list
# /tools list
# /mcp list

# Confirm nothing escaped the sandbox:
git status --short
git diff --stat

# Confirm the sandbox is active:
echo "$M31A_SANDBOX $SEATBELT_PROFILE"
```

Then ask the agent to perform a safely blocked action, for example a network
fetch or a write outside the project. It should receive a policy denial or a
confirmation prompt, never silent success.

## 7. Recommended workflow

1. Review in `plan` mode with no trust and no extensions.
2. If edits are needed, use a container sandbox and `default` mode.
3. Allow specific tools with narrow command prefixes; avoid broad "always allow".
4. Keep secrets in the host environment, out of settings and `M31A.md`.
5. Run untrusted code only in a disposable clone or worktree.
6. Remove temporary policies and trust entries when the review is done.

::warning
Containers and Seatbelt reduce blast radius; they do not make malicious code
safe. Hooks, MCP servers, and extension scripts execute with your privileges
unless the sandbox confines them.
::

## Troubleshooting

| Symptom | Resolution |
| --- | --- |
| Too many confirmations | Narrow an allow rule by command prefix instead of switching to YOLO. |
| Needed tool is missing | Check `tools.core` and `tools.exclude`. |
| Network call denied | Use a proxied profile and an explicit proxy allowlist. |
| Sandbox not active | `M31A_SANDBOX` requires Docker/Podman; macOS auto-detects Seatbelt. |
| Rule not applied | Check tier precedence with `/policies list`. |

## Next steps

- Read [Sandboxing](/en/guides/sandboxing) for every variable and profile.
- Read [Policy evaluation](/en/concepts/policy-evaluation) for precedence.
- Read [Review a diff](/en/tutorials/code-review) for a read-only workflow.
