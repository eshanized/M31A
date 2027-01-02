---
title: Architecture
description: M31A workspace packages, runtime flow, build pipeline, and on-disk layout.
---

M31A is a TypeScript monorepo using npm workspaces. It builds to JavaScript,
bundles into a single CLI entry point, and can also be packaged as a
single-executable application (SEA).

## Workspace packages

| Package | Directory | Responsibility |
| --- | --- | --- |
| `@m31a/cli` | `packages/cli` | Ink/React terminal UI, yargs CLI, slash commands, ACP, hub, schedules, connectors. |
| `@m31a/core` | `packages/core` | Agent loop, NIM client, prompt construction, tools, policies, hooks, skills, services, sandbox helpers. |
| `@m31a/genai` | `packages/genai` | Structural request and response types bridged to NVIDIA NIM. |
| `@m31a/devtools` | `packages/devtools` | Integrated developer tools inspector. |
| `@m31a/test-utils` | `packages/test-utils` | Shared test utilities and harness. |

ESLint enforces import boundaries between packages; use package imports rather
than relative paths across workspaces.

## Runtime flow

1. **Entry point** — `packages/cli/src/m31a.tsx` (built to `dist/index.js`;
   published as `bundle/m31a.js`).
2. **Argument parsing** — `parseArguments()` in `config/config.ts` registers
   subcommands and validates flag combinations.
3. **Configuration** — settings are loaded from user, workspace, system, and
   admin scopes; trust and policy state are resolved.
4. **Runtime construction** — `Config` in `@m31a/core` wires up models, tools,
   hooks, MCP clients, skills, and services.
5. **Agent loop** — prompts are constructed with workspace context (`M31A.md`,
   include directories), sent through the active provider generator (`nvidia-nim`
   via `NvidiaNimContentGenerator`, or `groq` / `openrouter` / `tokenrouter` /
   `orcarouter` / `rapidrouter` / `cloudflare-workers-ai` / `freeai` / custom
   OpenAI-compatible providers
   via `OpenAICompatibleChatGenerator`), and
   streamed back into the Ink UI or headless output. Active provider and model
   selection can switch atomically at runtime via `Config.selectModel()`.
6. **Tool execution** — tool calls pass through policy and approval checks,
   hooks, and optional sandboxing before execution.
7. **Persistence** — session records, checkpoints, and a SQLite session search
   index are written locally.

## Key subsystems

- **Provider registry & model catalogue** —
  `packages/core/src/providers/registry.ts` and
  `packages/core/src/providers/catalogue/` manage built-in (`nvidia-nim`,
  `groq`, `openrouter`, `tokenrouter`, `orcarouter`, `rapidrouter`,
  `cloudflare-workers-ai`, `freeai`)
  and custom providers (supporting `openai-chat`, `openai-responses`, and
  `anthropic` wire protocols), standardized metadata and compatibility helpers,
  per-provider discovery adapters, normalized model metadata/pricing, and
  persistent catalogue caching. OrcaRouter's adapter normalizes its inline
  `architecture`, `supported_endpoint_types`, `endpoint_capabilities`,
  `supported_parameters`, and `pricing` fields without external metadata
  lookups.
- **Content generators** —
  `packages/core/src/providers/openaiChatGenerator.ts` (generic OpenAI chat
  completions) and `packages/core/src/core/nvidiaNimContentGenerator.ts`
  (NVIDIA NIM extensions).
- **Tool system** — `packages/core/src/tools/`; see
  [Built-in tools](/en/guides/tools).
- **Policy engine** — `packages/core/src/policy/`; see
  [Approval modes](/en/guides/approval-modes).
- **Context compression** — `packages/core/src/context/`; see
  [Sessions and context](/en/guides/sessions-and-context).
- **MCP** — `packages/core/src/tools/mcp-client-manager.ts` and
  `packages/core/src/mcp/`.
- **Hooks** — `packages/core/src/hooks/`.
- **Skills** — `packages/core/src/skills/`.
- **ACP** — `packages/cli/src/acp/`.
- **Task execution lifecycle & shell policy** —
  `packages/core/src/services/taskExecutionController.ts`,
  `packages/core/src/services/taskShellPolicy.ts`, and
  `packages/core/src/prompts/user-request.ts` enforce authoritative user
  request provenance, validated task phases, `authorizedWriteScope`,
  capability-aware shell/verification policies, and semantic stall detection.
- **Filesystem service capabilities** —
  `packages/core/src/services/fileSystemService.ts` exposes backend capability
  flags, standardized `ENOTSUP` errors, and streaming BOM-aware range reads.
- **Project profile** — `packages/core/src/project-profile/` performs bounded,
  read-only stack detection and skill matching.
- **Impact analysis** — `packages/core/src/impact/`; see
  [Impact Analysis](/en/guides/impact-analysis).
- **Native LSP** — `packages/core/src/lsp/`; see [Native LSP](/en/guides/lsp).
- **Web rendering** — `packages/core/src/web/rendering/` and
  `packages/core/src/web/lightpanda/` (optional Lightpanda JS rendering).
- **Safety checkers** — `packages/core/src/safety/` (`allowed-path`,
  `plan-mode-command-guard`, and experimental `conseca`).
- **Routing, availability, and fallback** — `packages/core/src/routing/`,
  `packages/core/src/availability/`, and `packages/core/src/fallback/`.
- **External session continuation** — `packages/core/src/external/`; see
  [External session continuation](/en/guides/external-session-continuation).
- **Voice transcription** — `packages/core/src/voice/`; see
  [Voice mode](/en/guides/voice-mode).
- **Remote gateway, hub, schedules, and connectors** —
  `packages/cli/src/remote/`, `packages/cli/src/hub/`,
  `packages/cli/src/schedules/`, and `packages/cli/src/connectors/`.
- **Sandbox** — `packages/cli/src/utils/sandbox.ts` and macOS profile files.

## Build and bundle pipeline

| Command | Effect |
| --- | --- |
| `npm run build` | Compile all workspaces via `scripts/build.js`. |
| `npm run bundle` | Generate build info, bundle with esbuild, copy assets. |
| `npm run build:all` | Build packages and the sandbox image. |
| `npm run build:binary` | Build a SEA binary via `scripts/build_binary.js`. |
| `npm run generate` | Generate git commit information. |
| `npm run clean` | Remove generated artifacts. |
| `npm run preflight` | Clean, install, format, build, lint, typecheck, test. |

`esbuild.config.js` produces `bundle/m31a.js`. `scripts/copy_bundle_assets.js`
copies bundled assets; when a root `docs/` directory is present it is copied to
`bundle/docs/` and `packages/core/dist/docs/`.

## On-disk layout

| Path | Purpose |
| --- | --- |
| `~/.m31a/settings.json` | User settings. |
| `~/.m31a/keybindings.json` | User keybinding overrides. |
| `<project>/.m31a/` | Workspace settings, commands, skills, custom sandbox files. |
| `M31A.md` | Workspace context instructions. |
| `bundle/` | Bundled CLI and example assets. |
| `schemas/settings.schema.json` | Generated settings JSON Schema. |

## Design principles

- **Terminal first.** The UI is React rendered through Ink; every capability is
  also reachable without a mouse.
- **One core, several front ends.** The interactive TUI, headless mode, and ACP
  all drive the same `@m31a/core` runtime.
- **Explicit authorization.** Model output never executes directly; it proposes
  tool calls that pass confirmation, policy, hooks, and sandbox boundaries.
- **Scoped extensibility.** MCP, skills, hooks, and commands attach
  through narrow interfaces rather than forking the agent loop.
- **Local-first state.** Settings, session records, and credentials stay under
  the user's configuration directory by default.

## Extensibility seams

| Seam | Contract | Guide |
| --- | --- | --- |
| Tools | Typed declarations in `@m31a/core` | [Tool reference](/en/reference/tools) |
| MCP | External servers exposing tools, resources, prompts | [MCP](/en/guides/mcp) |
| Skills | `SKILL.md` with front matter | [Skills](/en/guides/skills) |
| Hooks | JSON-in/JSON-out commands on lifecycle events | [Hooks](/en/guides/hooks) |
| ACP | JSON-RPC over stdio | [ACP](/en/guides/acp) |

## Release artifacts

The release workflow publishes npm packages, source and bundle tarballs,
cross-platform SEA binaries, and a sandbox container image. See
[Installation](/en/getting-started/installation) and
[Releases](/en/reference/releases).

## Next steps

See [Contributing](/en/contributing/development) for development workflows.
