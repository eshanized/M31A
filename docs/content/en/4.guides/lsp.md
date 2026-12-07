---
title: Native LSP (Language Server Protocol)
description: How M31A integrates natively with installed stdio language servers for IDE-independent semantic code intelligence.
---

M31A includes a first-class, IDE-independent Language Server Protocol (LSP) client in `@m31a/core` exposed to the agent through the built-in `lsp` tool.

## 1. Architecture

```text
M31A Agent
   |
   v
LspTool (`lsp`, Kind.Search)
   |
   v
LspService
   |-- LspServerManager (lazy single-flight startup, bounded concurrency, restart guard)
   |-- LspServerProcess (child_process.spawn without shell, sanitized env, bounded stderr)
   |-- JsonRpcTransport (Content-Length stdio framing via vscode-languageserver-protocol/node)
   |-- LspDocumentManager (didOpen / didChange / didSave / didClose + edit detection)
   |-- LspDiagnosticsManager (push publishDiagnostics + pull textDocument/diagnostic)
   |-- WorkspaceManager (authorized WorkspaceContext roots + rootMarkers)
   v
Installed Language Servers (stdio)
```

Native LSP runs alongside [M31A Impact](/en/guides/impact-analysis) without replacing it:

- Use **Native LSP (`lsp`)** for type checking, compiler diagnostics, semantic definitions/references, implementations, call hierarchies, completions, and rename previews.
- Use **M31A Impact (`impact_analysis`)** for deterministic static dependency graphs, transitive blast radius, Git diff impact, and test-association analysis.

## 2. Installation prerequisites

M31A **does not bundle or automatically install** language server binaries.

Understand the three distinct states for any language:

1. **Preset / configured:** A launch configuration exists under `lsp.servers` (or built-in presets when `lsp.usePresets` is `true`). A preset alone does **not** make a language work.
2. **Installed:** The configured binary exists on `PATH` or at the configured executable path and is executable by the user.
3. **Initialized:** M31A lazily spawns the process when an operation needs it and completes the LSP `initialize` / `initialized` handshake.

If an executable is missing, `lsp` returns an actionable `EXECUTABLE_NOT_FOUND` error explaining which binary to install or configure.

## 3. Language-server configuration

Configure native LSP under the `lsp` key in user or trusted workspace `settings.json`:

| Setting | Type | Default | Description |
| --- | --- | --- | --- |
| `lsp.enabled` | `boolean` | `true` | Enables or disables native LSP support. |
| `lsp.requestTimeoutMs` | `number` | `15000` | Per-request timeout in ms (`1000`–`120000`). |
| `lsp.startupTimeoutMs` | `number` | `30000` | Startup and `initialize` timeout in ms (`1000`–`180000`). |
| `lsp.maxConcurrentServers` | `number` | `4` | Max concurrent server processes per session (`1`–`16`). |
| `lsp.usePresets` | `boolean` | `true` | Include built-in launch presets (`typescript`, `rust`, `python`, `go`, `cpp`). |
| `lsp.servers` | `object` | `{}` | Map of server ID to `LspServerConfig`. |

Each entry in `lsp.servers` supports:

- `command` (`string`): Executable name or absolute/relative path (no shell syntax).
- `args` (`string[]`): CLI arguments passed separately to `spawn()`.
- `extensions` (`string[]`): File extensions routed to this server (e.g. `[".ts", ".tsx"]`).
- `rootMarkers` (`string[]`): Project markers used to detect root folders inside authorized workspace roots.
- `languageIds` (`Record<string, string>`): Optional per-extension LSP `languageId` overrides.
- `env` (`Record<string, string>`): Non-sensitive environment variables added to the sanitized child environment.
- `cwd` (`string`): Optional working directory override.
- `initializationOptions` (`object`): Payload sent in `initialize.initializationOptions`.
- `settings` (`object`): Settings returned for `workspace/configuration` and `workspace/didChangeConfiguration`.
- `enabled` (`boolean`): Enable or disable this server entry (can disable built-in presets).

## 4. Example configurations

```json
{
  "lsp": {
    "enabled": true,
    "requestTimeoutMs": 15000,
    "startupTimeoutMs": 30000,
    "maxConcurrentServers": 4,
    "servers": {
      "typescript": {
        "command": "typescript-language-server",
        "args": ["--stdio"],
        "extensions": [".ts", ".tsx", ".js", ".jsx"],
        "rootMarkers": ["package.json", "tsconfig.json"],
        "enabled": true
      },
      "rust": {
        "command": "rust-analyzer",
        "args": [],
        "extensions": [".rs"],
        "rootMarkers": ["Cargo.toml"],
        "enabled": false
      },
      "python": {
        "command": "pyright-langserver",
        "args": ["--stdio"],
        "extensions": [".py", ".pyi"],
        "rootMarkers": ["pyproject.toml", "setup.py"],
        "enabled": true
      }
    }
  }
}
```

## 5. Built-in presets and server requirements

When `lsp.usePresets` is `true`, M31A provides launch presets for:

| Preset ID | Default command & args | Extensions | Root markers | External prerequisite |
| --- | --- | --- | --- | --- |
| `typescript` | `typescript-language-server --stdio` | `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs` | `tsconfig.json`, `jsconfig.json`, `package.json` | `typescript-language-server` + `typescript` |
| `rust` | `rust-analyzer` | `.rs` | `Cargo.toml`, `rust-project.json` | `rust-analyzer` |
| `python` | `pyright-langserver --stdio` | `.py`, `.pyi` | `pyproject.toml`, `setup.py`, `setup.cfg`, `pyrightconfig.json` | `pyright` |
| `go` | `gopls serve` | `.go` | `go.mod`, `go.work` | `gopls` |
| `cpp` | `clangd` | `.c`, `.cc`, `.cpp`, `.cxx`, `.h`, `.hh`, `.hpp`, `.hxx` | `compile_commands.json`, `CMakeLists.txt`, `meson.build` | `clangd` |

User-defined entries in `lsp.servers` merge cleanly without overwriting custom fields, and any preset can be disabled with `"enabled": false`.

## 6. Tool operation examples

All line and character positions are **1-based**:

```json
{ "operation": "definition", "file_path": "src/server.ts", "line": 42, "character": 12 }
{ "operation": "references", "file_path": "src/server.ts", "line": 42, "character": 12, "include_declaration": true }
{ "operation": "hover", "file_path": "src/server.ts", "line": 42, "character": 12 }
{ "operation": "document_symbols", "file_path": "src/server.ts" }
{ "operation": "workspace_symbols", "query": "LspService", "language": "typescript" }
{ "operation": "implementation", "file_path": "src/provider.ts", "line": 10, "character": 18 }
{ "operation": "type_definition", "file_path": "src/server.ts", "line": 42, "character": 12 }
{ "operation": "prepare_call_hierarchy", "file_path": "src/server.ts", "line": 42, "character": 12 }
{ "operation": "incoming_calls", "file_path": "src/server.ts", "line": 42, "character": 12 }
{ "operation": "outgoing_calls", "file_path": "src/server.ts", "line": 42, "character": 12 }
{ "operation": "diagnostics", "file_path": "src/server.ts" }
{ "operation": "completion", "file_path": "src/server.ts", "line": 45, "character": 9 }
{ "operation": "code_actions", "file_path": "src/server.ts", "line": 45, "character": 1, "end_line": 45, "end_character": 25 }
{ "operation": "rename_preview", "file_path": "src/server.ts", "line": 42, "character": 12, "new_name": "startServer" }
```

## 7. Multi-workspace behavior

- Server instances are keyed by `(serverId, workspaceRoot)` so distinct repositories, `--include-directories`, and isolated `agent_team` worktrees never share language-server state.
- Root-marker discovery climbs upward from the file's directory and stops strictly at the authorized `WorkspaceContext` boundary.
- Removing a directory from `WorkspaceContext` prunes any language servers rooted outside the remaining workspace roots.

## 8. Troubleshooting

- **`EXECUTABLE_NOT_FOUND`:** Install the language server binary and confirm it is on `PATH`, or set `lsp.servers.<id>.command` to the explicit binary path.
- **`CAPABILITY_UNSUPPORTED`:** The active language server did not advertise support for that LSP method (for example, some servers do not implement `workspace/diagnostic` or `callHierarchy`).
- **`UNTRUSTED_WORKSPACE`:** Workspace-configured `lsp.servers` entries are blocked until the workspace folder is trusted.
- **Empty `workspace_symbols` or workspace `diagnostics`:** Many language servers populate symbol indexes or push diagnostics lazily after project files are opened or indexed.

## 9. Security

- **No shell spawning:** Server binaries are spawned directly via `node:child_process.spawn(..., { shell: false })`.
- **Workspace trust:** Workspace-level `lsp.servers` settings are ignored/rejected in untrusted workspaces.
- **Environment sanitization:** M31A API keys, secrets, tokens, and dangerous dynamic-linker/runtime loader variables (`NODE_OPTIONS`, `LD_PRELOAD`, `PYTHONPATH`, etc.) are stripped from child environments.
- **Path & URI boundaries:** Inputs are validated through `WorkspaceContext`, `Config.validatePathAccess`, and symlink realpath checks. Non-`file://` URIs are rejected, and server-returned locations outside authorized readable workspace roots are redacted (`redactedExternalCount`).
- **Read-only & preview-only:** `code_actions` never runs server commands, `rename_preview` never edits files, and server-initiated `workspace/applyEdit` requests are rejected.

## 10. Limitations

- Language intelligence quality and method coverage depend entirely on the installed external language server.
- Operations requiring server-specific extensions outside standard LSP 3.17 are not exposed.
- Server-initiated `workspace/applyEdit` and command execution remain disabled by design; apply proposed changes with M31A's standard editing tools (`replace`, `write_file`, `apply_patch`) under normal approval controls.
