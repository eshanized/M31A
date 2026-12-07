---
title: Native LSP (Language Server Protocol)
description: M31A কীভাবে ইনস্টল করা stdio language server-এর সঙ্গে সরাসরি সংযোগ করে IDE ছাড়াই semantic code intelligence দেয়।
---

M31A-তে `@m31a/core`-এর মধ্যে একটি স্বতন্ত্র Language Server Protocol (LSP) client রয়েছে। এজেন্ট এটি বিল্ট-ইন `lsp` tool-এর মাধ্যমে ব্যবহার করে।

## 1. আর্কিটেকচার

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

Native LSP, [M31A Impact](/bn/guides/impact-analysis)-এর পাশাপাশি কাজ করে; এটি Impact-কে প্রতিস্থাপন করে না:

- **Native LSP (`lsp`)** ব্যবহার করুন type checking, compiler diagnostics, semantic definition/reference, implementation, call hierarchy, completion এবং rename preview-এর জন্য।
- **M31A Impact (`impact_analysis`)** ব্যবহার করুন deterministic static dependency graph, transitive blast radius, Git diff impact এবং test-association analysis-এর জন্য।

## 2. ইনস্টলেশনের পূর্বশর্ত

M31A language-server binary বান্ডল করে না বা স্বয়ংক্রিয়ভাবে ইনস্টল করে না।

প্রতিটি ভাষার ক্ষেত্রে তিনটি আলাদা অবস্থা বুঝুন:

1. **Preset / configured:** `lsp.servers`-এ launch configuration রয়েছে (অথবা `lsp.usePresets` সত্য হলে built-in preset আছে)। শুধু preset থাকলেই ভাষাটি কাজ করবে না।
2. **Installed:** কনফিগার করা binary `PATH`-এ অথবা নির্ধারিত executable path-এ আছে এবং ব্যবহারকারীর দ্বারা চালানো যায়।
3. **Initialized:** কোনো operation-এর প্রয়োজন হলে M31A lazy ভাবে process চালু করে এবং LSP `initialize` / `initialized` handshake সম্পন্ন করে।

Executable না থাকলে `lsp` একটি কার্যকরী `EXECUTABLE_NOT_FOUND` error দেয়, যেখানে কোন binary ইনস্টল বা কনফিগার করতে হবে তা বলা থাকে।

## 3. Language-server configuration

User অথবা trusted workspace-এর `settings.json`-এ `lsp` key-এর অধীনে Native LSP কনফিগার করুন:

| Setting | Type | Default | বিবরণ |
| --- | --- | --- | --- |
| `lsp.enabled` | `boolean` | `true` | Native LSP support চালু বা বন্ধ করে। |
| `lsp.requestTimeoutMs` | `number` | `15000` | প্রতিটি request-এর timeout (ms), সীমা `1000`–`120000`। |
| `lsp.startupTimeoutMs` | `number` | `30000` | Startup ও `initialize` timeout (ms), সীমা `1000`–`180000`। |
| `lsp.maxConcurrentServers` | `number` | `4` | প্রতি session-এ সর্বোচ্চ concurrent server process, সীমা `1`–`16`। |
| `lsp.usePresets` | `boolean` | `true` | Built-in launch preset (`typescript`, `rust`, `python`, `go`, `cpp`) অন্তর্ভুক্ত করে। |
| `lsp.servers` | `object` | `{}` | Server ID থেকে `LspServerConfig`-এর map। |

`lsp.servers`-এর প্রতিটি entry-তে থাকতে পারে:

- `command` (`string`): Executable-এর নাম অথবা absolute/relative path (shell syntax নয়)।
- `args` (`string[]`): `spawn()`-এ আলাদা argument হিসেবে পাঠানো CLI argument।
- `extensions` (`string[]`): এই server-এর জন্য নির্ধারিত file extension, যেমন `[".ts", ".tsx"]`।
- `rootMarkers` (`string[]`): অনুমোদিত workspace root-এর ভেতরে project root শনাক্ত করার marker।
- `languageIds` (`Record<string, string>`): ঐচ্ছিক extension-ভিত্তিক LSP `languageId` override।
- `env` (`Record<string, string>`): sanitized child environment-এ যোগ করা non-sensitive environment variable।
- `cwd` (`string`): ঐচ্ছিক working-directory override।
- `initializationOptions` (`object`): `initialize.initializationOptions`-এ পাঠানো payload।
- `settings` (`object`): `workspace/configuration` এবং `workspace/didChangeConfiguration`-এর জন্য ফেরত দেওয়া settings।
- `enabled` (`boolean`): এই server entry চালু বা বন্ধ করে (built-in preset-ও বন্ধ করা যায়)।

## 4. কনফিগারেশনের উদাহরণ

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

## 5. Built-in preset এবং server-এর প্রয়োজনীয়তা

`lsp.usePresets` সত্য হলে M31A নিচের launch preset দেয়:

| Preset ID | Default command ও args | Extensions | Root markers | External prerequisite |
| --- | --- | --- | --- | --- |
| `typescript` | `typescript-language-server --stdio` | `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs` | `tsconfig.json`, `jsconfig.json`, `package.json` | `typescript-language-server` + `typescript` |
| `rust` | `rust-analyzer` | `.rs` | `Cargo.toml`, `rust-project.json` | `rust-analyzer` |
| `python` | `pyright-langserver --stdio` | `.py`, `.pyi` | `pyproject.toml`, `setup.py`, `setup.cfg`, `pyrightconfig.json` | `pyright` |
| `go` | `gopls serve` | `.go` | `go.mod`, `go.work` | `gopls` |
| `cpp` | `clangd` | `.c`, `.cc`, `.cpp`, `.cxx`, `.h`, `.hh`, `.hpp`, `.hxx` | `compile_commands.json`, `CMakeLists.txt`, `meson.build` | `clangd` |

`lsp.servers`-এর user-defined entry custom field অক্ষত রেখে merge হয়। যেকোনো preset-এ `"enabled": false` দিয়ে সেটি বন্ধ করা যায়।

## 6. Tool operation-এর উদাহরণ

সব line এবং character position **1-based**:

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

## 7. একাধিক workspace-এর আচরণ

- Server instance `(serverId, workspaceRoot)` অনুযায়ী key করা হয়। ফলে আলাদা repository, `--include-directories` এবং isolated `agent_team` worktree-এর LSP state একে অপরের সঙ্গে share হয় না।
- Root-marker discovery file-এর directory থেকে parent directory-তে ওঠে এবং অনুমোদিত `WorkspaceContext` boundary-তে গিয়ে থামে।
- `WorkspaceContext` থেকে কোনো directory সরালে অবশিষ্ট workspace root-এর বাইরে থাকা language server-ও prune হয়।

## 8. সমস্যা সমাধান

- **`EXECUTABLE_NOT_FOUND`:** Language-server binary ইনস্টল করে `PATH`-এ আছে কি না নিশ্চিত করুন, অথবা `lsp.servers.<id>.command`-এ সম্পূর্ণ binary path দিন।
- **`CAPABILITY_UNSUPPORTED`:** সক্রিয় language server ওই LSP method support করে না (যেমন কিছু server `workspace/diagnostic` বা `callHierarchy` দেয় না)।
- **`UNTRUSTED_WORKSPACE`:** Workspace folder trusted না হওয়া পর্যন্ত workspace-এ কনফিগার করা `lsp.servers` entry block থাকে।
- **খালি `workspace_symbols` বা workspace diagnostics:** অনেক language server file খোলা বা index করার পরে symbol index ও push diagnostics তৈরি করে।

## 9. নিরাপত্তা

- **Shell ছাড়া process চালু:** Server binary সরাসরি `node:child_process.spawn(..., { shell: false })` দিয়ে চালু হয়।
- **Workspace trust:** Untrusted workspace-এ workspace-level `lsp.servers` setting উপেক্ষা বা প্রত্যাখ্যান করা হয়।
- **Environment sanitization:** M31A API key, secret, token এবং বিপজ্জনক dynamic-linker/runtime-loader variable (`NODE_OPTIONS`, `LD_PRELOAD`, `PYTHONPATH` ইত্যাদি) child environment থেকে সরানো হয়।
- **Path ও URI boundary:** Input `WorkspaceContext`, `Config.validatePathAccess` এবং symlink realpath check দিয়ে যাচাই হয়। `file://` নয় এমন URI প্রত্যাখ্যান করা হয়; অনুমোদিত readable workspace root-এর বাইরের server-returned location redact করা হয় (`redactedExternalCount`)।
- **Read-only ও preview-only:** `code_actions` server command চালায় না, `rename_preview` file edit করে না এবং server-initiated `workspace/applyEdit` request প্রত্যাখ্যান করা হয়।

## 10. সীমাবদ্ধতা

- Language intelligence-এর গুণমান এবং method coverage সম্পূর্ণভাবে ইনস্টল করা external language server-এর ওপর নির্ভর করে।
- Standard LSP 3.17-এর বাইরে server-specific extension প্রয়োজন এমন operation প্রকাশ করা হয় না।
- Server-initiated `workspace/applyEdit` এবং command execution ইচ্ছাকৃতভাবে বন্ধ। প্রস্তাবিত পরিবর্তন স্বাভাবিক approval control-এর অধীনে M31A-এর editing tool (`replace`, `write_file`, `apply_patch`) দিয়ে প্রয়োগ করুন।
