---
id: glossary
title: Glossary
sidebar_label: Glossary
description: Definitions of terms used throughout the M31A documentation.
---

## A

**ACP (Agent Client Protocol)** — A structured JSON-RPC stdio bridge that lets
IDE clients drive M31A. Enabled with `--acp`. See [ACP](../guides/acp.md).

**Agent loop** — The cycle of assembling context, requesting a model response,
executing tool calls, and persisting results until the task is complete. See
[Agent loop](../concepts/agent-loop.md).

**Approval mode** — The interactive default for tool confirmation: `default`,
`auto_edit`, `yolo`, or `plan`. See [Approval modes](../guides/approval-modes.md).

## C

**Checkpoint** — A recorded point in a session that can be restored or rewound
to. See [Sessions and context](../guides/sessions-and-context.md).

**Context compression** — Automatic reduction of conversation history as the
context window fills. See [Context lifecycle](../concepts/context-lifecycle.md).

## E

**Extension** — A packaged bundle of commands, skills, agents, MCP servers,
hooks, policies, and themes. See [Extensions](../guides/extensions.md).

## H

**Hook** — A command executed at a defined lifecycle event, receiving JSON on
stdin and returning JSON on stdout. See [Hooks](../guides/hooks.md).

## M

**M31A.md** — A Markdown file containing durable project instructions that are
loaded into the agent's context. See [Configuration](../guides/configuration.md).

**MCP (Model Context Protocol)** — A protocol for connecting external tools,
resources, and prompts to the agent. See [MCP](../guides/mcp.md).

## P

**Policy engine** — The core component that evaluates declarative rules to
allow or deny tool invocations. See [Policy evaluation](../concepts/policy-evaluation.md).

**Plan Mode** — A read-only approval mode in which writes and shell commands are
blocked.

## S

**Skill** — A reusable instruction package defined by a `SKILL.md` file with
front matter. See [Skills](../guides/skills.md).

**Sandbox** — An isolation boundary: macOS Seatbelt profile or a container
runtime such as Docker or Podman. See [Sandboxing](../guides/sandboxing.md).

**Session** — A recorded conversation with metadata, checkpoints, and message
history. See [Session storage](../concepts/session-storage.md).

## T

**Tool** — A typed capability the agent can call, such as `read_file`,
`grep_search`, or `run_shell_command`. See [Built-in tools](../guides/tools.md).

**Trust** — The workspace gate that must be satisfied before file and shell
tools act freely.

## Next steps

Browse the [CLI reference](./cli.md) and [Settings reference](./settings.md).
