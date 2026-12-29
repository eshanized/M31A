---
title: Sandboxing and trust
description: Workspace trust, macOS Seatbelt profiles, container sandboxes, and proxied networking.
---

M31A uses layered controls to keep agent activity contained: **workspace
trust**, **approval modes and policies** (see
[Approval modes](/en/guides/approval-modes)), and optional **process sandboxing**.

## Workspace trust

A folder must be trusted before file and shell tools act freely. On first run,
M31A prompts for trust. Control it with:

- `--skip-trust` — trust for the current session only,
- `/permissions trust` — trust interactively,
- `security.folderTrust.enabled` — global toggle (default `true`),
- `M31A_TRUST_WORKSPACE=true` — non-interactive/CI override.

## macOS Seatbelt

On macOS, M31A uses `sandbox-exec` with a profile selected by
`SEATBELT_PROFILE`:

| Profile group | Reads | Writes |
| --- | --- | --- |
| `permissive-*` | Broad | Project folder |
| `restrictive-*` | Restricted | Project folder |
| `strict-*` | Working directory | Working directory |

Each group has `-open` (outbound network allowed) and `-proxied` (network
through a proxy) variants, plus closed aliases. Built-in definitions live in
`packages/cli/src/utils/sandboxBuiltinProfiles.ts` with corresponding `.sb`
files. Set a custom profile by creating
`.m31a/sandbox-macos-<profile>.sb` and setting `SEATBELT_PROFILE=<profile>`.

## Container sandboxing

On macOS and Linux, enable a container sandbox with:

```bash
export M31A_SANDBOX=true       # auto-detect docker or podman
export M31A_SANDBOX=docker     # force Docker
export M31A_SANDBOX=podman     # force Podman
```

`M31A_SANDBOX` also accepts a command name. `sandboxConfig.ts` recognizes
`docker`, `podman`, `sandbox-exec`, `runsc`, `lxc`, and `windows-native`. macOS
auto-detects Seatbelt; Docker and Podman require explicit opt-in.

Build the image once with `npm run build:all`. The image is
`ghcr.io/eshanized/m31a-sandbox:2.7.1`. The project directory and system temp
directory are mounted read-write, and created files are mapped to your host
user/group. The container is started and removed automatically.

Runtime state persists across container invocations: the launcher mounts a
stable host directory (`~/.m31a/sandbox-runtime`, or the absolute path in
`M31A_RUNTIME_DIR` when set on the host) at `/home/node/.m31a-runtime` in the
container and sets `M31A_RUNTIME_DIR` there, so sessions, checkpoints, and
the project registry survive container recreation and `--resume` works in a
new container. Only the sanitized-settings directory is ephemeral and is
deleted on exit. The host `~/.m31a` root — including OAuth credentials and
unsanitized settings — is never mounted. Note that sandboxed sessions live
under this sandbox runtime directory, not the host `~/.m31a/tmp` tree used by
non-sandboxed runs.

Additional customization:

| Variable | Purpose |
| --- | --- |
| `SANDBOX_MOUNTS` | Extra mounts. |
| `M31A_RUNTIME_DIR` | Absolute host path for the persistent sandbox runtime directory (mounted at `/home/node/.m31a-runtime`). Must not be `~/.m31a` or its parent. |
| `SANDBOX_PORTS` | Exposed ports. |
| `SANDBOX_ENV` | Extra environment variables. |
| `M31A_SANDBOX_IMAGE` | Override the sandbox image. |
| `BUILD_SANDBOX=1` | Rebuild a custom sandbox. |

Create `.m31a/sandbox.Dockerfile` and/or `.m31a/sandbox.bashrc` in the project
settings directory for a fully custom sandbox.

## Windows-native sandboxing

On Windows, set `M31A_SANDBOX=windows-native` to run commands through the
native `M31aSandbox.exe` helper. Packaged npm and SEA builds ship the prebuilt
helper next to the sandbox module; source builds compile it from the bundled
C# source when a C# compiler (`csc.exe`) is available. If the helper is
unavailable and cannot be compiled, M31A fails closed and refuses to run the
command unsandboxed instead of silently dropping sandboxing.

## Proxied networking

Set `M31A_SANDBOX_PROXY_COMMAND` to a command that starts a proxy listening on
`:::8877`. M31A starts and stops the proxy alongside the sandbox. This works
with container sandboxes and the `*-proxied` Seatbelt profiles.

## Tool-level sandboxing

`security.toolSandboxing` isolates individual tools instead of the entire CLI
process. `tools.sandbox`, `tools.sandboxAllowedPaths`, and
`tools.sandboxNetworkAccess` configure the legacy process-level mechanism.
`security.enableConseca` enables an experimental context-aware security checker.

## File discovery support and limitations

M31A exposes `glob`, `list_directory`, and `grep_search` based on the active
filesystem backend's effective capabilities rather than the configured tool
name list alone, and never silently falls back to the host filesystem for
sandbox- or ACP-managed paths:

- **Standard local filesystem:** supports `glob`, `list_directory`, and `grep_search`.
- **Linux (`bwrap`) and macOS (Seatbelt) sandboxes:** support read-only,
  sandbox-native `glob` via the internal `__glob` virtual command (zero-dependency
  Node walker, JSON over `stdin`, canonical `realpath` containment, symlink
  escape blocking, `follow: false`, `maxDepth` 64, `maxEntries` 10,000, `8 MiB`
  output limit, and `30s` default execution timeout). Running inside a Node SEA
  binary disables `__glob` because no standalone `node` binary is guaranteed.
- **Windows-native sandbox (`M31aSandbox.exe`), `LocalSandboxManager`, and `NoopSandboxManager`:**
  report `glob: false`; `glob` is withheld from the model and returns
  `UNSUPPORTED_BACKEND_CAPABILITY` (`ENOTSUP`) if invoked directly.
- **Directory listing (`list_directory`):** sandbox backends do not yet expose
  `stat`/`readdir`, so `list_directory` is withheld when unavailable.

## Recommendations

- Keep `default` approval mode in untrusted repositories.
- Prefer container sandboxing when running shell commands from unfamiliar code.
- Use `plan` mode for read-only analysis.
- Never place API keys in `.m31a/settings.json` files that you commit.

## Next steps

See [Approval modes](/en/guides/approval-modes) and
[Environment variables](/en/reference/environment-variables).
