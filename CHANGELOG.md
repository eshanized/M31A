# Changelog

All notable changes to M31A are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
