---
title: Concepts
sidebar_label: Concepts
description: A map of the ideas that make up the M31A runtime, from the agent loop to model resolution.
---

This section explains **how M31A works**, rather than how to operate it. The
user-facing guides cover commands and settings; these pages follow the data
through the runtime and name the source files that implement each stage.

Start with the [agent loop](./agent-loop.md): it is the spine that connects
prompt assembly, the NIM request, streamed events, tool execution, and session
persistence.

## Concept map

| Concept | Question it answers | Main implementation |
| --- | --- | --- |
| [Agent loop](./agent-loop.md) | How does a prompt become a response, and then another request? | `packages/core/src/core/m31aChat.ts`, `packages/core/src/core/turn.ts` |
| [Context lifecycle](./context-lifecycle.md) | What context is loaded, compacted, distilled, masked, or narrated? | `packages/core/src/context/`, `packages/core/src/utils/memoryDiscovery.ts` |
| [Tool execution](./tool-execution.md) | How is a tool call discovered, authorized, run, and reported back? | `packages/core/src/scheduler/`, `packages/core/src/tools/` |
| [Policy evaluation](./policy-evaluation.md) | Which rule wins when trust, modes, allowlists, and admin rules disagree? | `packages/core/src/policy/` |
| [Session storage](./session-storage.md) | Where are conversations and checkpoints written, and how are they found? | `packages/core/src/services/chatRecordingService.ts`, `packages/core/src/services/sessionSearchIndex.ts` |
| [Extension model](./extension-model.md) | What is the difference between an extension, a skill, an MCP server, a hook, and a command? | `packages/cli/src/config/extension-manager.ts`, `packages/core/src/utils/extensionLoader.ts` |
| [Model resolution](./model-resolution.md) | How does an alias become a concrete NIM model ID, with what config and fallback? | `packages/core/src/services/modelConfigService.ts` |

## How the concepts fit together

```text
user prompt
   |
   v
[Context lifecycle] ---- M31A.md, include dirs, compression, masking
   |
   v
[Agent loop] ---- [Model resolution] ---- NVIDIA NIM /chat/completions
   |                                          |
   |                                          v
   |                              streamed text / tool calls
   v
[Tool execution] ---- [Policy evaluation] ---- trust, modes, rules, admin
   |
   v
[Session storage] ---- JSONL records, checkpoints, FTS index
```

[Extensions](./extension-model.md) cut across every layer: they contribute
skills, tools, hooks, policies, commands, themes, and context files. They are
loaded before the agent loop starts so that the loop sees a fully assembled
tool registry and policy engine.

## Read in this order

1. [Agent loop](./agent-loop.md) — the end-to-end request cycle.
2. [Context lifecycle](./context-lifecycle.md) — what goes into the prompt.
3. [Tool execution](./tool-execution.md) and
   [Policy evaluation](./policy-evaluation.md) — how calls are authorized.
4. [Session storage](./session-storage.md) — what survives after the run.
5. [Extension model](./extension-model.md) and
   [Model resolution](./model-resolution.md) — how the runtime is customized.

## When you need the guides instead

- To change behavior, see [Configuration](../guides/configuration.md) and the
  [Settings reference](../reference/settings.md).
- To authorize tools interactively, see
  [Approval modes and policies](../guides/approval-modes.md).
- To add capabilities, see the guides for
  [MCP](../guides/mcp.md), [Skills](../guides/skills.md),
  [Hooks](../guides/hooks.md), and
  [Extensions](../guides/extensions.md).
- To script the agent, see [Headless mode](../guides/headless-mode.md).
- To learn the package layout, see
  [Architecture](../reference/architecture.md).

## Hands-on practice

The [Tutorials index](../tutorials/index.md) turns these concepts into
exercises: reviewing a diff, building an MCP server, authoring a skill or hook,
packaging an extension, running CI, using worktrees, adding a provider, and
hardening a sandbox.

## Next steps

- Follow the [agent loop](./agent-loop.md) from prompt to persistence.
- Then choose a [tutorial](../tutorials/index.md) to apply the concepts.
