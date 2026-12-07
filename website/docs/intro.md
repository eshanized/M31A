---
title: Welcome to M31A
description: An overview of the M31A agentic coding terminal, its architecture, and the documentation map.
---

**M31A** is an open-source, MIT-licensed agentic coding terminal built by
[Eshan Roy](https://github.com/eshanized) and powered by
[NVIDIA NIM](https://build.nvidia.com/) models through an OpenAI-compatible
runtime. It runs in your terminal, works directly in your workspace, and gives
you precise control over what the agent is allowed to read, change, and run.

M31A is version `0.2.4` and supports **NVIDIA NIM**, **Groq**,
**OpenRouter**, **TokenRouter**, and custom OpenAI-compatible endpoints. Native
OS installers and SEA binaries bundle Node.js cleanly; npm and source installs
require Node.js `20` or newer.

## What M31A does

- **Explores and edits code.** The agent can list directories, read files,
  search with ripgrep, apply patches, write files, and run shell commands.
- **Remembers your workspace.** Project instructions in `M31A.md`, session
  records, checkpoints, and context compression keep long-running work coherent.
- **Runs safely.** Folder trust, four approval modes, a policy engine, macOS
  Seatbelt profiles, and container sandboxes constrain the agent's actions.
- **Extends cleanly.** Model Context Protocol (MCP) servers, agent skills,
  hooks, extensions, an ACP bridge, a background hub, scheduled runs, and chat
  connectors can all be layered onto the core runtime.
- **Works interactively or headlessly.** Use the Ink-based TUI for exploratory
  work or `-p/--prompt` with `text`, `json`, or `stream-json` output in scripts.

## At a glance

```bash
# Run without installing
npx m31a

# Install globally
npm install -g m31a

# Authenticate (or use /auth inside the app)
export NVIDIA_API_KEY="nvapi-..."
m31a

# Ask a one-shot question
m31a -p "Explain the architecture of this codebase"
```

## How the project is organized

M31A is a TypeScript monorepo using npm workspaces:

| Package | Role |
| --- | --- |
| `@m31a/cli` | Terminal UI, CLI parsing, command palette, ACP server, workflows |
| `@m31a/core` | Agent loop, NVIDIA NIM client, tools, policies, and services |
| `@m31a/genai` | Structural model request and response types |
| `@m31a/devtools` | Integrated developer tools inspector |
| `@m31a/test-utils` | Shared test utilities and test harness |

See [Architecture](./reference/architecture.md) for the runtime flow, build
pipeline, and directory layout.

## Documentation map

- **[Installation](./getting-started/installation.md)** — install from npm,
  GitHub Releases, standalone binaries, or source.
- **[Authentication](./getting-started/authentication.md)** — configure your
  NVIDIA NIM API key and custom providers.
- **[Quickstart](./getting-started/quickstart.md)** — your first session,
  from trust prompt to committed change.
- **[Concepts](./concepts/index.md)** — how the agent loop, context, tools,
  policies, sessions, and model resolution actually work.
- **[Tutorials](./tutorials/index.md)** — hands-on projects: skills, hooks, MCP
  servers, extensions, worktrees, custom providers, and CI automation.
- **[User guide](./guides/slash-commands.md)** — slash commands, keybindings,
  settings, tools, sessions, and headless mode.
- **[Extending M31A](./guides/mcp.md)** — MCP, skills, hooks, extensions, ACP,
  hub, scheduling, and connectors.
- **[Security](./guides/sandboxing.md)** — trust, approval modes, and sandbox
  profiles.
- **[Reference](./reference/cli.md)** — complete CLI, settings, and environment
  variable reference.
- **[Contributing](./contributing/development.md)** — build, test, and
  documentation workflows.

## Next steps

1. [Install M31A](./getting-started/installation.md).
2. [Set up authentication](./getting-started/authentication.md).
3. Follow the [quickstart](./getting-started/quickstart.md).
