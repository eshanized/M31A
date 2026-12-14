---
title: FAQ
description: Frequently asked questions about M31A usage, configuration, and safety.
---

## Is M31A free and open source?

Yes. M31A is MIT licensed, copyright 2026 Eshan Roy. The source is at
[github.com/eshanized/M31A](https://github.com/eshanized/M31A).

## Which models does M31A use?

Models from the configured provider — NVIDIA NIM (the default), Groq,
OpenRouter, TokenRouter, OrcaRouter, Cloudflare Workers AI, or a custom
OpenAI-compatible endpoint. The default NIM model is
`nvidia/nemotron-3-ultra-550b-a55b`. Run `m31a --list-models` to see what is
available to your account.

## Do I need an NVIDIA API key?

Only for the default NVIDIA NIM provider. Set the active provider's key
(for example `NVIDIA_API_KEY` or `GROQ_API_KEY`) or run `/auth`. See
[Authentication](/en/getting-started/authentication).

## What is the difference between `plan` and `auto_edit`?

`auto_edit` auto-approves edit tools but still prompts for other actions.
`plan` is read-only and blocks writes and shell commands. See
[Approval modes](/en/guides/approval-modes).

## How do I stop the agent from writing files?

Use `--approval-mode plan`, deny the edit at the confirmation prompt, or add a
policy rule that denies edit tools.

## Can M31A run without the interactive UI?

Yes. Use `-p/--prompt` for one-shot execution and `--output-format json` or
`stream-json` for machine-readable output. See
[Headless mode](/en/guides/headless-mode).

## How do I resume a previous conversation?

Use `m31a --resume latest`, `m31a --resume <index>`, or `/resume` in the UI.
List sessions with `--list-sessions`.

## What is `M31A.md`?

A Markdown file with project instructions loaded into context on every session.
It is analogous to an agent-readable README. Use `/init` to create one and
`/memory reload` to refresh it.

## How do I add external tools?

Install an [MCP server](/en/guides/mcp) with `m31a mcp add`. Its tools,
resources, and prompts become available to the agent.

## What are skills?

Reusable instruction packages defined by a `SKILL.md` file with front matter.
The model activates them on demand. See [Skills](/en/guides/skills).

## How do hooks differ from policies?

Policies decide whether an action is allowed. Hooks observe or transform events
around that action — for example logging a tool call before it runs. See
[Hooks](/en/guides/hooks).

## Is sandboxing automatic?

Workspace trust is enforced by default. On macOS, Seatbelt may be selected
automatically; container sandboxes require explicit opt-in with `M31A_SANDBOX`.
See [Sandboxing](/en/guides/sandboxing).

## Where are settings stored?

User settings live in `~/.m31a/settings.json`; workspace settings in
`<project>/.m31a/settings.json`. Use `/settings` to edit them safely.

## How do I report a bug or vulnerability?

Open a [GitHub issue](https://github.com/eshanized/M31A/issues) for bugs, or a
private [security advisory](https://github.com/eshanized/M31A/security/advisories)
for vulnerabilities.

## Can I run two agents in parallel?

Yes. Enable `experimental.worktrees` and start each session with `--worktree`.
Each agent works in an isolated git worktree. See
[Parallel worktrees](/en/tutorials/parallel-worktrees).

## How does the agent decide when to compress context?

Compression is triggered at `model.compressionThreshold` (default `0.5`) of the
context window, with recent turns protected. You can also run `/compress`
manually. See [Context lifecycle](/en/concepts/context-lifecycle).

## What happens to my chat history?

Sessions are recorded locally with metadata and checkpoints. Automatic cleanup
is controlled by `general.sessionRetention`. Use `--list-sessions` and
`/export-session` to manage records. See
[Session storage](/en/concepts/session-storage).

## Can I use a custom OpenAI-compatible endpoint?

Yes. Use `--provider`, the `M31A_PROVIDER_*` environment variables, or the
provider registry in `@m31a/core`. See
[Custom provider setup](/en/tutorials/custom-provider).

## Which tools are available in Plan Mode?

Read-only tools such as `glob`, `grep_search`, `read_file`, `list_directory`,
`git_status`, `git_diff`, `impact_analysis`, `lsp`, `space_query`,
`ask_user`, `activate_skill`, `get_internal_docs`, `update_topic`, and MCP
resource tools. See the [Tool reference](/en/reference/tools).

## How do I keep secrets out of tool output?

Enable `security.environmentVariableRedaction.enabled`, add sensitive names to
`blocked`, and avoid `--raw-output` with untrusted model output. See the
[Runbook](/en/reference/runbook).

## Where can I find exact tool names for policies?

Use the [Tool reference](/en/reference/tools) or run `/tools list` in a session.

## Does M31A send my code anywhere?

Prompts and context are sent to your configured model provider (NVIDIA NIM by
default) to generate responses. Telemetry settings and environment variable
redaction are documented in
[Environment variables](/en/reference/environment-variables) and
[Settings](/en/reference/settings).

## How do I customize keybindings?

Create `~/.m31a/keybindings.json`. Entries merge over defaults and can negate
existing bindings. See [Keybindings](/en/guides/keybindings).

## What is `.m31a/.space/` (Engineering Workspace)?

A version-controllable directory for project specifications, ADRs, research,
milestones, and Work Packages, backed by fingerprinted verification and human
acceptance in runtime state. Manage it with `m31a space`, `/space`, or the
`space_*` tools. See [Engineering Workspace](/en/guides/engineering-workspace).

## How do Impact Analysis and Native LSP differ?

**M31A Impact** builds deterministic static dependency graphs, traces Git diff
blast radius, and maps LCOV coverage across files. **Native LSP** queries live
installed stdio language servers for compiler-accurate definitions, references,
diagnostics, and rename previews. See [Impact Analysis](/en/guides/impact-analysis)
and [Native LSP](/en/guides/lsp).

## Can I control M31A remotely from Telegram?

Yes. Run `m31a remote setup` to connect your local ACP runtime to Telegram using
either **Telegram Serverless (`tgcloud`)** or the **Self-Hosted Cloud Relay**
(`integrations/remote-cloud`). See
[Telegram Remote Assistant](/en/integrations/telegram-remote-assistant).

## Next steps

Browse the [CLI reference](/en/reference/cli), [Settings reference](/en/reference/settings), and
the [Glossary](/en/reference/glossary).
