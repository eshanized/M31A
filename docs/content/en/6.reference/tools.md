---
title: Tool reference
description: Exact built-in tool names, their purposes, restrictions, and Plan Mode availability.
---

Tool names below come from
`packages/core/src/tools/definitions/base-declarations.ts` and
`packages/core/src/tools/tool-names.ts`. Use these exact names in policy rules,
`tools.allowed`, `tools.confirmationRequired`, and `tools.exclude`.

## Filesystem and search

| Name | Purpose | Plan Mode |
| --- | --- | --- |
| `list_directory` | List a directory's entries. | Yes |
| `glob` | Match files against glob patterns. | Yes |
| `grep_search` | Search file contents with ripgrep or the fallback matcher. | Yes |
| `read_file` | Read a file, optionally by line range. | Yes |
| `read_many_files` | Read several files in one call. | No |
| `impact_analysis` | Analyze static code dependencies, blast radius, and affected tests. | Yes |
| `lsp` | Query native Language Server Protocol (LSP) semantic intelligence. | Yes |
| `git_status` | Return concise `git status --short --branch` output for the workspace. | Yes |
| `git_diff` | Return working tree or staged `git diff` (optionally `--stat` or path-scoped). | Yes |

## Editing

| Name | Purpose | Plan Mode |
| --- | --- | --- |
| `write_file` | Create or overwrite a file. | No |
| `replace` | Replace text within a file. | No |
| `apply_patch` | Apply structured multi-file patches. | No |

## Shell and background processes

| Name | Purpose | Plan Mode |
| --- | --- | --- |
| `run_shell_command` | Execute a shell command. | No |
| `execute` | Run a read-only JavaScript inspection script inside a sandboxed V8 VM. | No |
| `list_background_processes` | List running background shells. | No |
| `read_background_output` | Read output from a background shell. | No |
| `kill_background_process` | Terminate a running background shell in the current session. | No |

## Planning, tasks, and coordination

| Name | Purpose | Plan Mode |
| --- | --- | --- |
| `enter_plan_mode` / `exit_plan_mode` | Switch Plan Mode on and off. | No |
| `write_todos` | Maintain a structured task list. | No |
| `update_topic` | Narrate topic and progress updates. | Yes |
| `complete_task` | Mark a delegated task complete. | No |
| `submit_and_exit` | Submit the final answer and complete the run when the explicit completion contract is enabled. | No |
| `ask_user` | Ask a clarifying question. | Yes |
| `invoke_agent` | Invoke a subagent. | No |
| `agent_team` | Coordinate durable teammates, tasks, file ownership and isolated worktrees (when `experimental.agentTeams` is enabled). | No |
| `space_query` | Query `.m31a/.space/` specs, discovery, consistency, tasks, ready work, and acceptance history. | Yes |
| `space_manage` | Manage `.m31a/.space/` initialization, specs, requirements, research, ADRs, tasks, plan review, and acceptance. | No |
| `space_validate` | Run fingerprinted validation checks, verify tasks independently, and check validation staleness. | No |

## Task tracker tools

Available when the tracker feature is enabled:

- `tracker_create_task`
- `tracker_update_task`
- `tracker_get_task`
- `tracker_list_tasks`
- `tracker_add_dependency`
- `tracker_visualize`

## Web, skills, memory, and docs

| Name | Purpose | Plan Mode |
| --- | --- | --- |
| `web_fetch` | Retrieve, extract, and summarize content from explicit URLs (HTTP + optional Lightpanda; no keyword web search). | No |
| `session_search` | Search prior local sessions. | No |
| `get_internal_docs` | Read bundled documentation when a docs root is found. | Yes |
| `activate_skill` | Load a skill's full instructions. | Yes |

## MCP-related tools

| Name | Purpose | Plan Mode |
| --- | --- | --- |
| `list_mcp_resources` | Enumerate MCP resources. | Yes |
| `read_mcp_resource` | Read an MCP resource. | Yes |

Tools contributed by MCP servers are named with a server prefix. Use
`/mcp list` and `/mcp schema` to discover them in a running session.

## Additional Plan Mode tools

The Plan Mode prompt also includes the agent-side tools `codebase_investigator`
and `cli_help`, filtered by what is enabled in the current configuration.

## Key parameters

Tool names and parameter constants are registered in
`packages/core/src/tools/definitions/base-declarations.ts`; authoritative
descriptions are in `definitions/model-family-sets/default.ts`.

| Tool | Notable parameters |
| --- | --- |
| `grep_search` | `pattern`, `include_pattern`, `exclude_pattern`, `names_only`, `max_matches_per_file`, `total_max_matches`, `fixed_strings`, `context`, `after`, `before`, `no_ignore` |
| `read_file` | `file_path`, `start_line`, `end_line` |
| `run_shell_command` | `command`, `is_background`, `additional_permissions` |
| `replace` | `file_path`, `instruction`, `old_string`, `new_string`, `allow_multiple` |
| `apply_patch` | `patch_text` |
| `execute` | `code` |
| `session_search` | `limit` |
| `read_many_files` | `include`, `exclude`, `recursive`, `useDefaultExcludes` |
| `get_internal_docs` | `path` |
| `activate_skill` | `name` |
| `ask_user` | `questions` with `question`, `header`, `type`, `options`, `multiSelect`, `placeholder` |
| `enter_plan_mode` | `reason` |
| `exit_plan_mode` | `plan_filename` |
| `update_topic` | `title`, `summary`, `strategic_intent` |
| `web_fetch` | `prompt` (or `url` with `experimental.directWebFetch`) |
| `write_todos` | `todos` with `description` and `status` |
| `impact_analysis` | `mode`, `target`, `file_path`, `explain_target`, `staged`, `base_ref`, `target_ref`, `max_depth`, `max_results`, `include_indirect`, `refresh` |
| `lsp` | `operation`, `file_path`, `line`, `character`, `end_line`, `end_character`, `query`, `include_declaration`, `new_name`, `max_results`, `language` |
| `git_status` | `dir_path` |
| `git_diff` | `staged`, `stat`, `path`, `dir_path` |
| `kill_background_process` | `pid` |
| `submit_and_exit` | `final_answer`, `verified` |
| `space_query` | `action`, `path`, `depth`, `milestone_id`, `work_package_id`, `target_id` |
| `space_manage` | `action`, `payload` |
| `space_validate` | `action`, `check_name`, `command`, `args`, `method`, `task_id`, `work_package_id`, `milestone_id`, `verifier_id`, `input_paths`, `skip_reason` |

## Native LSP (`lsp`)

The `lsp` tool communicates directly with configured stdio language servers over framed JSON-RPC (`vscode-languageserver-protocol/node`) without requiring an IDE or external MCP bridge.

### Supported operations

| Operation | Protocol request | Required parameters | Notes |
| --- | --- | --- | --- |
| `definition` | `textDocument/definition` | `file_path`, `line`, `character` | Resolves symbol definition locations. |
| `references` | `textDocument/references` | `file_path`, `line`, `character` | Supports `include_declaration` (default `true`). |
| `hover` | `textDocument/hover` | `file_path`, `line`, `character` | Returns symbol types and normalized markdown docs. |
| `document_symbols` | `textDocument/documentSymbol` | `file_path` | Preserves hierarchical class/function/method outlines when supplied. |
| `workspace_symbols` | `workspace/symbol` | `query` | Searches symbols across the active workspace (`language` optional). |
| `implementation` | `textDocument/implementation` | `file_path`, `line`, `character` | Finds implementations of interfaces and abstract methods. |
| `type_definition` | `textDocument/typeDefinition` | `file_path`, `line`, `character` | Resolves symbol type definitions. |
| `prepare_call_hierarchy` | `textDocument/prepareCallHierarchy` | `file_path`, `line`, `character` | Prepares call-hierarchy items for a symbol. |
| `incoming_calls` | `callHierarchy/incomingCalls` | `file_path`, `line`, `character` | Lists callers invoking the target symbol. |
| `outgoing_calls` | `callHierarchy/outgoingCalls` | `file_path`, `line`, `character` | Lists callees invoked by the target symbol. |
| `diagnostics` | `textDocument/diagnostic` / `workspace/diagnostic` / `textDocument/publishDiagnostics` | Optional `file_path` | Returns current file or workspace diagnostics (stale versions filtered). |
| `completion` | `textDocument/completion` | `file_path`, `line`, `character` | Returns bounded `CompletionItem` suggestions with truncated docs. |
| `code_actions` | `textDocument/codeAction` | `file_path`, `line`, `character` | Returns available action metadata and edit previews only; never runs commands. |
| `rename_preview` | `textDocument/prepareRename` + `textDocument/rename` | `file_path`, `line`, `character`, `new_name` | Preview-only `WorkspaceEdit`; never modifies files on disk. |

### Position conventions, result formats, and limits

- **Positions:** `line`, `character`, `end_line`, and `end_character` are **1-based** and translated at the LSP boundary according to the negotiated `positionEncoding` (`utf-16`, `utf-8`, or `utf-32`).
- **Results:** Returns structured Markdown plus a JSON payload containing workspace-relative paths, 1-based ranges, `serverId`, truncation flags (`max_results`, default `100`, max `500`), and `redactedExternalCount` if any server-returned URI pointed outside authorized workspace roots.
- **Capabilities:** If an initialized server does not advertise a capability (statically or via `client/registerCapability`), `lsp` fails cleanly with `CAPABILITY_UNSUPPORTED` rather than fabricating results.
- **Plan Mode & security:** Registered as `Kind.Search` and permitted in Plan Mode (`PLAN_MODE_TOOLS` and `read-only.toml`). Does not auto-install servers, never executes shells, enforces `WorkspaceContext` and symlink boundaries, redacts external paths, and never applies edits or runs server commands. See [Native LSP guide](/en/guides/lsp).

## Restricting tools

```json
{
  "tools": {
    "allowed": ["read_file", "glob", "grep_search"],
    "confirmationRequired": ["run_shell_command", "apply_patch"],
    "exclude": ["web_fetch"],
    "core": ["list_directory", "glob", "grep_search", "read_file"]
  }
}
```

Precedence notes:

- `confirmationRequired` takes precedence over `allowed`.
- Policy rules evaluated by the core policy engine take precedence over simple
  allowlists. See [Policy evaluation](/en/concepts/policy-evaluation).
- `useWriteTodos` controls availability of `write_todos`.
- `advanced` and `admin` settings can further restrict tools.

## Inspecting tools at runtime

```text
/tools list
/tools desc
```

Use `/policies list` to see which rules are currently active.

## Next steps

See [Built-in tools (guide)](/en/guides/tools) for configuration examples and
[Tool execution](/en/concepts/tool-execution) for the full execution pipeline.
