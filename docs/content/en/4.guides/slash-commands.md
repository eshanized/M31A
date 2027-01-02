---
title: Slash commands
description: The complete catalog of built-in M31A slash commands, aliases, and subcommands.
---

Slash commands are typed into the M31A prompt with a leading `/`. They are
registered by `BuiltinCommandLoader` and defined under
`packages/cli/src/ui/commands/`. Some commands are gated behind experimental
settings or feature flags.

## Command catalog

| Command | Purpose |
| --- | --- |
| `/about` | Show a branded card with version, build, and runtime information. |
| `/agents` | List, enable, disable, configure, or reload subagents. |
| `/auth` | Configure authentication and API credentials. |
| `/bug` | File a bug report using the configured bug command. |
| `/bug-memory` | Report a problem with memory or context. |
| `/chat` | Browse, save, resume, delete, share, and inspect checkpoints. |
| `/check` | Discover or run project verification checks (`test`, `typecheck`, `lint`, `build`, `check`, `all`, `recipe`, with `--targeted` and `--json`). |
| `/clear` | Start a new session (alias: `/new`). |
| `/commands` | List and reload available commands. |
| `/compress` | Compact conversation history (aliases: `/summarize`, `/compact`). |
| `/context-window` | Display context window usage. |
| `/copy` | Copy the last response to the clipboard. |
| `/directory` | Add or show workspace directories (alias: `/dir`). |
| `/docs` | Open project documentation. |
| `/editor` | Pick the preferred editor interactively. |
| `/export-session` | Export the current session to a file. |
| `/help` | Show in-app help. |
| `/hooks` | Manage and inspect hooks. |
| `/impact` | Run native code-intelligence and dependency impact analysis (`status`, `index`, `file`, `symbol`, `diff`, `explain`). |
| `/init` | Initialize project context files. |
| `/mcp` | Manage MCP servers, tools, resources, and prompts. |
| `/memory` | Show, reload, list, or inspect memory. |
| `/model` | Open the provider-grouped model browser (type-to-filter, `*` / `Ctrl+F` favorite, `Ctrl+R` refresh, `Tab` persist), or set model/provider. |
| `/opencode` | Browse discovered OpenCode sessions and continue one in M31A (`list`, `refresh`, `status`, `continue`). Also available as `/resume opencode` and `/chat opencode`. |
| `/palette` | Open the fuzzy command palette. |
| `/permissions` | Trust the current folder. |
| `/plan` | Copy or manage a plan. |
| `/policies` | List active policy rules. |
| `/privacy` | Show privacy settings. |
| `/profile` | Inspect performance profile (development builds only). |
| `/quit` | Exit M31A (alias: `/exit`). |
| `/restore` | Restore files from a checkpoint. |
| `/resume` | Resume a saved session, or open OpenCode sessions with `opencode`. |
| `/rewind` | Rewind the conversation to a checkpoint. |
| `/settings` | Open the settings dialog. |
| `/shortcuts` | Show keyboard shortcuts. |
| `/sidebar` | Open the sidebar editor to reorder/toggle sections (workspace, branch, sandbox, model, context usage, etc.), toggle display blocks, and preview changes live (alias: `/statusline`). |
| `/skills` | List, link, enable, disable, or reload agent skills. |
| `/setup-github` | Configure GitHub integration. |
| `/stats` | Show session, model, and tool statistics, plus the 196-day engineering activity heatmap (alias: `/usage`). |
| `/stash` | List, save, pop, or clear stashed changes. |
| `/terminal-setup` | Configure terminal integrations. |
| `/theme` | Change the UI theme. |
| `/thinking` | Set the reasoning effort. |
| `/tools` | List tools and show tool descriptions. |
| `/tasks` | Manage background tasks (aliases: `/bg`, `/background`). |
| `/teams` | Open the live agent-team execution graph (alias: `/team`). |
| `/vim` | Toggle Vim input mode. |
| `/voice` | Manage voice mode (experimental). |

## OpenCode sessions

`/opencode` opens the session browser directly in its OpenCode (external)
view — the same list reachable from `/resume` by pressing `e`, without
showing the native M31A list first. `/resume opencode` and
`/chat opencode` open the same view. Use `/opencode refresh` to force a
new discovery pass, `/opencode status` to see discovery state inline, and
`/opencode continue <number|session-id> [projectDirectory]` to continue a
session without opening the browser (the number is the `#` shown in the
browser list, newest first). See
[External session continuation](/en/guides/external-session-continuation)
for import, completeness, and project-directory rules.

## About panel

`/about` opens a branded card with the M31A wordmark and version, followed by
three groups: **Build** (CLI version and git commit), **Runtime** (model,
sandbox, and OS), and **Connection** (provider and endpoint). The Connection
group is hidden when `ui.showUserIdentity` is disabled, so the card is safe to
paste into bug reports. ACP clients receive the same information as plain text.
On narrow terminals the wordmark falls back to the compact M31A mascot.

## Subcommands

Several commands accept a second keyword:

| Command | Subcommands |
| --- | --- |
| `/agents` | `list`, `enable`, `disable`, `config`, `reload` |
| `/chat` | `list`, `save`, `resume` (`load`), `delete`, `share`, `debug`, `checkpoints`, `tag <session-id-or-number> <tag>` |
| `/check` | `[test\|typecheck\|lint\|build\|check\|all\|recipe] [--targeted] [--json]` |
| `/commands` | `list`, `reload` |
| `/directory` | `add`, `show` |
| `/hooks` | `panel` (`list`, `show`), `enable`, `disable`, `enable-all`, `disable-all` |
| `/impact` | `status`, `index [--rebuild]`, `file <path>`, `symbol <name> [file]`, `diff [--staged]`, `explain <source> <target>` (supports `--compact`, `--max-results <n>`, `--json`) |
| `/mcp` | `auth`, `list` (`ls`), `desc` (`description`), `schema`, `reload`, `enable`, `disable` |
| `/memory` | `show`, `reload`, `list`, `inbox` |
| `/model` | `set <model> [--provider <id>] [--persist]`, `manage` |
| `/opencode` | `list`, `refresh` (`reload`), `status`, `continue <number\|session-id> [projectDirectory]` |
| `/permissions` | `trust` |
| `/plan` | `copy` |
| `/policies` | `list` |
| `/stash` | `list`, `save`, `pop`, `clear` |
| `/stats` | `session`, `model`, `tools`, `heatmap` |
| `/tools` | `list`, `desc` |
| `/skills` | `list`, `activity`, `link`, `disable`, `enable`, `reload` |
| `/thinking` | `default`, `off`, `minimal`, `low`, `medium`, `high` |
| `/voice` | `model` |

## Custom commands

In addition to built-ins, M31A loads commands from three sources:

- **File commands** — Markdown command definitions discovered from the user and
  workspace command directories (`FileCommandLoader`).
- **Skill commands** — skills exposed as commands (`SkillCommandLoader`).
- **MCP prompts** — prompts advertised by connected MCP servers
  (`McpPromptLoader`).

Reload them with `/commands reload`.

## Command processing

Input is parsed by `slashCommandProcessor.ts`. Built-in command definitions
declare `altNames` (aliases), subcommands, and gating predicates. Gated commands
appear only when their underlying feature is enabled — for example `/skills`
requires skills support and `/agents` requires `experimental.enableAgents`.

## Next steps

- See [Keybindings](/en/guides/keybindings) for the accelerator keys.
- See [MCP](/en/guides/mcp), [Skills](/en/guides/skills), [Hooks](/en/guides/hooks), and
  [Impact Analysis](/en/guides/impact-analysis) for command-specific guides.
