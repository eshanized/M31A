---
title: Native LSP (Language Server Protocol)
description: M31A इंस्टॉल किए गए stdio भाषा सर्वरों के साथ IDE-स्वतंत्र सिमेंटिक कोड इंटेलिजेंस कैसे प्रदान करता है।
---

M31A में `@m31a/core` के भीतर एक प्रथम-श्रेणी का, IDE-स्वतंत्र Language Server Protocol (LSP) क्लाइंट शामिल है। एजेंट इसे बिल्ट-इन `lsp` टूल के माध्यम से उपयोग कर सकता है।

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

Native LSP, [M31A Impact](./impact-analysis.md) के साथ काम करता है; यह Impact का स्थान नहीं लेता:

- टाइप चेकिंग, compiler diagnostics, semantic definitions/references, implementations, call hierarchies, completions और rename previews के लिए **Native LSP (`lsp`)** का उपयोग करें।
- निर्धारित static dependency graphs, transitive blast radius, Git diff impact और test-association विश्लेषण के लिए **M31A Impact (`impact_analysis`)** का उपयोग करें।

## 2. इंस्टॉलेशन की आवश्यकताएँ

M31A भाषा-सर्वर बाइनरी को **बंडल नहीं करता और न ही अपने-आप इंस्टॉल करता है**।

हर भाषा के लिए इन तीन अलग-अलग स्थितियों को समझें:

1. **Preset / configured:** `lsp.servers` के अंतर्गत launch configuration मौजूद है (या `lsp.usePresets` `true` होने पर built-in preset उपलब्ध है)। केवल preset होने से भाषा काम नहीं करने लगती।
2. **Installed:** कॉन्फ़िगर की गई बाइनरी `PATH` में या बताए गए executable path पर मौजूद है और उपयोगकर्ता उसे चला सकता है।
3. **Initialized:** किसी operation को आवश्यकता होने पर M31A lazily process शुरू करता है और LSP `initialize` / `initialized` handshake पूरा करता है।

Executable न मिलने पर `lsp` एक उपयोगी `EXECUTABLE_NOT_FOUND` error लौटाता है, जिसमें बताया जाता है कि किस बाइनरी को इंस्टॉल या कॉन्फ़िगर करना है।

## 3. Language-server कॉन्फ़िगरेशन

यूज़र या trusted workspace की `settings.json` फ़ाइल में `lsp` key के अंतर्गत Native LSP कॉन्फ़िगर करें:

| सेटिंग | प्रकार | डिफ़ॉल्ट | विवरण |
| --- | --- | --- | --- |
| `lsp.enabled` | `boolean` | `true` | Native LSP समर्थन को चालू या बंद करता है। |
| `lsp.requestTimeoutMs` | `number` | `15000` | प्रत्येक request का timeout, मिलीसेकंड में (`1000`–`120000`)। |
| `lsp.startupTimeoutMs` | `number` | `30000` | Startup और `initialize` timeout, मिलीसेकंड में (`1000`–`180000`)। |
| `lsp.maxConcurrentServers` | `number` | `4` | प्रति session अधिकतम concurrent server processes (`1`–`16`)। |
| `lsp.usePresets` | `boolean` | `true` | Built-in launch presets (`typescript`, `rust`, `python`, `go`, `cpp`) शामिल करता है। |
| `lsp.servers` | `object` | `{}` | Server ID से `LspServerConfig` का mapping। |

`lsp.servers` की प्रत्येक entry में ये fields हो सकते हैं:

- `command` (`string`): executable का नाम या absolute/relative path; इसमें shell syntax न दें।
- `args` (`string[]`): CLI arguments जिन्हें `spawn()` में अलग-अलग पास किया जाता है।
- `extensions` (`string[]`): इस server को भेजे जाने वाले file extensions, जैसे `['.ts', '.tsx']`।
- `rootMarkers` (`string[]`): अधिकृत workspace roots के भीतर project root पहचानने वाले markers।
- `languageIds` (`Record<string, string>`): वैकल्पिक per-extension LSP `languageId` overrides।
- `env` (`Record<string, string>`): sanitized child environment में जोड़े जाने वाले non-sensitive environment variables।
- `cwd` (`string`): वैकल्पिक working-directory override।
- `initializationOptions` (`object`): `initialize.initializationOptions` में भेजा जाने वाला payload।
- `settings` (`object`): `workspace/configuration` और `workspace/didChangeConfiguration` के लिए लौटाई जाने वाली settings।
- `enabled` (`boolean`): इस server entry को चालू या बंद करता है; built-in presets को भी बंद किया जा सकता है।

## 4. कॉन्फ़िगरेशन के उदाहरण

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

## 5. Built-in presets और server की आवश्यकताएँ

`lsp.usePresets` `true` होने पर M31A ये launch presets उपलब्ध कराता है:

| Preset ID | डिफ़ॉल्ट command और args | Extensions | Root markers | बाहरी आवश्यकता |
| --- | --- | --- | --- | --- |
| `typescript` | `typescript-language-server --stdio` | `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs` | `tsconfig.json`, `jsconfig.json`, `package.json` | `typescript-language-server` + `typescript` |
| `rust` | `rust-analyzer` | `.rs` | `Cargo.toml`, `rust-project.json` | `rust-analyzer` |
| `python` | `pyright-langserver --stdio` | `.py`, `.pyi` | `pyproject.toml`, `setup.py`, `setup.cfg`, `pyrightconfig.json` | `pyright` |
| `go` | `gopls serve` | `.go` | `go.mod`, `go.work` | `gopls` |
| `cpp` | `clangd` | `.c`, `.cc`, `.cpp`, `.cxx`, `.h`, `.hh`, `.hpp`, `.hxx` | `compile_commands.json`, `CMakeLists.txt`, `meson.build` | `clangd` |

`lsp.servers` में user-defined entries custom fields को overwrite किए बिना merge होती हैं। ``"enabled": false` करके किसी भी preset को बंद किया जा सकता है।

## 6. Tool operation के उदाहरण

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

## 7. Multiple workspace में व्यवहार

- Server instances को `(serverId, workspaceRoot)` key के आधार पर अलग रखा जाता है। इसलिए अलग repositories, `--include-directories` और isolated `agent_team` worktrees की LSP state साझा नहीं होती।
- Root-marker discovery file की directory से ऊपर की ओर खोज करता है और अधिकृत `WorkspaceContext` boundary पर रुक जाता है।
- `WorkspaceContext` से directory हटाने पर शेष workspace roots के बाहर स्थित root पर चल रहे language servers prune कर दिए जाते हैं।

## 8. समस्या निवारण

- **`EXECUTABLE_NOT_FOUND`:** Language-server binary इंस्टॉल करें और पुष्टि करें कि वह `PATH` में है; या `lsp.servers.<id>.command` में स्पष्ट binary path दें।
- **`CAPABILITY_UNSUPPORTED`:** सक्रिय language server ने उस LSP method के समर्थन की घोषणा नहीं की। उदाहरण के लिए, कुछ servers `workspace/diagnostic` या `callHierarchy` लागू नहीं करते।
- **`UNTRUSTED_WORKSPACE`:** Workspace folder trusted होने तक workspace-configured `lsp.servers` entries block रहेंगी।
- **खाली `workspace_symbols` या workspace `diagnostics`:** कई language servers project files खुलने या index होने के बाद धीरे-धीरे symbol indexes या push diagnostics तैयार करते हैं।

## 9. सुरक्षा

- **Shell के बिना process शुरू करना:** Server binaries सीधे `node:child_process.spawn(..., { shell: false })` से शुरू की जाती हैं।
- **Workspace trust:** Untrusted workspaces में workspace-level `lsp.servers` settings को अनदेखा या अस्वीकार किया जाता है।
- **Environment sanitization:** M31A API keys, secrets, tokens और खतरनाक dynamic-linker/runtime-loader variables (`NODE_OPTIONS`, `LD_PRELOAD`, `PYTHONPATH` आदि) child environment से हटा दिए जाते हैं।
- **Path और URI boundaries:** Inputs को `WorkspaceContext`, `Config.validatePathAccess` और symlink realpath checks के माध्यम से validate किया जाता है। `file://` के अलावा अन्य URIs अस्वीकार किए जाते हैं, और अधिकृत readable workspace roots के बाहर server-returned locations redacted कर दी जाती हैं (`redactedExternalCount`)।
- **Read-only और preview-only:** `code_actions` server commands नहीं चलाता, `rename_preview` files संपादित नहीं करता और server-initiated `workspace/applyEdit` requests अस्वीकार की जाती हैं।

## 10. सीमाएँ

- Language intelligence की गुणवत्ता और method coverage पूरी तरह इंस्टॉल किए गए external language server पर निर्भर करती है।
- Standard LSP 3.17 के बाहर server-specific extensions की आवश्यकता वाले operations उपलब्ध नहीं कराए जाते।
- डिज़ाइन के अनुसार server-initiated `workspace/applyEdit` और command execution बंद हैं; प्रस्तावित बदलावों को सामान्य approval controls के अंतर्गत M31A के standard editing tools (`replace`, `write_file`, `apply_patch`) से लागू करें।

## अगले चरण

निर्धारित dependency graphs और बदलावों के प्रभाव का विश्लेषण जानने के लिए [M31A Impact](./impact-analysis.md) देखें।