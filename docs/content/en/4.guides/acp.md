---
title: Agent Client Protocol (ACP)
description: Expose M31A to IDE clients over a structured JSON-RPC stdio bridge.
---

The [Agent Client Protocol](https://agentclientprotocol.com/) mode lets an
external client, such as an IDE extension, drive M31A through structured
JSON-RPC messages instead of the terminal UI.

## Start ACP mode

```bash
m31a --acp
```

`--experimental-acp` is a deprecated alias and prints a deprecation notice; use
`--acp` for new integrations. The ACP `initialize` handshake advertises
authentication methods for every built-in provider (`nvidia-nim`, `groq`,
`openrouter`, `tokenrouter`, `orcarouter`, `rapidrouter`, `cloudflare-workers-ai`, `freeai`) plus any
configured custom providers; clients authenticate with the selected provider's
API key (the legacy `nvidia-nim` method id remains valid).

## Transport and protocol

The ACP implementation lives in `packages/cli/src/acp/`:

| Module | Responsibility |
| --- | --- |
| `acpStdioTransport.ts` | Line-delimited JSON (ndjson) over stdin/stdout using Web streams. |
| `acpRpcDispatcher.ts` | `M31aAgent`, the entry point for incoming JSON-RPC methods. |
| `acpSessionManager.ts` | Session creation, loading, and configuration. |
| `acpSession.ts` | Prompt execution, `@path` resolution, tool execution, streaming updates. |
| `acpCommandHandler.ts` | Slash command interception (`about`, `check`, `help`, `init`, `memory`, `restore`). |
| `acpFileSystemService.ts` | Workspace-restricted filesystem access. |
| `acpUtils.ts` | Shared type mappers and Zod schemas. |
| `acpErrors.ts` | ACP-compliant error mapping. |

## Capabilities

- Multiple concurrent sessions with isolated state.
- Streaming updates back to the client as the agent works.
- Workspace-boundary enforcement for filesystem reads and writes.
- Capability-aware file discovery: the pinned `@agentclientprotocol/sdk`
  exposes `fs.readTextFile` and `fs.writeTextFile` only (no native directory
  listing or glob RPC). For ACP-managed workspace roots:
  - When the client advertises both `fs.readTextFile` and `terminal`, M31A
    enables `glob` through permission-gated read-only execution on the client
    terminal (`connection.requestPermission` + `connection.createTerminal`),
    requiring `node` on the client host. Discovery is bounded by depth (`64`),
    entries (`10,000`), output size (`8 MiB`), execution timeout (`30s`
    default), and `AbortSignal`.
  - When `terminal` is unavailable (or `fs.readTextFile` is enabled without
    terminal authorization), `glob` is withheld from tool declarations and
    prompts and returns `UNSUPPORTED_BACKEND_CAPABILITY` (`ENOTSUP`) rather
    than falling back to the M31A host filesystem.
  - `list_directory` (`stat`/`readdir`) is withheld for ACP-managed paths.
  - Out-of-root and `~/.m31a` application-owned paths continue to route to the
    configured local fallback backend.
- Slash commands sent through ACP prompts: `/about`, `/check`, `/help`,
  `/init`, `/memory`, and `/restore`.
- Session resume and load.

## Client checklist

1. Spawn `m31a --acp` as a child process with piped stdio.
2. Exchange initialization messages and negotiate capabilities.
3. Create a session for each workspace.
4. Send prompts and consume streamed updates.
5. Respect tool approval and workspace trust responses.

Do not write log or diagnostic output to stdout in an ACP integration; use
stderr or a file. Stdout is reserved for protocol messages.

## Next steps

- [Headless mode](/en/guides/headless-mode) for the simpler one-shot script path.
- [Telegram Remote Assistant](/en/integrations/telegram-remote-assistant) for controlling M31A's ACP runtime remotely via Telegram Serverless or Self-Hosted Cloud Relay.
