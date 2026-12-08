---
title: Tutorials
description: Hands-on exercises for reviewing code, extending M31A, scripting CI, and working safely in parallel or sandboxed environments.
---

These tutorials are task-oriented. Each one starts from a working M31A install,
builds something concrete, and ends with a verification step.

If you have not installed M31A yet, start with
[Installation](/en/getting-started/installation),
[Authentication](/en/getting-started/authentication), and the
[Quickstart](/en/getting-started/quickstart).

## Catalog

| Tutorial | What you build | Time |
| --- | --- | --- |
| [Review a diff](/en/tutorials/code-review) | A read-only, Plan Mode review workflow with a written report. | 10 min |
| [Code intelligence with Impact & Native LSP](/en/tutorials/code-intelligence) | Measure blast radius, check diagnostics, and preview renames safely before editing. | 15 min |
| [Engineering Workspace workflow](/en/tutorials/engineering-workspace) | Initialize `.m31a/.space/`, check consistency, verify with fingerprints, and record acceptance. | 20 min |
| [Custom MCP server](/en/tutorials/custom-mcp-server) | A minimal stdio MCP server exposing one tool. | 20 min |
| [Custom skill](/en/tutorials/custom-skill) | A `SKILL.md` that the model activates on demand. | 15 min |
| [Custom hook](/en/tutorials/custom-hook) | A `BeforeTool` hook that logs and validates calls. | 20 min |
| [Custom extension](/en/tutorials/custom-extension) | An extension bundling a command, skill, MCP server, and hook. | 25 min |
| [Headless CI](/en/tutorials/headless-ci) | A CI job that reviews a diff and emits JSON. | 20 min |
| [Parallel worktrees](/en/tutorials/parallel-worktrees) | Two isolated sessions whose results are merged. | 15 min |
| [Custom provider](/en/tutorials/custom-provider) | An OpenAI-compatible provider configured by environment and flags. | 15 min |
| [Sandbox hardening](/en/tutorials/sandbox-hardening) | Layered trust, policies, containers, and proxy networking. | 25 min |
| [Remote Control M31A via Telegram](/en/tutorials/telegram-remote-assistant) | Connect a `@BotFather` bot, run remote tasks, approve tools inline, and resume sessions. | 10 min |

## Choose by goal

**Understand and plan before editing**

1. [Review a diff](/en/tutorials/code-review) — no configuration required.
2. [Code intelligence with Impact & Native LSP](/en/tutorials/code-intelligence) —
   trace dependencies and preview refactors safely.
3. [Engineering Workspace workflow](/en/tutorials/engineering-workspace) —
   manage specs, ADRs, fingerprinted checks, and human acceptance.
4. Read [The agent loop](/en/concepts/agent-loop) to connect what you saw to
   the implementation.

**Extend M31A**

1. [Custom skill](/en/tutorials/custom-skill) for reusable instructions.
2. [Custom MCP server](/en/tutorials/custom-mcp-server) for external tools and data.
3. [Custom hook](/en/tutorials/custom-hook) for event-driven automation.
4. [Custom extension](/en/tutorials/custom-extension) to ship them together.

**Automate or isolate**

1. [Headless CI](/en/tutorials/headless-ci) for scripted runs.
2. [Parallel worktrees](/en/tutorials/parallel-worktrees) for concurrent tasks.
3. [Sandbox hardening](/en/tutorials/sandbox-hardening) for untrusted repositories.

**Change the model backend**

- [Custom provider](/en/tutorials/custom-provider) and
  [Model resolution](/en/concepts/model-resolution).

**Control M31A remotely**

- [Remote Control M31A via Telegram](/en/tutorials/telegram-remote-assistant) and
  [Telegram Remote Assistant Reference](/en/integrations/telegram-remote-assistant).

## Conventions used here

Commands assume `m31a` is on your `PATH`. If you are running from a checkout,
replace `m31a` with `node bundle/m31a.js` as described in
[Headless mode](/en/guides/headless-mode).

Settings examples go in `~/.m31a/settings.json` for user scope or
`<project>/.m31a/settings.json` for workspace scope. Do not commit secrets to
either location. See [Configuration](/en/guides/configuration).

Examples that involve shell commands or hooks should first be run in a throwaway
directory or in `plan` mode. See
[Approval modes](/en/guides/approval-modes).

## Next steps

- Pick a tutorial from the catalog.
- Keep the [CLI reference](/en/reference/cli) and
  [Settings reference](/en/reference/settings) open for exact flag names.
