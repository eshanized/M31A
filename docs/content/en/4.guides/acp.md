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
`openrouter`, `tokenrouter`, `orcarouter`, `cloudflare-workers-ai`) plus any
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
| `acpCommandHandler.ts` | Slash command interception (`about`, `extensions`, `help`, `init`, `memory`, `restore`, `space`). |
| `acpFileSystemService.ts` | Workspace-restricted filesystem access. |
| `acpUtils.ts` | Shared type mappers and Zod schemas. |
| `acpErrors.ts` | ACP-compliant error mapping. |

## Capabilities

- Multiple concurrent sessions with isolated state.
- Streaming updates back to the client as the agent works.
- Workspace-boundary enforcement for filesystem reads and writes.
- Slash commands sent through ACP prompts: `/about`, `/extensions`, `/help`,
  `/init`, `/memory`, `/restore`, and `/space` (`status` and `init`).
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
- [Engineering Workspace](/en/guides/engineering-workspace) for `/space` workflows over CLI, TUI, and ACP.
- [Telegram Remote Assistant](/en/integrations/telegram-remote-assistant) for controlling M31A's ACP runtime remotely via Telegram Serverless or Self-Hosted Cloud Relay.
