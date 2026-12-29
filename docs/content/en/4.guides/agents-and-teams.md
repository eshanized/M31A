---
title: Agents and teams
description: Use specialist subagents, configure delegation boundaries, and coordinate experimental multi-agent teams.
---

M31A can delegate work to specialized agents. A subagent runs a bounded task and returns its result to the caller. Experimental agent teams add durable task coordination and isolated Git worktrees for parallel work.

These are separate mechanisms: ordinary delegation is controlled by agent availability and delegation permissions; durable teams require an additional experimental setting.

## Discover and manage agents

Agent support is controlled by `experimental.enableAgents` (enabled by default). In an interactive session:

```text
/agents list
/agents enable <agent-name>
/agents disable <agent-name>
```

`/agents list` displays definitions registered in the current session. Enable or disable a known agent by its registered name. A disabled or unregistered name cannot be invoked.

### Built-in specialist agents

`AgentRegistry` (`packages/core/src/agents/registry.ts`) registers these built-in local agents:

| Agent name | Role |
| --- | --- |
| `codebase_investigator` | Bounded read-only exploration (`list_directory`, `read_file`, `glob`, `grep_search`; up to `20` turns / `5` minutes) returning structured `SummaryOfFindings`, `ExplorationTrace`, `RelevantLocations`, `UnresolvedQuestions`, and `ScopeNote`. |
| `cli_help` | Answers questions about M31A CLI usage, flags, and configuration. |
| `generalist` | General task execution with nested delegation (`allow_subagents: true`). |
| `browser_agent` | Experimental Chrome browser automation (enabled when `agents.browser.enabled` is set); see [Browser Agent](/en/guides/browser-agent). |

## Delegation boundaries

The main agent can use `invoke_agent` to delegate a focused investigation or implementation task. Delegation is also exposed through `delegate_to_agent` in the runtime.

Custom agent definitions opt into nested delegation with `allow_subagents: true` in YAML frontmatter. Custom agents do not receive nested delegation by default. The built-in `generalist` enables it within the same safety boundary.

Nested invocation is bounded to two subagent levels. The agent-team tool is not exposed to child agents. A child agent can use only the tools available to it; tool permissions and workspace boundaries continue to apply. Subagent prompts also receive the cached project profile from `ProjectProfileService` when available.

Example frontmatter:

```yaml
---
name: test-investigator
description: Investigates a failing test and reports the likely cause
allow_subagents: true
tools:
  - list_directory
  - read_file
  - grep_search
  - invoke_agent
---
```

Keep delegated tasks small and explicit. State the expected output, relevant files, and whether the subagent may modify files or should only report findings. Review changes and evidence before integrating them.

## Enable durable agent teams

Durable teams are experimental and disabled by default. Enable `experimental.agentTeams` in settings and restart M31A:

```json
{
  "experimental": {
    "enableAgents": true,
    "agentTeams": true
  }
}
```

The team tool is `agent_team`. It coordinates registered local agent definitions, teammates, tasks, messages, file ownership, and runs. A task can depend on another task; a teammate cannot claim it until its dependencies are complete.

Each teammate runs in a dedicated Git worktree, so the workspace must be a Git repository. Use task `ownedPaths` to declare workspace-relative files owned by a task. The team rejects overlapping active ownership and expands source directories safely without following symlinks or entering generated directories (`node_modules`, `dist`, `build`, `coverage`, `.m31a`, `.git`).

When a task becomes active via `task_add` or `task_claim`, M31A Impact checks both dependency directions against active (`in_progress` and `blocked`) task boundaries, excluding tasks listed in `dependsOn`. Confirmed static dependencies block parallel execution until an explicit task dependency is added; unresolved or unavailable Impact checks are surfaced rather than treated as proven independence.

## Agent behavior graph primitives

`@m31a/core` provides `AgentBehaviorGraph` and `buildAgentBehaviorGraph` to model deterministic relationships across agents, tools, MCP servers, skills, policies, and evaluations from explicit configuration. Unresolved references (such as unknown tools, agents, or evaluation targets) are preserved explicitly rather than guessed.

## Remote A2A agent authentication

Remote Agent-to-Agent (A2A) definitions support OAuth 2.0, OpenID Connect (`openIdConnect` via `OpenIdConnectAuthProvider` with `.well-known/openid-configuration` discovery and PKCE callback authentication), HTTP auth, and API keys placed in `header`, `query`, or `cookie` locations according to the remote `AgentCard` security scheme.

## Live execution graph (`/teams`)

Run `/teams [team-name]` (alias `/team`, defaults to `default`) to open the
interactive `TeamExecutionDialog` showing durable team state and live
`TeamEvent` updates.

| Key | Action |
| --- | --- |
| `↑`/`k`, `↓`/`j` | Move between visible tasks. |
| `f` | Cycle task filter (`all`, `active`, `blocked`, `completed`). |
| `c` | Collapse or expand completed tasks. |
| `t` | Toggle the ordered event timeline. |
| `g` | Toggle read-only worktree `git status` and `diff --stat` drill-down (confined to `.m31a/worktrees`). |
| `m` | Compose and send a mailbox message through `agent_team`. |
| `x` | Cancel a queued or running run for the selected task through `agent_team`. |
| `Esc` / `Ctrl+C` | Close the dialog. |

## Concurrency and recovery

The default team concurrency limit is two active runs. Runs for the same teammate are serialized, while different teammates may run concurrently. Team state is persisted across mutations and settled runs and supports explicit save/load. Interrupted runs can be recovered and queued after restart; recovery does not mean that the task has completed.

## Good delegation practice

- Split investigations by independent subsystem or file ownership.
- Add dependencies when one result must exist before another begins.
- Give each task a bounded goal and a clear completion condition.
- Avoid overlapping write scopes; use `ownedPaths` where supported.
- Ask teammates to report changed files, tests run, and unresolved risks.
- Review integrated work and run normal repository verification.

Related: [Built-in tools](/en/guides/tools), [Git worktrees](/en/guides/worktrees), [Sandboxing](/en/guides/sandboxing), [Browser Agent](/en/guides/browser-agent).
