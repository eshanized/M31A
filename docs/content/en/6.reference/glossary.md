---
title: Glossary
description: Definitions of terms used throughout the M31A documentation.
---

## A

**ACP (Agent Client Protocol)** — A structured JSON-RPC stdio bridge that lets
IDE clients drive M31A. Enabled with `--acp`. See [ACP](/en/guides/acp).

**Agent loop** — The cycle of assembling context, requesting a model response,
executing tool calls, and persisting results until the task is complete. See
[Agent loop](/en/concepts/agent-loop).

**Approval mode** — The interactive default for tool confirmation: `default`,
`auto_edit`, `yolo`, or `plan`. See [Approval modes](/en/guides/approval-modes).

## C

**Checkpoint** — A recorded point in a session that can be restored or rewound
to. See [Sessions and context](/en/guides/sessions-and-context).

**Context compression** — Automatic reduction of conversation history as the
context window fills. See [Context lifecycle](/en/concepts/context-lifecycle).

**Conseca** — Experimental context-aware safety checker enabled via
`security.enableConseca` that generates and enforces per-turn policies.

## E

**Engineering Workspace (`.m31a/.space/`)** — Project-local directory storing
specifications, research, ADRs, milestone maps, and Work Packages, paired with
machine-readable lifecycle state. See
[Engineering Workspace](/en/guides/engineering-workspace).

**Extension** — A packaged bundle of commands, skills, agents, MCP servers,
hooks, policies, and themes. See [Extensions](/en/guides/extensions).

## H

**Hook** — A command executed at a defined lifecycle event, receiving JSON on
stdin and returning JSON on stdout. See [Hooks](/en/guides/hooks).

## I

**Impact Analysis (M31A Impact)** — Native static dependency, Git diff blast
radius, and LCOV test-coverage engine exposed via `impact_analysis` and
`/impact`. See [Impact Analysis](/en/guides/impact-analysis).

## L

**LSP (Native LSP)** — Built-in stdio Language Server Protocol client used by
the `lsp` tool for live definitions, references, diagnostics, and rename
previews. See [Native LSP](/en/guides/lsp).

## M

**M31A.md** — A Markdown file containing durable project instructions that are
loaded into the agent's context. See [Configuration](/en/guides/configuration).

**MCP (Model Context Protocol)** — A protocol for connecting external tools,
resources, and prompts to the agent. See [MCP](/en/guides/mcp).

## P

**Policy engine** — The core component that evaluates declarative rules to
allow or deny tool invocations. See [Policy evaluation](/en/concepts/policy-evaluation).

**Plan Mode** — A read-only approval mode in which writes and shell commands are
blocked.

## S

**Skill** — A reusable instruction package defined by a `SKILL.md` file with
front matter. See [Skills](/en/guides/skills).

**Sandbox** — An isolation boundary: macOS Seatbelt profile or a container
runtime such as Docker or Podman. See [Sandboxing](/en/guides/sandboxing).

**Session** — A recorded conversation with metadata, checkpoints, and message
history. See [Session storage](/en/concepts/session-storage).

## T

**Tool** — A typed capability the agent can call, such as `read_file`,
`grep_search`, or `run_shell_command`. See [Built-in tools](/en/guides/tools).

**Trust** — The workspace gate that must be satisfied before file and shell
tools act freely.

## W

**Work Package** — A scoped unit of delivery under
`.m31a/.space/delivery/work-packages/` linking requirements, ownership, and
acceptance criteria. See [Engineering lifecycle](/en/concepts/engineering-lifecycle).

## Next steps

Browse the [CLI reference](/en/reference/cli) and [Settings reference](/en/reference/settings).
