<p align="center">
  <img src="./M31A.svg" alt="M31A open-source terminal AI coding agent logo" width="128" />
</p>

<h1 align="center">M31A — Open-Source Terminal AI Coding Agent</h1>

<p align="center">
  <strong>Terminal-first AI coding agent, static dependency analyzer, and Telegram-controllable CLI powered by NVIDIA NIM, Groq, OpenRouter, TokenRouter, OrcaRouter, and MCP.</strong>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/m31a"><img src="https://img.shields.io/npm/v/m31a?label=npm" alt="m31a npm package version" /></a>
  <a href="https://www.npmjs.com/package/m31a"><img src="https://img.shields.io/npm/d18m/m31a?label=npm%20total%20downloads" alt="m31a total npm downloads" /></a>
  <a href="https://www.npmjs.com/package/m31a"><img src="https://img.shields.io/npm/dm/m31a?label=npm%20monthly" alt="m31a monthly npm downloads" /></a>
  <a href="https://www.npmjs.com/package/m31a"><img src="https://img.shields.io/npm/dw/m31a?label=npm%20weekly" alt="m31a weekly npm downloads" /></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/node/v/m31a" alt="Node.js version requirement" /></a>
</p>

<p align="center">
  <a href="https://github.com/eshanized/M31A/releases"><img src="https://img.shields.io/github/v/release/eshanized/M31A" alt="Latest GitHub release" /></a>
  <a href="https://github.com/eshanized/M31A/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/eshanized/M31A/ci.yml?branch=master&label=CI" alt="CI build status" /></a>
  <a href="https://github.com/eshanized/M31A"><img src="https://img.shields.io/github/stars/eshanized/M31A?style=flat" alt="GitHub stars" /></a>
  <a href="https://m31a.tonmoyinfrastructure.org/"><img src="https://img.shields.io/badge/Website-M31A-ff5a4a" alt="Official M31A website" /></a>
  <a href="https://eshanized.is-a.dev/M31A/"><img src="https://img.shields.io/badge/Docs-VitePress-646CFF" alt="M31A VitePress documentation" /></a>
  <a href="https://build.nvidia.com/"><img src="https://img.shields.io/badge/Powered_by-NVIDIA_NIM-76B900" alt="Powered by NVIDIA NIM" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="MIT license" /></a>
</p>

<p align="center">
  <a href="./README.md">English</a> |
  <a href="./README.hi.md">हिन्दी</a> |
  <a href="./README.bn-BD.md">বাংলা (বাংলাদেশ)</a>
</p>

<p align="center">
  <a href="https://m31a.tonmoyinfrastructure.org/">Official Website</a> |
  <a href="#quick-start">Quick Start</a> |
  <a href="#installation">Installation</a> |
  <a href="#key-features">Key Features</a> |
  <a href="#m31a-impact-static-dependency-analysis">M31A Impact</a> |
  <a href="#m31a-remote-assistant-telegram">Telegram Remote</a> |
  <a href="#documentation">Documentation</a> |
  <a href="#faq">FAQ</a>
</p>

**M31A** is an MIT-licensed, open-source **AI coding agent in the terminal**
built for software engineers who want fast codebase exploration, safe file
editing, static dependency impact analysis, and scriptable headless automation.
Available from
[m31a.tonmoyinfrastructure.org](https://m31a.tonmoyinfrastructure.org/),
[npm (`m31a`)](https://www.npmjs.com/package/m31a), and OS-native installers on
[GitHub Releases](https://github.com/eshanized/M31A/releases), M31A supports
**NVIDIA NIM**, **Groq**, **OpenRouter**, **TokenRouter**, **OrcaRouter**, and
custom OpenAI-compatible endpoints inside an interactive TypeScript/Ink terminal
UI, with **Model Context Protocol (MCP)** tools, **Agent Skills**, **lifecycle
hooks**, **Telegram Remote Assistant (`m31a remote`)**, sandboxed execution, and
an **agentic execution runtime** featuring **M31A Impact**, **Telegram Remote
Assistant (`m31a remote`)**, and **native cross-platform installers**.

<p align="center">
  <img src="./.screenshots/start-screen.png" alt="M31A terminal AI coding agent interface displaying workspace context, diff tools, and agent controls" width="900" />
</p>

---

## Why Choose M31A?

- **Terminal-first & native everywhere:** Run immediately via `npx m31a`,
  install globally via `npm i -g m31a`, or download OS-native installers
  (`.pkg`/`.dmg`, `.deb`, `.rpm`, Arch `.pkg.tar.zst`, portable Windows `.exe`)
  with bundled Node.js SEA runtimes requiring zero preinstalled Node.js.
- **Multi-provider routing (`NIM`, `Groq`, `OpenRouter`, `TokenRouter`,
  `OrcaRouter`):** Connect directly to NVIDIA NIM (including Nemotron, DeepSeek,
  Llama, and Qwen coding models), Groq, OpenRouter, TokenRouter, OrcaRouter, or
  custom OpenAI-compatible endpoints with live catalogue search and model
  switching via `/model`.
- **Static Impact Analysis (`M31A Impact`):** Built-in dependency graph indexer
  for TypeScript, JavaScript, JSON manifests, and Python so both you and the
  agent know what a change affects before editing.
- **Remote coding agent control via Telegram (`m31a remote`):** Trigger tasks,
  inspect workspace status, and approve/deny tool permissions from Telegram over
  **Telegram Serverless (`tgcloud`)** or a **Self-Hosted Cloud Relay** while
  keeping source code and LLM keys strictly on your local workstation.
- **Safe by default:** Granular approval modes (`default`, `auto_edit`, `yolo`,
  `plan`), policy rules, OS keychain secret isolation, and container or OS-level
  sandboxing.
- **Extensible tooling & headless CI/CD:** Layer Model Context Protocol (MCP)
  servers, Agent Skills, lifecycle hooks, subagents, or structured `json` /
  `stream-json` automation onto the core runtime.

---

## Roadmap & Development Progress

M31A is evolving toward an autonomous software-engineering system built around
repository understanding, controlled execution, and verifiable results. The
roadmap is organized into seven milestones. Estimates are engineering-week
ranges for one experienced engineer, not fixed release dates.

**Overall roadmap progress:** `░░░░░░░░░░ 0% · 0/7 phases complete`

> Progress tracks completion of the strategic initiatives below, not the
> maturity or availability of existing M31A features. A phase is counted
> complete only when its documented exit criteria, tests, and documentation are
> satisfied. See the [detailed roadmap](./ROADMAP.md).

| Milestone                            | Scope                                                                                                                                        |  Estimate | Progress        |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- | --------: | --------------- |
| **0. Baseline & Architecture Audit** | Inventory existing subsystems, identify gaps and duplication, define interfaces, and establish reproducible baselines.                       | 1–2 weeks | `░░░░░░░░░░ 0%` |
| **1. M31A Impact Maturity**          | Harden incremental dependency indexing, symbol and module extraction, change-set analysis, graph queries, and analysis confidence.           | 4–6 weeks | `░░░░░░░░░░ 0%` |
| **2. Engineering Intelligence**      | Build structured repository context, explainable impact reports, change-risk signals, test metadata, and safe cache invalidation.            | 3–5 weeks | `░░░░░░░░░░ 0%` |
| **3. Autonomous Execution Runtime**  | Add persistent task graphs, dependency-aware scheduling, bounded concurrency, checkpoints, cancellation, and recovery.                       | 4–6 weeks | `░░░░░░░░░░ 0%` |
| **4. Verification Intelligence**     | Track acceptance criteria and real test/build evidence; add impact-informed test selection, independent review, and evidence-backed reports. | 3–5 weeks | `░░░░░░░░░░ 0%` |
| **5. M31A Agent Orchestra**          | Coordinate specialist agents with bounded permissions, isolated workspaces, conflict detection, integration, and review.                     | 4–6 weeks | `░░░░░░░░░░ 0%` |
| **6. Engineering Workspace UI**      | Deliver Overview, Session, Impact, Execution, Changes, and Verification views driven by stable runtime APIs.                                 | 3–5 weeks | `░░░░░░░░░░ 0%` |

**Indicative effort:** 22–35 engineering weeks if delivered mostly sequentially
by one experienced engineer. Some work may overlap after subsystem contracts
stabilize. Estimates may change following the baseline audit.

### Milestone acceptance checkpoints

- [ ] **Phase 0:** Current architecture documented; existing capabilities and
      gaps classified; baseline measurements reproducible.
- [ ] **Phase 1:** Incremental analysis agrees with clean rebuilds on the
      supported test corpus; graph semantics and limitations documented.
- [ ] **Phase 2:** Structured repository context and explainable impact/risk
      reports exposed through stable APIs.
- [ ] **Phase 3:** Multi-step tasks persist across interruption; dependencies,
      cancellation, retries, and concurrency are handled safely.
- [ ] **Phase 4:** Completion claims are backed by execution evidence; failed,
      skipped, and unavailable checks remain distinct.
- [ ] **Phase 5:** Delegated work is permission-bounded and isolated; conflicts
      are detected; integrated changes are reviewed and verified.
- [ ] **Phase 6:** Users can inspect task state, impact, execution, changes, and
      verification without relying on the full conversation history.

The roadmap also maintains continuing workstreams for provider reliability,
context management, MCP and tooling, IDE integration, security, quality, and CI.
These are detailed in [ROADMAP.md](./ROADMAP.md).

---

## Quick start

### Requirements

- **Native installers & GitHub Release binaries**: No preinstalled Node.js
  required (Node.js is embedded via Node.js SEA). On Linux, `glibc >= 2.28` is
  required (Debian 11+, Ubuntu 20.04+, RHEL/Rocky 9+, Arch Linux; Alpine/musl is
  not supported).
- **npm / npx / source installs**: **Node.js 20** or newer (`>=20.0.0`)
- An **[NVIDIA API key](https://build.nvidia.com/)** for NVIDIA NIM
  authentication (or Groq / OpenRouter / TokenRouter / OrcaRouter)

### Run from npm

No global installation is required:

```bash
npx m31a
```

To install the `m31a` CLI globally:

```bash
npm install --global m31a
```

### Authenticate

Set an API key for NVIDIA NIM (default provider), Groq, OpenRouter, TokenRouter,
or OrcaRouter and launch M31A:

```bash
export NVIDIA_API_KEY="nvapi-..."

# Optional additional built-in providers:
# export GROQ_API_KEY="gsk_..."
# export OPENROUTER_API_KEY="sk-or-..."
# export TOKENROUTER_API_KEY="tr-..."
# export TOKENROUTER_MODEL="z-ai/glm-5.2"
# Optional: export TOKENROUTER_BASE_URL="https://api.tokenrouter.com/v1"
# export ORCAROUTER_API_KEY="your-api-key"
# OrcaRouter defaults to orcarouter/auto (its automatic-routing model):
# export ORCAROUTER_MODEL="openai/gpt-4o-mini"
# export ORCAROUTER_BASE_URL="https://api.orcarouter.ai/v1"

# Optional: maximum decoded WebFetch response size (default: 10 MiB)
export M31A_WEB_FETCH_MAX_BYTES=10485760

m31a
```

M31A also supports interactive credential setup via `/auth` or `/model` (with
provider-grouped model browsing, fuzzy search, favorites, and runtime provider
switching), plus `m31a models providers` and `m31a models list --all`. See the
[authentication guide](./docs/content/en/1.getting-started/4.authentication.md)
for all supported configuration options.

`web_fetch` is M31A's built-in web retrieval tool. It accepts explicit
HTTP/HTTPS URLs and extraction instructions (supporting up to 20 URLs in
standard mode, or direct single-URL retrieval when `experimental.directWebFetch`
is enabled) using HTTP fetching and optional Lightpanda rendering; it does not
provide arbitrary keyword-based web discovery.

`M31A_WEB_FETCH_MAX_BYTES` sets the maximum decoded response body size for
WebFetch. It defaults to 10 MiB and accepts integer byte values from 1 KiB to 50
MiB; non-numeric or out-of-range values are ignored and the 10 MiB default is
used.

### Optional JavaScript rendering for WebFetch (Lightpanda)

`web_fetch` supports [Lightpanda](https://github.com/lightpanda-io/browser) as
an optional, separately installed headless browser-rendering backend for
JavaScript-rendered HTML pages. This rendering integration is scoped to
`web_fetch` and is separate from the interactive Chrome Browser Agent
(`agents.browser`).

Configure rendering in `settings.json` under `web`:

```json
{
  "web": {
    "renderer": "auto",
    "lightpanda": {
      "executable": "lightpanda",
      "timeoutMs": 20000,
      "maxOutputBytes": 250000
    }
  }
}
```

- **`auto` (default):** Fetches over HTTP first and invokes Lightpanda only when
  a successful HTML response appears to be a JavaScript-rendered application
  shell. If Lightpanda is not installed or fails, M31A preserves the HTTP
  result.
- **`http`:** Preserves HTTP-only retrieval and never launches Lightpanda.
- **`lightpanda`:** Renders successful HTML responses with Lightpanda (keeping
  HTTP retrieval for non-HTML payloads) and returns an actionable error if the
  executable is missing or rendering fails.

**Bundled & external binaries:** SEA executables and OS installers built with
`npm run build:binary` bundle a pinned, SHA-256-verified Lightpanda binary for
the host platform (Lightpanda 1.0.7; Linux x86_64/aarch64 with glibc and macOS
x86_64/aarch64; Windows has no native binary and requires WSL2), downloaded at
build time from the upstream release (`SKIP_LIGHTPANDA_DOWNLOAD=true` disables
this). Like ripgrep, these builds prefer the bundled binary over `PATH` when
`web.lightpanda.executable` is the default bare name `lightpanda`; an explicit
configured path is always honored as-is. npm/source installs do not bundle
Lightpanda — install it separately using the
[official Lightpanda installation guide](https://github.com/lightpanda-io/browser#install).
Lightpanda is invoked externally with `--block-private-networks` and
`--obey-robots` enabled, telemetry disabled
(`LIGHTPANDA_DISABLE_TELEMETRY=true`), bounded timeouts and output sizes, and
untrusted-content wrapping. Some websites with bot challenges or unsupported
browser APIs may still fail or return partial content. Lightpanda is third-party
software licensed under
[AGPL-3.0](https://github.com/lightpanda-io/browser/blob/main/LICENSE); builds
that bundle it ship the upstream license text alongside the binary
(`vendor/lightpanda/LICENSE-lightpanda.txt`).

---

## Installation

Choose the installation method that fits your workflow:

| Method             | Command / Source                                                                                                                              | Best For                                  |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| Run with npx       | `npx m31a`                                                                                                                                    | Trying M31A without a global install      |
| Global npm install | `npm install --global m31a`                                                                                                                   | Everyday Node.js developer setups         |
| Native OS package  | Download `.pkg`/`.dmg`, `.deb`, `.rpm`, `.pkg.tar.zst`, or portable `.exe` from [GitHub Releases](https://github.com/eshanized/M31A/releases) | Standard OS install without Node.js       |
| Standalone archive | Download `.tar.gz` or `.zip` from [GitHub Releases](https://github.com/eshanized/M31A/releases)                                               | Portable / air-gapped binary environments |
| Local source build | `git clone https://github.com/eshanized/M31A.git && npm install && npm run bundle`                                                            | Contributors and custom builds            |

#### Native installers & archives (`GitHub Releases`)

Every tagged release publishes OS-native packages alongside existing SEA
archives and `SHA256SUMS.txt`:

| Platform            | Installers & Packages                                                                   | Archive / Notes                                  |
| ------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Windows x64         | `m31a-vX.Y.Z-win32-x64.exe` (verified standalone executable)                            | `m31a-vX.Y.Z-win32-x64.zip`                      |
| macOS Apple Silicon | `m31a-vX.Y.Z-darwin-arm64.pkg`, `m31a-vX.Y.Z-darwin-arm64.dmg`                          | `m31a-vX.Y.Z-darwin-arm64.tar.gz`                |
| macOS Intel x64     | `m31a-vX.Y.Z-darwin-x64.pkg`, `m31a-vX.Y.Z-darwin-x64.dmg`                              | `m31a-vX.Y.Z-darwin-x64.tar.gz`                  |
| Linux x86_64        | `m31a_<ver>_amd64.deb`, `m31a-<ver>.x86_64.rpm`, `m31a-<ver>-x86_64.pkg.tar.zst` (Arch) | `m31a-vX.Y.Z-linux-x64.tar.gz` (`glibc>=2.28`)   |
| Linux ARM64         | `m31a_<ver>_arm64.deb`, `m31a-<ver>.aarch64.rpm`                                        | `m31a-vX.Y.Z-linux-arm64.tar.gz` (`glibc>=2.28`) |

Launch M31A from any project root:

```bash
cd /path/to/your/project
m31a
```

For full setup instructions, read the
[installation guide](./docs/content/en/1.getting-started/3.installation.md) and
[quickstart tutorial](./docs/content/en/1.getting-started/5.quickstart.md).

---

## Using M31A

The interactive terminal UI accepts natural-language engineering tasks. M31A can
read and search repositories with ripgrep, analyze dependency impact, propose
targeted patches, execute approved shell commands, inspect test output, and
resume from saved checkpoints.

```text
Explain this repository and identify the main entry points.
```

```text
Implement the requested change, check impact across callers, run the relevant tests, and summarize the diff.
```

### Common CLI examples

```bash
# Open the interactive terminal UI
m31a

# Start with a natural-language prompt
m31a "Review the current git diff"

# List available NVIDIA NIM models
m31a --list-models

# Select a specific model
m31a --model nvidia/nemotron-3-ultra-550b-a55b

# Add extra directories to the workspace context
m31a --include-directories ../lib,../shared

# Require confirmation before edits and shell commands
m31a --approval-mode default

# Start with automatic edit approval
m31a --approval-mode auto_edit

# Resume the latest session
m31a --resume latest

# Start in an isolated git worktree
m31a --worktree

# Run a prompt headlessly without the interactive UI
m31a --prompt "Summarize failing tests"

# Produce structured headless output for CI/CD pipelines
m31a --prompt "Run tests" --output-format json
m31a --prompt "Run tests" --output-format stream-json
```

See the [CLI reference](./docs/content/en/6.reference/cli.md) for all flags,
including `--worktree` and `--sandbox` platform requirements.

### CLI subcommands

| Command           | Purpose                                                                                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `m31a mcp`        | Add, remove, enable, disable, and list MCP servers                                                                                                           |
| `m31a extensions` | Install and manage M31A extensions                                                                                                                           |
| `m31a skills`     | List and manage reusable Agent Skills                                                                                                                        |
| `m31a hooks`      | Migrate and manage lifecycle hooks                                                                                                                           |
| `m31a models`     | List and manage model configurations                                                                                                                         |
| `m31a remote`     | Guided Telegram setup, gateway daemon, pairing, and remote control (`setup`, `start`, `connect`, `stop`, `status`, `pair`, `workspaces`, `config`, `doctor`) |
| `m31a hub`        | Manage the local background hub daemon                                                                                                                       |
| `m31a schedule`   | Create, list, trigger, and delete scheduled runs                                                                                                             |
| `m31a connect`    | Manage chat connector integrations                                                                                                                           |

### Key interactive slash commands

| Slash Command | Purpose                                                                                  |
| ------------- | ---------------------------------------------------------------------------------------- |
| `/impact`     | Inspect static dependency graph (`status`, `index`, `file`, `symbol`, `diff`, `explain`) |
| `/auth`       | Configure NVIDIA NIM or provider authentication interactively                            |
| `/mcp`        | Inspect connected Model Context Protocol servers and tools                               |
| `/skills`     | Discover and activate specialized Agent Skills                                           |

---

## Key features

- **Codebase-aware agent workflows:** Explore files, search code with ripgrep,
  edit through patches, execute shell commands, and review git diffs.
- **Multi-provider intelligence (`NIM`, `Groq`, `OpenRouter`, `TokenRouter`,
  `OrcaRouter`):** Configure built-in or custom OpenAI-compatible endpoints,
  search live model catalogues in `/model`, and switch providers without
  restarting sessions.
- **OS-native installers & standalone SEA binaries:** Distribute and install
  directly on Windows (standalone `.exe` / `.zip`), macOS Intel/Apple Silicon
  (`.pkg`, `.dmg`), and Linux x86_64/ARM64 (`.deb`, `.rpm`, Arch `.pkg.tar.zst`)
  with embedded ripgrep and native modules—no preinstalled Node.js required.
- **M31A Remote Assistant (`m31a remote`):** Control your local workspace agent
  from Telegram through either Telegram Serverless or a self-hosted WebSocket
  relay, with inline permission buttons and strict keychain credential
  isolation.
- **M31A Impact code intelligence:** Build an incremental local dependency graph
  and query callers, importers, and blast radius before applying changes.
- **Optional Lightpanda WebFetch rendering:** Render JavaScript-heavy
  documentation pages cleanly when `web_fetch` encounters an app shell, with
  private-network blocking and robots enforcement.
- **Workspace policies & approval modes:** Control tool approval with `default`,
  `auto_edit`, `yolo`, and `plan` modes, plus workspace trust rules and TOML
  policies.
- **Sandbox isolation:** Run commands inside Docker, Podman, or OS-level
  sandboxes to minimize the blast radius of shell and file operations.
- **Session continuity & git worktrees:** Resume sessions, rewind checkpoints,
  compress long context windows, and isolate experiments in git worktrees.
- **MCP, Agent Skills, extensions & hooks:** Connect external tools with Model
  Context Protocol servers, load reusable `SKILL.md` skills, and customize
  lifecycle hooks.
- **Headless CI/CD automation:** Run prompts non-interactively with text, JSON,
  or streaming JSON output, or schedule recurring jobs via `m31a hub` and
  `m31a schedule`.

---

## M31A Impact (Static Dependency Analysis)

M31A includes a native static code-intelligence engine (`@m31a/core`) that
builds a checksum-verified local dependency graph (`SemanticDependencyGraph`)
using TypeScript AST analysis, JSON manifest parsing, and Python lexical
extraction:

- **`/impact` slash command:** Run `/impact status`, `/impact index`,
  `/impact file <path>`, `/impact symbol <name>`, `/impact diff`, or
  `/impact explain` right from the terminal.
- **`impact_analysis` agent tool:** Available in both `default` and `plan`
  read-only modes so the model can trace blast radius before proposing edits.
- **Execution coverage (LCOV) & team coordination:** Maps workspace
  `coverage/lcov.info` line hits onto affected files and symbols (keeping
  unmeasured targets distinct from `0%`), and checks static dependencies in both
  directions before starting parallel `agent_team` tasks.

Learn more in the
[M31A Impact guide](./docs/content/en/4.guides/impact-analysis.md).

---

## M31A Remote Assistant (Telegram)

Control your local M31A coding agent remotely from a private Telegram chat while
all source code, shell execution, sandboxing, session transcripts, and LLM API
keys remain strictly on your workstation:

- **Guided onboarding:** Run `m31a remote setup` inside a repository to generate
  a 256-bit gateway secret, trust and register the workspace allowlist, and
  choose your transport track.
- **Two self-owned backends:**
  - **Telegram Serverless (`integrations/telegram-serverless`)** — isolated V8
    workers + SQLite connecting to your local gateway over HTTPS.
  - **Self-Hosted Cloud Relay (`integrations/remote-cloud`)** — Node.js relay
    with outbound WebSocket tunneling (`m31a remote connect`), removing the need
    for inbound ports or reverse proxies.
- **Real-time interactive approvals:** Executes tasks against `m31a --acp`,
  streams progress into Telegram, and lets you approve or reject tool calls via
  inline buttons (`/pair`, `/new`, `/status`, `/cancel`, `/model`).

Read the
[Telegram Remote Assistant reference](./docs/content/en/5.integrations/telegram-remote-assistant.md)
or follow the
[step-by-step Telegram tutorial](./docs/content/en/3.tutorials/telegram-remote-assistant.md).

---

## Project configuration

M31A loads repository instructions from an `M31A.md` file at the workspace root.
Use it to document repository conventions, verification commands, generated
files, and boundaries that apply to every agent session:

```markdown
# Project context

- Use npm workspaces; do not edit generated files under `dist/`.
- Run `npm run preflight` before declaring work complete.
- Keep documentation changes consistent with existing Docus content.
```

For user and workspace settings, see the
[configuration guide](./docs/content/en/4.guides/configuration.md).

---

## Architecture

M31A is an npm-workspace monorepo organized around a terminal client and a core
agent runtime:

| Package                                    | Responsibility                                                                            |
| ------------------------------------------ | ----------------------------------------------------------------------------------------- |
| `packages/cli` (`@m31a/cli`)               | Ink terminal UI, CLI parsing, subcommands, ACP server, and interactive workflows          |
| `packages/core` (`@m31a/core`)             | Agent runtime, NVIDIA NIM client, M31A Impact engine, tools, policies, sandboxes, and MCP |
| `packages/genai` (`@m31a/genai`)           | Shared structural types for model requests and responses                                  |
| `packages/devtools` (`@m31a/devtools`)     | Integrated developer-tools inspector                                                      |
| `packages/test-utils` (`@m31a/test-utils`) | Shared test utilities and harness support                                                 |

---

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
[CONTRIBUTING.md](./CONTRIBUTING.md) and the
[development guide](./docs/content/en/7.contributing/development.md).

---

## Documentation

- [Official M31A website](https://m31a.tonmoyinfrastructure.org/)
- [M31A documentation site (Docus)](https://eshanized.is-a.dev/M31A/)
- [Installation guide](./docs/content/en/1.getting-started/3.installation.md)
- [Quickstart tutorial](./docs/content/en/1.getting-started/5.quickstart.md)
- [CLI reference](./docs/content/en/6.reference/cli.md)
- [M31A Impact analysis](./docs/content/en/4.guides/impact-analysis.md)
- [Telegram Remote Assistant](./docs/content/en/5.integrations/telegram-remote-assistant.md)
- [Tools and MCP](./docs/content/en/4.guides/tools.md)
- [Sandboxing](./docs/content/en/4.guides/sandboxing.md)
- [Session and context management](./docs/content/en/4.guides/sessions-and-context.md)
- [Native installer & packaging architecture](./packaging/README.md)
- [Changelog](./CHANGELOG.md)
- [GitHub repository](https://github.com/eshanized/M31A)
- [npm package (`m31a`)](https://www.npmjs.com/package/m31a)
- [GitHub releases](https://github.com/eshanized/M31A/releases)

---

## FAQ

### What is M31A?

M31A ([m31a.tonmoyinfrastructure.org](https://m31a.tonmoyinfrastructure.org/))
is an open-source, terminal-first AI coding agent CLI written in TypeScript with
built-in support for **NVIDIA NIM**, **Groq**, **OpenRouter**, **TokenRouter**,
**OrcaRouter**, and **MCP**. It helps developers inspect codebases, analyze
dependency impact, apply reviewed edits, run tests, control sessions remotely
from Telegram, and automate CI/CD workflows.

### How do I install M31A?

Run `npx m31a` to launch immediately without a global install, run
`npm install --global m31a` (requires Node.js 20+) via
[npm](https://www.npmjs.com/package/m31a), or download a standalone OS-native
installer (`.pkg`, `.dmg`, `.deb`, `.rpm`, Arch `.pkg.tar.zst`, or Windows
`.exe`) from [GitHub Releases](https://github.com/eshanized/M31A/releases) with
no Node.js preinstallation required.

### Can M31A run in CI/CD or headless scripts?

Yes. Use `m31a --prompt "..." --output-format json` or `stream-json` for
machine-readable non-interactive execution in scripts and CI pipelines.

---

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
