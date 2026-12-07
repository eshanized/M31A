---
title: Native LSP (Language Server Protocol)
description: M31A इंस्टॉल किए गए stdio language servers के साथ सीधे कैसे जुड़ता है और IDE के बिना semantic code intelligence देता है।
---

M31A में `@m31a/core` के भीतर एक native, IDE-independent Language Server Protocol (LSP) client शामिल है। Agent इसे built-in `lsp` tool के माध्यम से उपयोग करता है।

## 1. आर्किटेक्चर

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

Native LSP, [M31A Impact](/hi/guides/impact-analysis) के साथ काम करता है; यह Impact का विकल्प नहीं है:

- **Native LSP (`lsp`)** का उपयोग type checking, compiler diagnostics, semantic definitions/references, implementations, call hierarchies, completions और rename previews के लिए करें।
- **M31A Impact (`impact_analysis`)** का उपयोग deterministic static dependency graphs, transitive blast radius, Git diff impact और test-association analysis के लिए करें।

## 2. इंस्टॉलेशन की आवश्यकताएं

M31A language-server binaries को bundle या अपने-आप install नहीं करता।

हर भाषा के लिए इन तीन अलग-अलग अवस्थाओं को समझें:

1. **Preset / configured:** `lsp.servers` में launch configuration मौजूद है (या `lsp.usePresets` सत्य होने पर built-in preset उपलब्ध है)। केवल preset होने से भाषा काम नहीं करती।
2. **Installed:** Configured binary `PATH` में या configured executable path पर मौजूद है और उपयोगकर्ता उसे चला सकता है।
3. **Initialized:** किसी operation को आवश्यकता होने पर M31A process को lazily spawn करता है और LSP `initialize` / `initialized` handshake पूरा करता है।

Executable न मिलने पर `lsp` actionable `EXECUTABLE_NOT_FOUND` error लौटाता है और बताता है कि कौन-सा binary install या configure करना है।

## 3. Language-server configuration

User या trusted workspace के `settings.json` में `lsp` key के अंतर्गत Native LSP configure करें:

| Setting | Type | Default | विवरण |
| --- | --- | --- | --- |
| `lsp.enabled` | `boolean` | `true` | Native LSP support को सक्षम या अक्षम करता है। |
| `lsp.requestTimeoutMs` | `number` | `15000` | प्रति-request timeout, ms में (`1000`–`120000`)। |
| `lsp.startupTimeoutMs` | `number` | `30000` | Startup और `initialize` timeout, ms में (`1000`–`180000`)। |
| `lsp.maxConcurrentServers` | `number` | `4` | प्रति session अधिकतम concurrent server processes (`1`–`16`)। |
| `lsp.usePresets` | `boolean` | `true` | Built-in launch presets (`typescript`, `rust`, `python`, `go`, `cpp`) शामिल करता है। |
| `lsp.servers` | `object` | `{}` | Server ID से `LspServerConfig` तक का map। |

`lsp.servers` की हर entry में ये fields हो सकते हैं:

- `command` (`string`): Executable का नाम या absolute/relative path (shell syntax नहीं)।
- `args` (`string[]`): CLI arguments जिन्हें `spawn()` में अलग-अलग पास किया जाता है।
- `extensions` (`string[]`): इस server को route की जाने वाली file extensions, जैसे `[".ts", ".tsx"]`।
- `rootMarkers` (`string[]`): Authorized workspace roots के भीतर project root पहचानने वाले markers।
- `languageIds` (`Record<string, string>`): वैकल्पिक per-extension LSP `languageId` overrides।
- `env` (`Record<string, string>`): Sanitized child environment में जोड़े जाने वाले non-sensitive environment variables।
- `cwd` (`string`): वैकल्पिक working-directory override।
- `initializationOptions` (`object`): `initialize.initializationOptions` में भेजा जाने वाला payload।
- `settings` (`object`): `workspace/configuration` और `workspace/didChangeConfiguration` के लिए लौटाई जाने वाली settings।
- `enabled` (`boolean`): इस server entry को enable या disable करता है (built-in presets को भी disable कर सकते हैं)।

## 4. Configuration के उदाहरण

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

## 5. Built-in presets और server की आवश्यकताएं

जब `lsp.usePresets` सत्य हो, M31A ये launch presets उपलब्ध कराता है:

| Preset ID | Default command और args | Extensions | Root markers | External prerequisite |
| --- | --- | --- | --- | --- |
| `typescript` | `typescript-language-server --stdio` | `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs` | `tsconfig.json`, `jsconfig.json`, `package.json` | `typescript-language-server` + `typescript` |
| `rust` | `rust-analyzer` | `.rs` | `Cargo.toml`, `rust-project.json` | `rust-analyzer` |
| `python` | `pyright-langserver --stdio` | `.py`, `.pyi` | `pyproject.toml`, `setup.py`, `setup.cfg`, `pyrightconfig.json` | `pyright` |
| `go` | `gopls serve` | `.go` | `go.mod`, `go.work` | `gopls` |
| `cpp` | `clangd` | `.c`, `.cc`, `.cpp`, `.cxx`, `.h`, `.hh`, `.hpp`, `.hxx` | `compile_commands.json`, `CMakeLists.txt`, `meson.build` | `clangd` |

`lsp.servers` की user-defined entries custom fields को overwrite किए बिना merge होती हैं। किसी भी preset को `"enabled": false` से disable किया जा सकता है।

## 6. Tool operations के उदाहरण

सभी line और character positions **1-based** हैं:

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

## 7. Multi-workspace व्यवहार

- Server instances `(serverId, workspaceRoot)` से key होते हैं, इसलिए अलग repositories, `--include-directories` और isolated `agent_team` worktrees अपनी LSP state साझा नहीं करते।
- Root-marker discovery file की directory से ऊपर की ओर जाती है और authorized `WorkspaceContext` boundary पर रुक जाती है।
- `WorkspaceContext` से directory हटाने पर शेष workspace roots के बाहर rooted language servers भी prune हो जाते हैं।

## 8. समस्या निवारण

- **`EXECUTABLE_NOT_FOUND`:** Language-server binary install करें और जांचें कि वह `PATH` में है; या `lsp.servers.<id>.command` में उसका explicit path दें।
- **`CAPABILITY_UNSUPPORTED`:** Active language server उस LSP method को advertise नहीं करता (उदाहरण के लिए, कुछ servers `workspace/diagnostic` या `callHierarchy` लागू नहीं करते)।
- **`UNTRUSTED_WORKSPACE`:** Workspace folder trusted होने तक workspace-configured `lsp.servers` entries block रहती हैं।
- **खाली `workspace_symbols` या workspace diagnostics:** कई language servers files open या index होने के बाद symbol indexes और push diagnostics भरते हैं।

## 9. सुरक्षा

- **Shell spawning नहीं:** Server binaries सीधे `node:child_process.spawn(..., { shell: false })` से spawn होते हैं।
- **Workspace trust:** Untrusted workspace में workspace-level `lsp.servers` settings को अनदेखा या अस्वीकार किया जाता है।
- **Environment sanitization:** M31A API keys, secrets, tokens और खतरनाक dynamic-linker/runtime-loader variables (`NODE_OPTIONS`, `LD_PRELOAD`, `PYTHONPATH` आदि) child environment से हटाए जाते हैं।
- **Path और URI boundaries:** Inputs को `WorkspaceContext`, `Config.validatePathAccess` और symlink realpath checks से validate किया जाता है। Non-`file://` URIs reject होते हैं और authorized readable workspace roots के बाहर की server-returned locations redact की जाती हैं (`redactedExternalCount`)।
- **Read-only और preview-only:** `code_actions` server commands नहीं चलाता, `rename_preview` files edit नहीं करता और server-initiated `workspace/applyEdit` requests reject होते हैं।

## 10. सीमाएं

- Language intelligence की quality और method coverage पूरी तरह installed external language server पर निर्भर करती है।
- Standard LSP 3.17 से बाहर server-specific extensions की आवश्यकता वाले operations expose नहीं किए जाते।
- Server-initiated `workspace/applyEdit` और command execution design के अनुसार disabled हैं; प्रस्तावित बदलावों को सामान्य approval controls के अंतर्गत M31A के editing tools (`replace`, `write_file`, `apply_patch`) से लागू करें।
