---
title: Tutorials
description: Hands-on exercises for reviewing code, extending M31A, scripting CI, and working safely in parallel or sandboxed environments.
---

These tutorials are task-oriented. Each one starts from a working M31A install,
builds something concrete, and ends with a verification step.

If you have not installed M31A yet, start with
[Installation](../getting-started/installation.md),
[Authentication](../getting-started/authentication.md), and the
[Quickstart](../getting-started/quickstart.md).

## Catalog

| Tutorial | What you build | Time |
| --- | --- | --- |
| [Review a diff](./code-review.md) | A read-only, Plan Mode review workflow with a written report. | 10 min |
| [Custom MCP server](./custom-mcp-server.md) | A minimal stdio MCP server exposing one tool. | 20 min |
| [Custom skill](./custom-skill.md) | A `SKILL.md` that the model activates on demand. | 15 min |
| [Custom hook](./custom-hook.md) | A `BeforeTool` hook that logs and validates calls. | 20 min |
| [Custom extension](./custom-extension.md) | An extension bundling a command, skill, MCP server, and hook. | 25 min |
| [Headless CI](./headless-ci.md) | A CI job that reviews a diff and emits JSON. | 20 min |
| [Parallel worktrees](./parallel-worktrees.md) | Two isolated sessions whose results are merged. | 15 min |
| [Custom provider](./custom-provider.md) | An OpenAI-compatible provider configured by environment and flags. | 15 min |
| [Sandbox hardening](./sandbox-hardening.md) | Layered trust, policies, containers, and proxy networking. | 25 min |
| [Remote Control M31A via Telegram](./telegram-remote-assistant.md) | Connect a `@BotFather` bot, run remote tasks, approve tools inline, and resume sessions. | 10 min |

## Choose by goal

**Understand the agent first**

1. [Review a diff](./code-review.md) — no configuration required.
2. Read [The agent loop](../concepts/agent-loop.md) to connect what you saw to
   the implementation.

**Extend M31A**

1. [Custom skill](./custom-skill.md) for reusable instructions.
2. [Custom MCP server](./custom-mcp-server.md) for external tools and data.
3. [Custom hook](./custom-hook.md) for event-driven automation.
4. [Custom extension](./custom-extension.md) to ship them together.

**Automate or isolate**

1. [Headless CI](./headless-ci.md) for scripted runs.
2. [Parallel worktrees](./parallel-worktrees.md) for concurrent tasks.
3. [Sandbox hardening](./sandbox-hardening.md) for untrusted repositories.

**Change the model backend**

- [Custom provider](./custom-provider.md) and
  [Model resolution](../concepts/model-resolution.md).

**Control M31A remotely**

- [Remote Control M31A via Telegram](./telegram-remote-assistant.md) and
  [Telegram Remote Assistant Reference](../integrations/telegram-remote-assistant.md).

## Conventions used here

Commands assume `m31a` is on your `PATH`. If you are running from a checkout,
replace `m31a` with `node bundle/m31a.js` as described in
[Headless mode](../guides/headless-mode.md).

Settings examples go in `~/.m31a/settings.json` for user scope or
`<project>/.m31a/settings.json` for workspace scope. Do not commit secrets to
either location. See [Configuration](../guides/configuration.md).

Examples that involve shell commands or hooks should first be run in a throwaway
directory or in `plan` mode. See
[Approval modes](../guides/approval-modes.md).

## Next steps

- Pick a tutorial from the catalog.
- Keep the [CLI reference](../reference/cli.md) and
  [Settings reference](../reference/settings.md) open for exact flag names.
