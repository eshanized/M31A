---
title: Concepts
description: A map of the ideas that make up the M31A runtime, from the agent loop to model resolution.
---

This section explains **how M31A works**, rather than how to operate it. The
user-facing guides cover commands and settings; these pages follow the data
through the runtime and name the source files that implement each stage.

Start with the [agent loop](/en/concepts/agent-loop): it is the spine that connects
prompt assembly, the NIM request, streamed events, tool execution, and session
persistence.

## Concept map

| Concept | Question it answers | Main implementation |
| --- | --- | --- |
| [Agent loop](/en/concepts/agent-loop) | How does a prompt become a response, and then another request? | `packages/core/src/core/m31aChat.ts`, `packages/core/src/core/turn.ts` |
| [Context lifecycle](/en/concepts/context-lifecycle) | What context is loaded, compacted, distilled, masked, or narrated? | `packages/core/src/context/`, `packages/core/src/utils/memoryDiscovery.ts` |
| [Tool execution](/en/concepts/tool-execution) | How is a tool call discovered, authorized, run, and reported back? | `packages/core/src/scheduler/`, `packages/core/src/tools/` |
| [Policy evaluation](/en/concepts/policy-evaluation) | Which rule wins when trust, modes, allowlists, and admin rules disagree? | `packages/core/src/policy/` |
| [Session storage](/en/concepts/session-storage) | Where are conversations and checkpoints written, and how are they found? | `packages/core/src/services/chatRecordingService.ts`, `packages/core/src/services/sessionSearchIndex.ts` |
| [Extension model](/en/concepts/extension-model) | What is the difference between an extension, a skill, an MCP server, a hook, and a command? | `packages/cli/src/config/extension-manager.ts`, `packages/core/src/utils/extensionLoader.ts` |
| [Model resolution](/en/concepts/model-resolution) | How does an alias become a concrete NIM model ID, with what config and fallback? | `packages/core/src/services/modelConfigService.ts` |
| [Engineering lifecycle](/en/concepts/engineering-lifecycle) | How does `.m31a/.space/` separate specs from runtime state, fingerprint validation, and gate human acceptance? | `packages/core/src/engineering/` |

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

[Extensions](/en/concepts/extension-model) cut across every layer: they contribute
skills, tools, hooks, policies, commands, themes, and context files. They are
loaded before the agent loop starts so that the loop sees a fully assembled
tool registry and policy engine.

## Read in this order

1. [Agent loop](/en/concepts/agent-loop) — the end-to-end request cycle.
2. [Context lifecycle](/en/concepts/context-lifecycle) — what goes into the prompt.
3. [Tool execution](/en/concepts/tool-execution) and
   [Policy evaluation](/en/concepts/policy-evaluation) — how calls are authorized.
4. [Session storage](/en/concepts/session-storage) — what survives after the run.
5. [Extension model](/en/concepts/extension-model) and
   [Model resolution](/en/concepts/model-resolution) — how the runtime is customized.
6. [Engineering lifecycle](/en/concepts/engineering-lifecycle) — how persistent
   specs, verification fingerprints, and acceptance gates govern delivery.

## When you need the guides instead

- To change behavior, see [Configuration](/en/guides/configuration) and the
  [Settings reference](/en/reference/settings).
- To authorize tools interactively, see
  [Approval modes and policies](/en/guides/approval-modes).
- To add capabilities, see the guides for
  [MCP](/en/guides/mcp), [Skills](/en/guides/skills),
  [Hooks](/en/guides/hooks), and
  [Extensions](/en/guides/extensions).
- To script the agent, see [Headless mode](/en/guides/headless-mode).
- To learn the package layout, see
  [Architecture](/en/reference/architecture).

## Hands-on practice

The [Tutorials index](/en/tutorials) turns these concepts into
exercises: reviewing a diff, building an MCP server, authoring a skill or hook,
packaging an extension, running CI, using worktrees, adding a provider, and
hardening a sandbox.

## Next steps

- Follow the [agent loop](/en/concepts/agent-loop) from prompt to persistence.
- Then choose a [tutorial](/en/tutorials) to apply the concepts.
