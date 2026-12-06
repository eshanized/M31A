---
title: Native LSP (Language Server Protocol)
description: M31A কীভাবে ইনস্টল করা stdio ভাষা সার্ভারের সঙ্গে IDE-নিরপেক্ষ সেম্যান্টিক কোড ইন্টেলিজেন্স দেয়।
---

M31A-তে `@m31a/core`-এর মধ্যে একটি প্রথম-শ্রেণির, IDE-নিরপেক্ষ Language Server Protocol (LSP) ক্লায়েন্ট রয়েছে। বিল্ট-ইন `lsp` টুলের মাধ্যমে এজেন্ট এটি ব্যবহার করতে পারে।

## ১. আর্কিটেকচার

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

Native LSP, [M31A Impact](./impact-analysis.md)-এর পাশাপাশি কাজ করে; এটি Impact-কে প্রতিস্থাপন করে না:

- **Native LSP (`lsp`)** ব্যবহার করুন টাইপ চেকিং, কম্পাইলার ডায়াগনস্টিকস, সেম্যান্টিক definition/reference, implementation, call hierarchy, completion এবং rename preview-এর জন্য।
- **M31A Impact (`impact_analysis`)** ব্যবহার করুন নির্ধারিত static dependency graph, transitive blast radius, Git diff impact এবং test-association বিশ্লেষণের জন্য।

## ২. ইনস্টলেশনের পূর্বশর্ত

M31A ভাষা সার্ভারের বাইনারি **বান্ডল করে না বা স্বয়ংক্রিয়ভাবে ইনস্টল করে না**।

প্রতিটি ভাষার জন্য নিচের তিনটি পৃথক অবস্থা বুঝে নিন:

১. **Preset / configured:** `lsp.servers`-এর অধীনে একটি launch configuration রয়েছে (অথবা `lsp.usePresets` `true` হলে built-in preset রয়েছে)। শুধু preset থাকলেই ভাষাটি কাজ করবে না।
২. **Installed:** কনফিগার করা বাইনারিটি `PATH`-এ অথবা নির্দিষ্ট executable path-এ রয়েছে এবং ব্যবহারকারীর দ্বারা চালানো যায়।
৩. **Initialized:** কোনো অপারেশনের প্রয়োজন হলে M31A lazy পদ্ধতিতে প্রক্রিয়াটি চালু করে এবং LSP `initialize` / `initialized` handshake সম্পন্ন করে।

Executable না পাওয়া গেলে `lsp` একটি কার্যকর `EXECUTABLE_NOT_FOUND` ত্রুটি ফেরত দেয়, যেখানে কোন বাইনারি ইনস্টল বা কনফিগার করতে হবে তা জানানো হয়।

## ৩. Language-server কনফিগারেশন

ইউজার অথবা trusted workspace-এর `settings.json` ফাইলে `lsp` key-এর অধীনে Native LSP কনফিগার করুন:

| সেটিং | ধরন | ডিফল্ট | বিবরণ |
| --- | --- | --- | --- |
| `lsp.enabled` | `boolean` | `true` | Native LSP সমর্থন চালু বা বন্ধ করে। |
| `lsp.requestTimeoutMs` | `number` | `15000` | প্রতি request-এর timeout, মিলিসেকেন্ডে (`1000`–`120000`)। |
| `lsp.startupTimeoutMs` | `number` | `30000` | Startup এবং `initialize` timeout, মিলিসেকেন্ডে (`1000`–`180000`)। |
| `lsp.maxConcurrentServers` | `number` | `4` | প্রতি session-এ সর্বোচ্চ সমান্তরাল server process (`1`–`16`)। |
| `lsp.usePresets` | `boolean` | `true` | Built-in launch preset (`typescript`, `rust`, `python`, `go`, `cpp`) অন্তর্ভুক্ত করে। |
| `lsp.servers` | `object` | `{}` | Server ID থেকে `LspServerConfig`-এর mapping। |

`lsp.servers`-এর প্রতিটি entry-তে নিম্নলিখিত field থাকতে পারে:

- `command` (`string`): executable-এর নাম অথবা absolute/relative path; shell syntax নয়।
- `args` (`string[]`): `spawn()`-এ আলাদাভাবে পাঠানো CLI argument।
- `extensions` (`string[]`): এই server-এ পাঠানো file extension, যেমন `['.ts', '.tsx']`।
- `rootMarkers` (`string[]`): অনুমোদিত workspace root-এর ভিতরে project root শনাক্ত করার marker।
- `languageIds` (`Record<string, string>`): ঐচ্ছিক per-extension LSP `languageId` override।
- `env` (`Record<string, string>`): sanitized child environment-এ যোগ করা non-sensitive environment variable।
- `cwd` (`string`): ঐচ্ছিক working-directory override।
- `initializationOptions` (`object`): `initialize.initializationOptions`-এ পাঠানো payload।
- `settings` (`object`): `workspace/configuration` এবং `workspace/didChangeConfiguration`-এর জন্য ফেরত দেওয়া setting।
- `enabled` (`boolean`): এই server entry চালু বা বন্ধ করে; built-in preset-ও বন্ধ করা যায়।

## ৪. কনফিগারেশনের উদাহরণ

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

## ৫. Built-in preset এবং server-এর প্রয়োজনীয়তা

`lsp.usePresets` `true` হলে M31A নিচের launch preset-গুলো দেয়:

| Preset ID | ডিফল্ট command ও args | Extension | Root marker | বাহ্যিক পূর্বশর্ত |
| --- | --- | --- | --- | --- |
| `typescript` | `typescript-language-server --stdio` | `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs` | `tsconfig.json`, `jsconfig.json`, `package.json` | `typescript-language-server` + `typescript` |
| `rust` | `rust-analyzer` | `.rs` | `Cargo.toml`, `rust-project.json` | `rust-analyzer` |
| `python` | `pyright-langserver --stdio` | `.py`, `.pyi` | `pyproject.toml`, `setup.py`, `setup.cfg`, `pyrightconfig.json` | `pyright` |
| `go` | `gopls serve` | `.go` | `go.mod`, `go.work` | `gopls` |
| `cpp` | `clangd` | `.c`, `.cc`, `.cpp`, `.cxx`, `.h`, `.hh`, `.hpp`, `.hxx` | `compile_commands.json`, `CMakeLists.txt`, `meson.build` | `clangd` |

`lsp.servers`-এ user-defined entry-গুলো custom field overwrite না করে merge হয়। ``"enabled": false` দিয়ে যেকোনো preset বন্ধ করা যায়।

## ৬. Tool operation-এর উদাহরণ

সব line এবং character position **১-ভিত্তিক**:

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

## ৭. একাধিক workspace-এ আচরণ

- Server instance-গুলো `(serverId, workspaceRoot)` key দিয়ে আলাদা থাকে। ফলে পৃথক repository, `--include-directories` এবং বিচ্ছিন্ন `agent_team` worktree-এর LSP state একে অপরের সঙ্গে ভাগ হয় না।
- Root-marker discovery file-এর directory থেকে উপরের দিকে খোঁজে এবং অনুমোদিত `WorkspaceContext` boundary-তে গিয়ে থামে।
- `WorkspaceContext` থেকে কোনো directory সরালে অবশিষ্ট workspace root-এর বাইরে থাকা root-এ চালু LSP server-গুলো prune করা হয়।

## ৮. সমস্যা সমাধান

- **`EXECUTABLE_NOT_FOUND`:** Language server binary ইনস্টল করুন এবং `PATH`-এ আছে কি না নিশ্চিত করুন; অথবা `lsp.servers.<id>.command`-এ নির্দিষ্ট binary path দিন।
- **`CAPABILITY_UNSUPPORTED`:** সক্রিয় language server ওই LSP method সমর্থনের কথা জানায়নি। উদাহরণস্বরূপ, কিছু server `workspace/diagnostic` বা `callHierarchy` বাস্তবায়ন করে না।
- **`UNTRUSTED_WORKSPACE`:** Workspace folder trusted না হওয়া পর্যন্ত workspace-এ কনফিগার করা `lsp.servers` entry block থাকবে।
- **ফাঁকা `workspace_symbols` বা workspace `diagnostics`:** অনেক language server project file খোলা বা index করার পরে ধীরে ধীরে symbol index বা push diagnostic তৈরি করে।

## ৯. নিরাপত্তা

- **Shell ছাড়াই process চালু:** Server binary সরাসরি `node:child_process.spawn(..., { shell: false })` দিয়ে চালু হয়।
- **Workspace trust:** Untrusted workspace-এ workspace-level `lsp.servers` setting উপেক্ষা বা প্রত্যাখ্যান করা হয়।
- **Environment sanitization:** M31A API key, secret, token এবং বিপজ্জনক dynamic-linker/runtime-loader variable (`NODE_OPTIONS`, `LD_PRELOAD`, `PYTHONPATH` ইত্যাদি) child environment থেকে সরিয়ে ফেলা হয়।
- **Path ও URI boundary:** Input `WorkspaceContext`, `Config.validatePathAccess` এবং symlink realpath check দিয়ে যাচাই হয়। `file://` ছাড়া অন্য URI প্রত্যাখ্যান করা হয় এবং অনুমোদিত readable workspace root-এর বাইরে থাকা server-returned location redacted হয় (`redactedExternalCount`)।
- **Read-only ও preview-only:** `code_actions` server command চালায় না, `rename_preview` file edit করে না এবং server-initiated `workspace/applyEdit` request প্রত্যাখ্যান করা হয়।

## ১০. সীমাবদ্ধতা

- Language intelligence-এর মান এবং method coverage সম্পূর্ণভাবে ইনস্টল করা বাহ্যিক language server-এর ওপর নির্ভর করে।
- Standard LSP 3.17-এর বাইরে server-specific extension প্রয়োজন এমন operation প্রকাশ করা হয় না।
- Design অনুযায়ী server-initiated `workspace/applyEdit` এবং command execution নিষ্ক্রিয়। প্রস্তাবিত পরিবর্তনগুলো স্বাভাবিক approval control-এর অধীনে M31A-র standard editing tool (`replace`, `write_file`, `apply_patch`) দিয়ে প্রয়োগ করুন।

## পরবর্তী ধাপ

নির্ধারিত dependency graph এবং পরিবর্তনের প্রভাব বিশ্লেষণ সম্পর্কে জানতে [M31A Impact](./impact-analysis.md) দেখুন।