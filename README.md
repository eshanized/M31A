<p align="center">
  <img src="./M31A.svg" alt="M31A AI coding agent logo" width="128" />
</p>

<h1 align="center">M31A</h1>

<p align="center">
  <strong>An open-source, terminal-first AI coding agent for software engineering workflows.</strong>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/m31a"><img src="https://img.shields.io/npm/v/m31a" alt="npm package version" /></a>
  <a href="https://www.npmjs.com/package/m31a"><img src="https://img.shields.io/npm/dm/m31a" alt="npm monthly downloads" /></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/node/v/m31a" alt="Node.js version requirement" /></a>
  <a href="https://github.com/eshanized/M31A/releases"><img src="https://img.shields.io/github/v/release/eshanized/M31A" alt="Latest GitHub release" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="MIT license" /></a>
</p>

<p align="center">
  <a href="#installation">Installation</a> |
  <a href="#quick-start">Quick start</a> |
  <a href="#key-features">Features</a> |
  <a href="#documentation">Documentation</a> |
  <a href="#development">Development</a>
</p>

M31A is an MIT-licensed agentic coding tool that brings NVIDIA NIM models into
an interactive terminal interface. It can explore codebases, edit files, run
developer commands, manage sessions, and integrate with external tools through
MCP servers, Agent Skills, extensions, and hooks.

Built with TypeScript and npm workspaces, M31A is designed for practical
software engineering tasks: understanding unfamiliar repositories, implementing
changes, reviewing diffs, running tests, and operating across isolated git
worktrees.

<p align="center">
  <img src="./.screenshots/image.png" alt="M31A terminal interface displaying workspace context and coding agent controls" width="900" />
</p>

## Quick start

### Requirements

- Node.js 20 or newer
- An [NVIDIA API key](https://build.nvidia.com/) for NVIDIA NIM authentication
- npm, or a compatible npx installation

### Run from npm

No global installation is required:

```bash
npx m31a
```

To install M31A globally:

```bash
npm install --global m31a
```

### Authenticate

Set an NVIDIA NIM API key in the environment:

```bash
export NVIDIA_API_KEY="nvapi-..."
m31a
```

M31A also supports interactive authentication through `/auth`. See the
[authentication guide](https://eshanized.is-a.dev/M31A/getting-started/authentication)
for configuration options.

## Installation

Choose the installation method that fits your workflow.

| Method             | Command                                                                                                     |
| ------------------ | ----------------------------------------------------------------------------------------------------------- |
| Run with npx       | `npx m31a`                                                                                                  |
| Global npm install | `npm install --global m31a`                                                                                 |
| GitHub release     | Download a tarball or standalone archive from [GitHub Releases](https://github.com/eshanized/M31A/releases) |

Launch M31A from a project directory:

```bash
cd /path/to/your/project
m31a
```

For more setup details, use the
[installation guide](https://eshanized.is-a.dev/M31A/getting-started/installation)
and
[quickstart tutorial](https://eshanized.is-a.dev/M31A/getting-started/quickstart).

## Using M31A

The interactive terminal UI accepts natural-language requests. M31A can read and
search a workspace, propose edits, execute approved shell commands, inspect
results, and continue from checkpoints in the session.

```text
Explain this repository and identify the main entry points.
```

```text
Implement the requested change, run the relevant tests, and summarize the diff.
```

### Common CLI examples

```bash
# Open the interactive terminal UI
m31a

# Start with a natural-language prompt
m31a "Review the current git diff"

# List available models
m31a --list-models

# Select a model
m31a --model nvidia/nemotron-3-ultra-550b-a55b

# Add another directory to the workspace
m31a --include-directories ../lib,../shared

# Require confirmation before edits and shell commands
m31a --approval-mode default

# Start with automatic edit approval
m31a --approval-mode auto_edit

# Resume the latest session
m31a --resume latest

# Start in an isolated git worktree
m31a --worktree

# Run a prompt without the interactive UI
m31a --prompt "Summarize failing tests"

# Produce structured headless output
m31a --prompt "Run tests" --output-format json
m31a --prompt "Run tests" --output-format stream-json
```

The `--worktree` and `--sandbox` options may require the relevant experimental
or platform support described in the
[CLI reference](https://eshanized.is-a.dev/M31A/reference/cli).

### CLI subcommands

| Command           | Purpose                                            |
| ----------------- | -------------------------------------------------- |
| `m31a mcp`        | Add, remove, enable, disable, and list MCP servers |
| `m31a extensions` | Install and manage M31A extensions                 |
| `m31a skills`     | List and manage Agent Skills                       |
| `m31a hooks`      | Migrate and manage hooks                           |
| `m31a models`     | List and manage model configurations               |
| `m31a hub`        | Manage the local background hub daemon             |
| `m31a schedule`   | Create, list, trigger, and delete scheduled runs   |
| `m31a connect`    | Manage chat connector integrations                 |

## Key features

- **Codebase-aware agent workflows:** Explore files, search code with ripgrep,
  edit through patches, execute shell commands, and inspect repository changes.
- **NVIDIA NIM model support:** Configure NVIDIA NIM and OpenAI-compatible
  models through the provider and model configuration system.
- **Workspace policies:** Control tool approval with `default`, `auto_edit`,
  `yolo`, and `plan` modes, plus workspace trust rules.
- **Sandbox isolation:** Use container or platform-specific sandboxes to reduce
  the impact of shell commands and file operations.
- **Session continuity:** Resume sessions, rewind checkpoints, compress context,
  and resume work in git worktrees.
- **MCP integrations:** Connect external systems and tools using Model Context
  Protocol servers.
- **Agent Skills and extensions:** Discover reusable instructions and extend
  M31A with custom extensions and hooks.
- **Headless automation:** Run prompts from scripts or CI with text, JSON, or
  streaming JSON output.
- **VS Code companion:** Use the included VS Code IDE companion integration
  alongside terminal workflows.

## Project configuration

M31A loads project instructions from an `M31A.md` file at the workspace root.
Use it to document repository conventions, verification commands, generated
files, and boundaries that should apply to every agent session.

```markdown
# Project context

- Use npm workspaces; do not edit generated files under `dist/`.
- Run `npm run preflight` before declaring work complete.
- Keep documentation changes consistent with existing VitePress content.
```

For persistent user and workspace settings, see the
[configuration guide](https://eshanized.is-a.dev/M31A/guides/configuration).

## Architecture

M31A is an npm-workspace monorepo organized around a terminal client and a core
agent runtime:

| Package                                    | Responsibility                                                                               |
| ------------------------------------------ | -------------------------------------------------------------------------------------------- |
| `packages/cli` (`@m31a/cli`)               | Ink terminal UI, CLI parsing, subcommands, ACP server, and interactive workflows             |
| `packages/core` (`@m31a/core`)             | Agent runtime, provider client, tools, policies, sandbox services, sessions, and MCP support |
| `packages/genai` (`@m31a/genai`)           | Shared structural types for model requests and responses                                     |
| `packages/devtools` (`@m31a/devtools`)     | Integrated developer-tools inspector                                                         |
| `packages/test-utils` (`@m31a/test-utils`) | Shared test utilities and harness support                                                    |
| `packages/vscode-ide-companion`            | VS Code IDE companion integration                                                            |

Additional directories contain standalone bundles, release assets, website
documentation, integration tests, evaluation suites, and build scripts.

## Development

Clone the repository and install dependencies:

```bash
git clone https://github.com/eshanized/M31A.git
cd M31A
npm install
```

Run the main validation commands:

```bash
npm run build
npm run test
npm run lint
npm run typecheck
```

Run the full repository preflight suite:

```bash
npm run preflight
```

Before contributing code or documentation, read
[CONTRIBUTING.md](./CONTRIBUTING.md). Use the
[development guide](https://eshanized.is-a.dev/M31A/contributing/development)
for workspace setup and testing conventions.

## Documentation

- [M31A documentation](https://eshanized.is-a.dev/M31A/)
- [Getting started](https://eshanized.is-a.dev/M31A/getting-started/installation)
- [CLI reference](https://eshanized.is-a.dev/M31A/reference/cli)
- [Tools and MCP](https://eshanized.is-a.dev/M31A/guides/tools)
- [Sandboxing](https://eshanized.is-a.dev/M31A/guides/sandboxing)
- [Session and context management](https://eshanized.is-a.dev/M31A/guides/sessions-and-context)
- [GitHub repository](https://github.com/eshanized/M31A)
- [npm package](https://www.npmjs.com/package/m31a)
- [GitHub releases](https://github.com/eshanized/M31A/releases)

## Contributing and support

- Report bugs or request features through
  [GitHub Issues](https://github.com/eshanized/M31A/issues).
- Read [CONTRIBUTING.md](./CONTRIBUTING.md) before submitting a pull request.
- Review the [project roadmap](./ROADMAP.md).
- Report security vulnerabilities privately through
  [GitHub Security Advisories](https://github.com/eshanized/M31A/security/advisories).

## License

M31A is maintained by **Eshan Roy** and released under the
[MIT License](./LICENSE).
