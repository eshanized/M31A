---
title: Built-in tools
description: The built-in tool surface available to the M31A agent and how tools are discovered.
---

Tools are the primitives the agent uses to inspect and change a workspace.
Built-in tool names are declared in
`packages/core/src/tools/definitions/base-declarations.ts` and
`packages/core/src/tools/tool-names.ts`.

## Filesystem and search

| Tool name | Purpose |
| --- | --- |
| `list_directory` | List files and directories. |
| `glob` | Find files by glob pattern. |
| `grep_search` | Search file contents with ripgrep (or the fallback matcher). |
| `read_file` | Read a file, optionally with line ranges. |
| `read_many_files` | Read multiple files in one call. |
| `write_file` | Create or overwrite a file. |
| `replace` | Replace text in a file. |
| `apply_patch` | Apply structured multi-file patches. |
| `impact_analysis` | Analyze static dependencies, blast radius, and affected tests. |
| `lsp` | Query configured native Language Server Protocol (LSP) servers. |
| `git_status` | Inspect concise `git status --short --branch` output for the workspace. |
| `git_diff` | Inspect working tree or staged `git diff` (optionally `--stat` or scoped to a path). |

Discovery tools (`glob`, `list_directory`, and `grep_search`) are gated by the
active filesystem backend's effective capabilities across all workspace roots.
When a backend cannot execute a tool, it is omitted from tool declarations and
prompt instructions, and direct invocations return
`UNSUPPORTED_BACKEND_CAPABILITY` (distinct from runtime execution errors). See
[Sandboxing and trust](/en/guides/sandboxing#file-discovery-support-and-limitations)
and [ACP](/en/guides/acp#capabilities) for backend-specific details.

## Native LSP

The built-in `lsp` tool gives the agent direct access to semantic code intelligence from installed stdio language servers (definitions, references, hover types, symbols, implementations, type definitions, call hierarchies, diagnostics, completions, code-action previews, and rename previews) without requiring an IDE or external MCP server.

- Native LSP complements [Impact Analysis](/en/guides/impact-analysis): use `lsp` for live compiler/type-checker semantics and `impact_analysis` for deterministic static dependency graphs, blast radius, and test associations.
- Language servers start lazily on first use, share a single-flight initialization per `(serverId, workspaceRoot)`, synchronize edits made by M31A file tools automatically, and shut down cleanly on session disposal.
- M31A never auto-installs or bundles language servers; see [Native LSP](/en/guides/lsp) for prerequisites, configuration, and security boundaries.

## Shell and background processes

| Tool name | Purpose |
| --- | --- |
| `run_shell_command` | Execute a shell command. |
| `verify` | Discover and run project verification checks (`test`, `build`, `typecheck`, `lint`, `check`, `all`) with provenance, targeted test selection, and redacted failure parsing; validated through `run_shell_command` policy (also exposed as `/check`). |
| `list_background_processes` | Enumerate running background shells. |
| `read_background_output` | Read output from a background shell. |
| `kill_background_process` | Terminate a running background shell belonging to the current session. |
| `execute` | Run a read-only JavaScript inspection script in a sandboxed V8 VM (`readFile`, `listDir`, `glob`, `grep` helpers, 5s timeout). |

Shell behavior is configurable through `tools.shell`:
`enableInteractiveShell` (node-pty), `pager`, `showColor`,
`inactivityTimeout`, `backgroundCompletionBehavior`, and
`enableShellOutputEfficiency`.

## Web and external context

| Tool name | Purpose |
| --- | --- |
| `web_fetch` | Retrieve, extract, and analyze content from explicit URLs. |
| `session_search` | Search prior local sessions. |
| `get_internal_docs` | Read M31A's own bundled documentation when a docs root is available. |

`get_internal_docs` locates a documentation root by looking for
`docs/sidebar.json` and serves Markdown files to the agent.

`web_fetch` is M31A's built-in web retrieval tool. It accepts explicit
HTTP/HTTPS URLs and extraction instructions—supporting multiple URLs (up to 20)
in standard `prompt` mode, or single-URL direct fetching via the `url` parameter
when `experimental.directWebFetch` is enabled. It uses direct HTTP fetching and
optional Lightpanda rendering, treats retrieved content as untrusted evidence,
and does not provide arbitrary keyword-based web discovery. Set
`M31A_WEB_FETCH_MAX_BYTES` to control the maximum decoded response body size
(default 10 MiB; accepted range 1 KiB–50 MiB; non-numeric or out-of-range values
are ignored and the 10 MiB default is used). By default
(`web.summarize` unset/false), WebFetch returns the bounded retrieved content
directly to the requesting agent; enabling `web.summarize` runs a separate
summarizer model request over the retrieved content in standard `prompt`
mode.

For JavaScript-rendered HTML pages, `web_fetch` supports
[Lightpanda](https://github.com/lightpanda-io/browser) as an optional
rendering backend configured under `web.renderer` (`auto`,
`http`, or `lightpanda`) and `web.lightpanda` (`executable`, `timeoutMs`,
`maxOutputBytes`). In the default `auto` mode, M31A fetches over HTTP first and
invokes Lightpanda only when an HTML response looks like a JavaScript
application shell, keeping the HTTP result if Lightpanda is unavailable. In
`http` mode, Lightpanda is never launched. In `lightpanda` mode, successful HTML
responses are rendered through Lightpanda and failures surface an actionable
error (non-HTML responses always stay on HTTP). Lightpanda runs as an isolated
external process with `--block-private-networks`, `--obey-robots`, bounded
output and timeouts, telemetry disabled, and no M31A credentials passed to the
child environment. It does not replace the Chrome Browser Agent
(`agents.browser`). SEA executables and OS installers bundle a pinned,
SHA-256-verified Lightpanda binary (preferred over `PATH` for the default
bare executable name; an explicit configured path always wins); npm/source
installs use an externally installed binary. Lightpanda is separately
licensed under
[AGPL-3.0](https://github.com/lightpanda-io/browser/blob/main/LICENSE).

## Planning and coordination

| Tool name | Purpose |
| --- | --- |
| `enter_plan_mode` / `exit_plan_mode` | Switch Plan Mode on and off. |
| `write_todos` | Maintain a structured task list (`useWriteTodos`). |
| `update_topic` | Narrate topic and update progress. |
| `complete_task` | Mark a delegated task complete. |
| `submit_and_exit` | Submit the final answer and end a run when the completion contract is enabled. |
| `ask_user` | Ask the user a clarifying question. |
| `invoke_agent` | Invoke a subagent. |
| `agent_team` | Coordinate durable teammates (`experimental.agentTeams`). Each teammate runs in a dedicated Git worktree. |

## Custom-agent delegation

Local agent definitions can opt into nested delegation with
`allow_subagents: true` in their YAML frontmatter. Delegation is disabled for
custom agents by default (the built-in `generalist` agent enables it within
the same safety boundary). Nested invocation is bounded to two subagent
levels; the agent-team tool is never exposed to child agents.

```yaml
---
name: engineering-orchestrator
description: Coordinates independent specialist investigations
allow_subagents: true
tools:
  - list_directory
  - read_file
  - invoke_agent
---
Delegate independent investigations to the most relevant specialists and
synthesize their evidence before reporting.
```

## Durable agent teams (experimental)

Enable `experimental.agentTeams` in settings to expose `agent_team`.
Choose a registered local definition with `agentName` when spawning a teammate.
Teammate worktrees require a Git repository: each teammate receives a dedicated
Git worktree, and declaring workspace-relative `ownedPaths` on tasks rejects
overlapping active file ownership. Runs for a single teammate are serialized
while different teammates can run concurrently (default concurrency limit: 2).
Team state persists across mutations and settled runs, and can be restored
explicitly with `save` and `load`.

## Task tracker (experimental)

`tracker_create_task`, `tracker_update_task`, `tracker_get_task`,
`tracker_list_tasks`, `tracker_add_dependency`, and `tracker_visualize` are
available when the task tracker is enabled.

## Skills and MCP

| Tool name | Purpose |
| --- | --- |
| `activate_skill` | Load an agent skill on demand. |
| `list_mcp_resources` | List resources exposed by MCP servers. |
| `read_mcp_resource` | Read a specific MCP resource. |

Tools contributed by MCP servers are prefixed with the server name. See
[MCP](/en/guides/mcp).

## Tool discovery and restrictions

- `tools.allowed` bypasses confirmation for named tools.
- `tools.confirmationRequired` forces confirmation even for otherwise allowed
  tools.
- `tools.exclude` removes tools from discovery.
- `tools.core` restricts the built-in tool set.
- `tools.useRipgrep` selects ripgrep for content search.
- `tools.truncateToolOutputThreshold` caps displayed output (default `40000`
  characters).
- `tools.disableLLMCorrection` controls retry behavior for failed edit tools.

Use `/tools list` and `/tools desc` in the CLI to see the tools available in
the current session. See [Approval modes](/en/guides/approval-modes) for how tool
calls are authorized.
