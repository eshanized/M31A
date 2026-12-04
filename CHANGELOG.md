# Changelog

All notable changes to M31A are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [v0.2.3] - 2026-12-04

### Added

- **Execution-aware M31A Impact (`@m31a/core`):** Added LCOV report discovery
  and parsing (`lcov.ts`, `executionCoverage.ts`) with `mtime`/size caching,
  package-level `SF:` path resolution, symbol-range coverage mapping,
  `maxResults` slicing, and explicit unmeasured (`null`) state reporting instead
  of synthetic zero coverage (`#136`).
- **Agent behavior graph primitives (`@m31a/core`):** Added `AgentBehaviorGraph`
  and `buildAgentBehaviorGraph` (`behaviorGraph.ts`) for deterministic modeling
  of agents, tools, MCP servers, skills, policies, and evaluations with explicit
  unresolved-reference tracking (`#136`).
- **Impact-informed team coordination (`@m31a/core`):** Added symlink-safe
  `expandOwnedSourceFiles`, bidirectional static dependency checks
  (`findSemanticOwnershipConflicts`, `inspectSemanticTaskOwnership`), serialized
  `task_add`/`task_claim` validation, and `dependsOn` awareness in `agent_team`
  (`#136`).
- **Proof-graph CI coverage gate & localized docs:** Enforced 100% statement,
  branch, function, and line coverage across the proof-graph modules
  (`vitest.proof-graph.config.ts`) (`#136`) and added English, Hindi, and Bangla
  guides with localized VitePress navigation (`#135`).

### Changed

- **Rate-limit-aware retry policy (`@m31a/genai`, `@m31a/core`, `@m31a/cli`):**
  Centralized retry scheduling with `Retry-After` / rate-limit header handling,
  stream retry wiring, and updated default `general.maxAttempts` to `11`
  (`#133`).
- **Skill activation UI & companion bridge (`@m31a/cli`,
  `m31a-ide-companion`):** Grouped multiple skill activations in the activity UI
  (`#132`, `#134`) and updated the VS Code companion MCP bridge to `0.2.3`.

### Fixed

- **CLI settings, trust, and terminal UX reliability (`@m31a/cli`):** Synced
  workspace trust updates into `LoadedSettings`, shared the active settings
  instance, rolled back failed settings writes, aligned `M31A_HOME` and worktree
  paths, aligned `autoExecute`/`requiresArgs` slash-command flags, validated
  unknown `/plan` and `/skills` subcommands, filtered thought parts in `/copy`,
  and hardened command palette, `/shortcuts`, `/tasks`, `/docs`, `/extensions`,
  API key masking, and session browser recovery flows (`#131`).

## [v0.2.2] - 2026-12-03

### Added

- **Durable agent teams & bounded nested delegation (`@m31a/core`,
  `@m31a/cli`):** Added bounded nested delegation depth guards, isolated
  specialist git worktrees, persisted team state and file-path ownership
  tracking, serialized teammate execution, and configurable agent team settings
  (`#123`).
- **Lightpanda web rendering backend (`@m31a/core`, `@m31a/cli`):** Added
  optional Lightpanda headless rendering (`auto`, `http`, `lightpanda` modes)
  for `web_fetch` with shell detection, settings schema wiring, and
  documentation.
- **Multilingual documentation & roadmap tracker:** Added Hindi (`hi`) and
  Bangla (`bn`) VitePress documentation locales, translated tutorials,
  multilingual READMEs (`README.hi.md`, `README.bn-BD.md`), expanded
  `ROADMAP.md` with milestone tracking, and added visual documentation
  screenshots.
- **VS Code workspace & companion updates:** Updated `.vscode` extensions,
  launch configurations, and tasks, and updated the VS Code companion MCP bridge
  to `0.2.2`.

### Changed

- **Source-backed web search & fetch (`@m31a/core`):** Replaced provider-bound
  search with Exa-backed `web_search` and direct HTTP `web_fetch` retrieval with
  DNS/redirect/credential security hardening (`#122`).
- **Provider-neutral branding cleanup:** Removed legacy Gemini and Google
  references, account validation, user tiers, and quota services across
  `@m31a/genai`, `@m31a/core`, `@m31a/cli`, `m31a-ide-companion`, tooling
  scripts, tests, and documentation.
- **CI/CD & workflow upgrades:** Forwarded Docker Hub secrets and expanded
  Docker workflow trigger paths (`#119`), and upgraded GitHub Actions workflow
  actions from Node.js 20 to Node.js 24 (`actions/upload-artifact`,
  `actions/download-artifact`, `docker/setup-buildx-action`,
  `docker/build-push-action`, `actions/configure-pages`,
  `actions/upload-pages-artifact`).

### Fixed

- **Agent team state & cancellation lifecycles (`@m31a/core`):** Hardened
  persisted team state, interrupted-run recovery, and agent cancellation
  lifecycles (`#130`).
- **M31A Impact correctness (`@m31a/core`):** Hardened risk scoring, incremental
  indexing, TypeScript parser diagnostics, and isolated test `M31A_HOME` state
  (`#120`).
- **Documentation site build (`website/`):** Repaired VitePress build and Bangla
  locale layout (`#121`).

## [v0.2.1] - 2026-12-02

### Added

- **M31A Impact (`@m31a/core`):** Native static code-intelligence and dependency
  impact-analysis subsystem (`ImpactSourceDiscovery`, `LanguageProviderRegistry`
  with TypeScript AST, JSON manifest, and Python lexical providers,
  `SemanticDependencyGraph`, incremental `ImpactIndexer`,
  `ImpactAnalysisEngine`, and `ImpactService`) with Node >=20 compatible atomic
  persistence and checksum recovery.
- **`impact_analysis` tool (`@m31a/core`):** Read-only model-facing tool
  (`Kind.Search`) supporting `symbol`, `file`, `diff`, `explain`, and `status`
  modes, allowed in Default and Plan modes via `read-only.toml` and
  `PLAN_MODE_TOOLS`.
- **`/impact` command (`@m31a/cli`):** Interactive CLI slash command (`status`,
  `index`, `file`, `symbol`, `diff`, `explain`) registered in
  `BuiltinCommandLoader`.
- **IDE diagnostics enrichment (`@m31a/core`):** Read-only `getDiagnostics`,
  `isConnected`, and `hasDiagnosticsCapability` methods on `IdeClient` to enrich
  impact reports when the companion extension is connected.
- **System prompt architecture & evaluations:** Core, specialist, and utility
  prompt architecture phases (Phases C, D, and F), runtime security hardening,
  API key sanitization, and summarization prompt updates.
- **Documentation & build tooling:** Added
  [M31A Impact guide](website/docs/guides/impact-analysis.md) and
  `install-local` / `uninstall-local` targets in `Makefile`.

### Changed

- Enhanced `git_status` / `git_diff`, `kill_background_process`, agent team
  execution, Anthropic/OpenAI Responses protocol generators, session search
  JSONL/subdirectory indexing, safety checkers, NVIDIA NIM content generator,
  and `@m31a/devtools` network log capacity.
- Updated GitHub Actions dependencies (`actions/checkout`, `actions/setup-node`,
  `actions/deploy-pages`, `docker/login-action`).

### Removed

- Removed outdated audit files for system-prompt evaluation, migration matrix,
  and precedence model.

## [v0.2.0] - 2026-11-30

- Initial `0.2.0` release with cross-platform SEA binaries, VitePress
  documentation site, and VS Code companion extension.
