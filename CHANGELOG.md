# Changelog

All notable changes to M31A are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [v2.8.0] - 2027-01-02

### Added

- **FreeAI built-in provider (`@m31a/core`, `@m31a/cli`):** Added first-class
  `freeai` provider (`auto/coding:free` default model,
  `https://www.freeai.com/api/v1` base URL) configured via `FREEAI_API_KEY` with
  optional `FREEAI_BASE_URL` and `FREEAI_MODEL` overrides. It reuses the generic
  OpenAI Chat Completions path with FreeAI-strict wire behavior (no
  `stream_options`/`seed`/`stop`/`top_k`; `reasoning_effort` only when discovery
  advertises reasoning) and a dedicated discovery adapter that maps `free: true`
  catalogue entries to zero-cost pricing and excludes tool-selection-only
  entries (`#409`, `#410`).

### Changed

- **Simplified workspace sidebar (`@m31a/cli`, `docs/`):** Refactored the
  sidebar into dashboard cards by removing duplicate API-key lists, the
  duplicate auth row, MCP status, skill activity, OpenRouter quota, hostname,
  session ID, and memory usage sections, along with obsolete sidebar-only
  components, settings, keybindings, docs, tests, and snapshots. Preserved
  intra-card item ordering and memoized `hasTodos` (`#411`).
- **Chocolatey packaging (`packaging/`, `scripts/`):** Added the Chocolatey icon
  and description with listing validation (`#381`).
- **Dependencies & CI:** Updated `ink-gradient` (`4.0.1`), `open` (`11.0.4`),
  `cross-env` (`10.1.0`), `lint-staged` (`17.7.0`), `@types/minimatch`
  (`6.0.0`), remote-cloud Node Docker base (`#383`), and GitHub Actions
  dependencies (`#384`).

### Fixed

- **Security & ReDoS hardening (`@m31a/core`, `@m31a/cli`):** Resolved confirmed
  code-scanning alerts and polynomial ReDoS patterns; hardened GNU `sort` (`-R`,
  `-T`, and unambiguous long-option prefixes), `rg`, and `uniq` policy checks,
  `git_diff` combined-diff (`--cc`/`--combined`) and `--stat` pipe filtering,
  OpenCode version token parsing, and chained/subscript call detection in the
  Python impact provider (`#406`).
- **Transactional `apply_patch` rollback (`@m31a/core`):** Added pre-flight
  checks and reverse-order rollback journaling for partial commits on failure,
  including indeterminate rejected mutations, move source `ENOENT`, and
  final-operation aborts (`#212`, `#405`).
- **Provider audit & protocol fixes (`@m31a/core`, `@m31a/cli`):** Fixed
  TokenRouter, NVIDIA NIM, OpenRouter, Cloudflare Workers AI, and protocol
  generator bugs (`#401`, `#402`, `#403`), enforced `allowedFunctionNames` in
  OpenAI tool mapping (`#400`), hardened upstream `429` handling, error
  surfacing, and discovery auth checks (`#399`), and separated unindexed tool
  calls when the first ID is missing (`#395`).
- **Sandboxed search & Plan mode FS (`@m31a/core`):** Fixed sandboxed ripgrep
  and SEA discovery, `grep` fallback behavior, and Plan mode filesystem calls
  (`#407`).
- **Background output cancellation (`@m31a/core`):** Made
  `read_background_output` delay cancellation-aware and bounded to `[0, 30000]`
  ms (`#210`, `#404`).
- **Hooks & search correctness (`@m31a/core`):** Excluded thought parts from
  GenAI hook payloads (`#380`, `#398`) and prevented `SearchText` false empty
  results (`#396`, `#397`).
- **Path & test portability (`@m31a/core`, `@m31a/cli`):** Parsed `shortenPath`
  by path style while keeping POSIX absolute paths with literal backslashes
  POSIX-styled (`#410`), fixed Windows path/line-ending test portability
  (`#408`), and resolved team persistence, dialog edit, and perf header test
  races (`54aab99f`).

## [v2.7.1] - 2026-12-29

### Added

- **Verification engine, `verify` tool, and `/check` command (`@m31a/core`,
  `@m31a/cli`):** Added project verification recipe discovery
  (`discoverVerificationRecipe`), redacted failure output parsing, Impact/native
  targeted test selection, policy-safe `verify` tool execution validated through
  `run_shell_command` policy, `mutationEpoch` / scope / per-category
  verification tracking in `TaskExecutionController`, and `/check` across
  interactive, headless, and ACP command paths (`#336`, `#353`).
- **Live execution graph TUI for agent teams (`@m31a/cli`, `@m31a/core`):**
  Added `/teams` (alias `/team`) opening `TeamExecutionDialog` with live
  `TeamEvent` streaming, task filtering and collapsing, event timeline toggle,
  read-only worktree Git status/diff drill-down (`g`, guarded inside
  `.m31a/worktrees`), mailbox message sending (`m`), and run cancellation (`x`)
  routed through `agent_team` (`#239`, `#357`).

### Changed

- **Backend-aware file discovery & capability gating (`@m31a/core`, `@m31a/cli`,
  `docs/`):** Gated `glob`, `list_directory`, and `grep_search` on effective
  filesystem backend capabilities across workspace roots, added sandbox-native
  read-only `__glob` virtual command support for Linux (`bwrap`) and macOS
  (Seatbelt), added permission-gated ACP terminal `glob` execution, withheld
  unsupported discovery tools from declarations and prompts with
  `UNSUPPORTED_BACKEND_CAPABILITY` (`ENOTSUP`) instead of falling back to the
  host filesystem, and updated sandboxing, ACP, and tools documentation (`#354`,
  `#359`, `#365`).
- **Cross-platform installer & docs sync (`README.md`, `docs/`,
  `.github/workflows/release.yml`):** Documented official cross-platform
  installers (`install.sh`, `install.ps1`, `install.cmd`) and `SHA256SUMS.txt`
  verification in release workflows and installation guides, updated docs for
  `verify`, `/check`, `/teams`, and capability-aware discovery across EN/BN/HI,
  and synced localized docs.

### Fixed

- **Full-file `isEmpty` scan and whitespace-prefixed line truncation
  (`@m31a/core`):** Scanned `isEmpty` in 64 KiB chunks (matching
  `STREAM_CHUNK_SIZE`) to detect content after long leading whitespace (~12x
  fewer syscalls on large whitespace files), and retained line content after
  whitespace prefixes exceeding `MAX_LINE_LENGTH_TEXT_FILE` consistently across
  `streamTextRangeFromBytes`, `sliceTextContent`, and grep formatting while only
  marking `[truncated]` when retained content is actually cut (`#376`).
- **Tool-call pipeline, protocol, scheduler, MCP, and ACP defects (`@m31a/core`,
  `@m31a/cli`):** Resolved remaining issue `#372` defects across
  `wait_for_previous`, protocol generators (`openaiChatGenerator`,
  `protocolGenerators`), scheduler execution/state management, tool result
  caching and distillation, MCP/ACP transports and resource handling, Draft
  2019-09 JSON Schema handling, and CLI streaming (`#374`).
- **Tool execution, scheduler, provider, and sandbox invariants (`@m31a/core`,
  `@m31a/cli`):** Finalized non-terminal active calls on abort, kept hook `ask`
  from overriding `DENY`, cleared waiting state in `finally`, keyed
  `ToolConfirmationMessage` by `callId`, preserved hook-overridden tools on
  model change, mapped assembled calls by `callId`, guarded explicit tool index
  collisions, preserved malformed JSON args as `_raw`, hashed invalid Mistral
  tool call IDs deterministically, validated CodeMode `glob` cwd/entries and
  captured `Object.assign`/`Object.create`, rejected escaping `verify` recipe
  `cwd`, sanitized `memoryTool` filenames, preserved trailing newlines and BOM
  on reload, passed `-e` before grep patterns, accepted Draft 2020-12 `$schema`,
  and hardened `McpComplianceTransport`/disconnect cleanup.
- **Sandbox network access & login-shell `PATH` discovery (`@m31a/core`,
  `@m31a/cli`):** Synthesized `sandboxConfig` when `security.toolSandboxing` is
  enabled without a loaded sandbox config so `tools.sandboxNetworkAccess` and
  `tools.sandboxAllowedPaths` are preserved, applied
  `tools.sandboxNetworkAccess: false` cleanly via boolean AND (`#275`), included
  `config.getSandbox()?.networkAccess` in `ShellTool` proactive network checks,
  and passed `discoverLoginShellPath: true` consistently across `verify`,
  `shellProcessor`, and `useExecutionLifecycle` (`#369`).
- **CodeMode host-realm isolation (`@m31a/core`):** Prevented
  `Promise.prototype.then` host-realm escape in CodeMode (`#208`, `#367`).
- **Canonical Core Agent Contract injection (`@m31a/core`):** Always injected
  the canonical Core Agent Contract for shared-core agents (`#348`, `#366`).
- **`apply_patch` duplicate and conflicting path rejection (`@m31a/core`):**
  Rejected duplicate and conflicting target paths within `apply_patch` (`#211`,
  `#358`).
- **`TodoTray` latest-update selection & layout visibility (`@m31a/cli`,
  `@m31a/core`):** Scanned tool groups newest-first with a `TodoList` guard so
  cleared/updated lists win over stale entries, and kept `TodoTray` visible
  across full, compact, inline-buffer, no-sidebar, `showSessionStatus=false`,
  and screen-reader layouts (`#373`).
- **`TeamExecutionDialog` selection clamping (`@m31a/cli`):** Clamped
  `selectedIndex` when `visibleTasks.length` shrinks after collapsing/expanding
  completed tasks (`#364`, `#370`).
- **Test stability (`@m31a/cli`):** Waited for rendered edit state transitions
  in `BaseSettingsDialog` tests.

## [v2.7.0] - 2026-12-26

### Added

- **Configurable AI contribution attribution (`@m31a/core`, `@m31a/cli`,
  `schemas/`):** Added `git.attribution` settings (`enabled`, `name`, `email`)
  with shared normalization, email validation, commit-message formatting, and
  prompt policy rendering while preserving user Git identity, commit
  authorization rules, and shadow Git checkpointing (`#320`, `#322`).
- **Sidebar display toggles (`@m31a/cli`, `schemas/`):** Added
  `ui.sidebar.showProviderBadge`, `ui.sidebar.showApiKeys`, and
  `ui.sidebar.showFooter` toggles (default `true`), updated reset behavior to
  clear display toggles, and aligned the live sidebar preview with the real
  sidebar (`#321`).
- **Dependency transparency & SBOM pipeline (`scripts/`, `Dockerfile`, CI &
  release workflows):** Emitted esbuild metafiles for CLI, Ink worker, DevTools
  client, and `chrome-devtools-mcp`; added automated dependency inventory,
  CycloneDX 1.6 SBOM, and `THIRD_PARTY_NOTICES.md` generation with vendored
  Apache-2.0 CycloneDX 1.6 schemas for offline AJV validation; added SBOM and
  npm tarball verifiers; and updated the Docker builder to copy schemas and
  generate transparency artifacts.

### Changed

- **Structured task execution lifecycle (`@m31a/core`, `@m31a/cli`):** Added
  `TaskExecutionController`, semantic watchdog (`SEMANTIC_STALL` telemetry),
  authoritative user request extraction with unforgeable `WeakMap` part
  provenance, bounded `codebase_investigator` turns/time/report schema,
  capability-aware tool/shell/verification policy (`taskShellPolicy`), task
  write-scope authorization, and `task_execution_state` preservation across
  history truncation and compression (`#318`).
- **Brand logo lockup (`assets/`, `docs/public/img/`, `@m31a/devtools`):**
  Updated logo artwork to the full `M+31+A` lockup in the M31A brand gradient
  (`viewBox="-10 121 470 294"`, diagonal axis `(30,161)->(421,375)`), switched
  to direct `userSpaceOnUse` presentation attributes, fattened the `M` ribbon
  stroke below 32 px for `favicon.svg` and `M31aLogo`, and updated
  `social-card.svg` and `assets/M31A_brand.md`.
- **Bundle, startup, core, tool, and UI performance:** Minified the bundle,
  lazy-loaded TypeScript and OpenTelemetry, skipped non-TTY relaunch, fixed
  tree-sitter WASM leaks and skipped unnecessary hook/policy work, eliminated
  O(n^2) history sync / SHA-256 loop hashing / SSE slicing, batched glob
  realpaths and cached grep checks, optimized `edit`/`ls`/MCP/LSP/caches, and
  optimized markdown, highlighting, memoization, and streaming throttle.
- **Dependencies & runtime documentation:** Updated compatible same-major
  dependencies and security fixes across root, core, docs, and
  `integrations/remote-cloud`. Refreshed Node.js `>=22` requirement, policy, and
  sandbox documentation across `README*.md`, `CONTRIBUTING.md`, `M31A.md`, and
  EN/BN/HI docs, and synced EN/BN/HI docs with task execution, security, and
  SBOM updates.
- **Release CI workflows (`.github/workflows/release.yml`):** Moved
  `darwin-arm64` jobs from `macos-15` to `macos-26` (`#319`) and consolidated
  macOS build and packaging onto one runner (`#323`).

### Fixed

- **Security, reliability, and math audit remediation (`@m31a/core`,
  `@m31a/cli`, `@m31a/devtools`, `sea/`):** Isolated the CodeMode VM realm and
  enabled worker `--permission` sandboxing; enforced CodeMode deadlines across
  async continuations and helpers (`#330`); hardened SSRF checks, policy engine,
  integrity, and sandbox guards; included env in hook trust keys and blocked
  loader overrides; hardened `FileKeychain`, MCP OAuth, and ACP key scoping;
  failed closed on webhook/hub auth and hardened DevTools & SEA launcher; and
  remediated mathematical invariant findings across token estimation,
  truncation/preview budgets, adaptive weights, compression splitting, diff
  hunks, percentiles, impact scores, digest/ID separation, and cron handling
  (`#331`, `#332`).
- **Strict shell parse validation (`@m31a/core`):** Failed closed on shell parse
  failures or incomplete parses, gated PowerShell-to-Bash fallback in strict
  approval paths, and added parser-level completeness validation (`#224`,
  `#310`, `#326`).
- **Windows sandbox helper packaging (`scripts/`, `packages/core`, CI):** Added
  canonical `compile-windows-sandbox.js` compilation, bundled `M31aSandbox.exe`
  and its `.cs` source in `dist`/`bundle` and Windows SEA builds with hash
  verification, and asserted helper presence and launch in Windows CI (`#226`,
  `#329`).
- **Web fetch DNS bounding & rebinding protection (`@m31a/core`, `@m31a/cli`):**
  Added `skipCache` for fresh re-resolution gates, threaded `AbortSignal` into
  `isPrivateIp`, failed closed on unparseable URLs, distinguished summary-budget
  vs. total-budget timeouts, and sanitized warning URLs (`#315`, `#328`).
- **Process exit codes, title, and background log headers (`@m31a/cli`,
  `@m31a/core`):** Restricted CLI `process.exit()` codes to finite integers in
  `1..255` so HTTP statuses stay in JSON `error.code` instead of wrapping modulo
  256 (`#265`, `#334`), set `process.title` to `m31a` on startup (`#327`), and
  stopped labeling truncated 64 KiB background log suffixes or short reads as
  `"Full Log Output"` (`#216`, `#333`).
- **UI, scheduler, and Windows MSI reliability:** Fixed `CommandPaletteDialog`
  one-frame stale query race, let `ASK_USER` external operations reach user
  confirmation in `Scheduler`, isolated `msiexec` stdio and bounded Windows MSI
  test helpers (`#324`), and stabilized flaky CLI/core tests (`#325`).

### Removed

- **`m31a-qa-bot` integration (`integrations/m31a-qa-bot`):** Removed the
  `m31a-qa-bot` webhook service, its ESLint config block, and its CI workflow
  entry (`#335`).

## [v2.6.4] - 2026-12-24

### Added

- **Proactive background compaction (`@m31a/core`):** Integrated
  `ProactiveCompactionLifecycle` and `CompactionPrecomputer` into the primary
  agent and local subagent lifecycle (`#254`, `#171`). Compaction summaries are
  prepared ahead of the synchronous threshold, validated against session, model,
  and source-history fingerprints before reuse, and fall back to synchronous
  compression when stale, cancelled, or invalid.
- **UI visual & SVG snapshot regression coverage (`@m31a/cli`):** Expanded
  snapshot baselines across `App`, dialogs, `Sidebar`, `McpSidebarSection`,
  `SessionBrowser`, `AgentsStatus`, `McpStatus`, `SkillsList`, messages,
  `SkillGroupDisplay`, shared UI components, and layout integration (`#256`).

### Changed

- **Brand logo mark (`assets/`, `docs/public/img/`, `@m31a/devtools`):**
  Replaced the M31A logo artwork with the provided mark in the brand gradient
  palette (dark `#FF6458`→`#ED174C`→`#A20F38`, darker light variant, monochrome
  `currentColor`, white favicon tile), tight-cropped to `viewBox="32 40 82 88"`,
  added a stroke-fattened small-size treatment below 32 px (`favicon.svg` and
  `M31aLogo` auto-switch), updated `social-card.svg` with an icon and wordmark
  lockup, and documented usage rules in `assets/M31A_brand.md` (`#311`).
- **Filesystem backend routing (`@m31a/core`, `@m31a/cli`):** Extended
  `FileSystemService` capabilities with explicit `ENOTSUP` errors and routed
  discovery, search, mutation, and formatting tools (`glob`, `grep`, `ls`,
  `ripGrep`, `apply-patch`, `edit`, `write-file`, `read-many-files`,
  `formatterService`) through configured backend boundaries, with corresponding
  `acpFileSystemService` and `sandboxedFileSystemService` updates and regression
  tests (`#255`, `#202`).
- **Test harnesses, benchmarks, and CI hardening (`@m31a/test-utils`,
  `scripts/`, `.github/workflows/ci.yml`):** Closed remaining false-green paths
  in `test-rig`, memory/perf harnesses, tracker eval, and regression scripts so
  missing telemetry, zero measurements, missing Podman success, content
  mismatches, and empty eval selections fail non-zero (`#253`, `#169`). Updated
  perf scenarios to report child-process telemetry, refreshed CI memory heap
  baselines, gated 9 live-API integration suites behind `hasLiveApiKey`, and
  configured root-integration and macOS smoke CI jobs as informational until
  green. Added unit tests in `scripts/tests/false-green-helpers.test.ts`.

### Fixed

- **Browser MCP server bundling & delegation policy (`@m31a/core`):** Bundled
  `chrome-devtools-mcp/build/src/bin/chrome-devtools-mcp-main.js` instead of the
  library-only `index.js` entrypoint (fixing immediate exit 0 / MCP
  `-32000 Connection closed` on `browser_agent` invocations), evaluated
  `invoke_agent` policy against original `{agent_name, prompt}` parameters in
  `DelegateInvocation.shouldConfirmExecute` before delegating to child
  invocations, and resolved root integration test failures (`#309`).
- **Session restoration failure handling (`@m31a/cli`):** Propagated session
  restoration failures in `useSessionBrowser` and `useSessionResume` with
  expanded unit coverage (`#307`).
- **npm release metadata (`scripts/prepare-npm-release.js`):** Included
  `devDependencies` metadata from the root manifest in generated publish
  manifests (`#308`).
- **Git snapshot restore & concurrent DNS lookups (`@m31a/core`):** Updated
  `GitService.restoreProjectFromSnapshot()` to use `git reset --hard` so
  `git clean -f -d` no longer deletes restored files, and deduplicated
  concurrent in-flight DNS/private-IP lookups per hostname in `WebFetchTool`
  (`#253`).

## [v2.6.3] - 2026-12-22

### Changed

- **Node.js runtime & CI matrix:** Dropped end-of-life Node.js 20 support,
  bumped `engines.node` to `>=22.0.0` / `>=22` and `.nvmrc` to `22`, and
  expanded GitHub Actions CI (`test` and `integrations`) to test Node.js 22.x,
  24.x, and 26.x.
- **NVIDIA NIM default model & catalog (`@m31a/core`):** Switched
  `NVIDIA_NIM_DEFAULT_MODEL` / `DEFAULT_M31A_MODEL` from
  `nvidia/nemotron-3-ultra-550b-a55b` (returning `404 Function not found` on
  NVIDIA NIM) to `qwen/qwen4-35b-a3b` (`1,048,576` context and output limits,
  tool calling, reasoning, and vision). Removed EOL/unavailable entries
  (`nvidia/nemotron-3-ultra-550b-a55b`, `deepseek-ai/deepseek-v4.1-flash`,
  `google/gemma-4-31b-it`, `moonshotai/kimi-k2.6`) from `NIM_MODEL_CATALOG` and
  added live NIM models (`qwen/qwen4-35b-a3b`, `nvidia/nemotron-3.5-bolt-e4b`,
  `moonshotai/kimi-k3.1-pro`) while preserving historical limits in
  `EXTRA_NIM_TOKEN_LIMITS`.

### Fixed

- **NVIDIA NIM `reasoning_budget` parameter rejection (`@m31a/core`):** Scoped
  `isNemotronWithBudget` in `nvidiaNimProtocolHelpers.ts` to
  `nemotron-3-nano-omni` so `nemotron-3-ultra` no longer sends unsupported
  `reasoning_budget` fields
  (`400 Validation: Unsupported parameter(s): reasoning_budget`).
- **Recent-model fallback for non-NIM providers (`@m31a/cli`):** `loadCliConfig`
  now falls back to the most recent matching `providerId` entry in
  `settings.model.recent` when `--provider` targets a provider without a
  built-in default model (such as `tokenrouter`, `openrouter`, or `groq`) and no
  explicit `--model`, env var, or `settings.model.name` is set.

## [v2.6.2] - 2026-12-22

### Changed

- **Dependency reductions (`root`, `@m31a/core`, `@m31a/cli`, `scripts/`):**
  Removed 27 direct dependency declarations, moved mis-owned packages to the
  workspaces that actually use them, and replaced small utilities with Node.js
  standard-library implementations — no feature changes. `uuid` is replaced by
  `crypto.randomUUID()`; `command-exists` by a core
  `isBinaryAvailable`/`isBinaryAvailableAsync` PATH probe (executable access,
  win32 `PATHEXT`) now shared by sandbox and remote-command detection and the
  whisper provider; `latest-version` by a direct npm-registry fetch with a
  timeout in the update checker; `dotenv` by a local `.env` parser in CLI
  settings loading; and `dotenv-expand` by a local POSIX/Windows variable
  expander in core environment expansion. `http-proxy-agent` and
  `https-proxy-agent` moved from `@m31a/core` to `@m31a/cli` (whose esbuild
  patches import them), and `memfs`, `msw`, and `@vitest/coverage-v8` are now
  declared by the `@m31a/cli`/`@m31a/core` packages whose tests and vitest
  configs use them instead of relying on root hoisting. The installed tree
  shrank from 893 to 812 unique packages (509 MB to 447 MB), and the full
  workspace test suites pass unchanged (cli 7,427 tests, core 9,053 tests).

### Removed

- **Unused direct dependencies (`root`, `@m31a/core`, `@m31a/cli`):** Removed
  declarations with no remaining imports, verified per package: root
  `node-fetch-native`, `punycode`, `latest-version`, `simple-git`,
  `proper-lockfile`, `asciichart`, `domexception`, `json`, `mock-fs`,
  `mnemonist`, and `ts-prune`; `@m31a/cli` `color-convert` and `highlight.js`;
  `@m31a/core` `dotenv`, `json-stable-stringify`, `open`, `puppeteer-core`,
  `systeminformation`, and `vscode-jsonrpc`; plus `@types/command-exists` (cli)
  and `@types/json-stable-stringify` (core). Documented false positives are
  retained: `chrome-devtools-mcp` (build-time browser bundle),
  `@vitest/coverage-v8` (vitest `v8` coverage provider), and the cli proxy
  agents (esbuild patch imports).

### Fixed

- **Hoisting-dependent leftover imports (`tests/`, `scripts/`):** The
  integration voice-mode test and `scripts/sandbox_command.js` imported
  `command-exists` and `dotenv` that were previously satisfied only by workspace
  hoisting from the removed declarations; they now use the core binary probe and
  a local `.env` file loader. Found by full-workspace typecheck after the
  dependency removal.

## [v2.6.1] - 2026-12-21

### Added

- **Branch cleanup script (`scripts/`, `package.json`):** Added
  `npm run branches:purge` (`scripts/purge-branches.ts`), which deletes local
  and remote branches in batches of 50 while protecting `master`, `main`,
  `HEAD`, and the checked-out branch. It supports `--dry-run`, `-y`/`--yes`,
  `--local-only`, `--remote-only`, and `--remote <name>` (default `origin`), and
  retries a failed remote batch branch by branch.

### Changed

- **New M31A brand artwork (`@m31a/cli`, `@m31a/devtools`, `docs/`, `scripts/`,
  `#233`):** Replaced the old `M31A.svg` artwork with the new logo and icon set
  (`M31A_logo.svg`, `M31A_logo_light.svg`, `M31A_logo_mono.svg`,
  `M31A_icon.svg`). README headers use the light/dark logo pair, the docs site
  logo, light variant, favicon, and social card use the new artwork and brand
  gradient, the TUI ASCII logo is re-rasterized from it, and the devtools logo
  is redrawn with a theme-aware variant.
- **AppHeader redesign (`@m31a/cli`, `#243`):** The header divider now leads
  with a short brand-gradient accent, the brand/version hierarchy and provider
  status styling are refined, and the update spinner accent and narrow-width
  spacing are polished.
- **Remaining per-turn latency work (`@m31a/core`, `tests/`, `#167`, `#244`):**
  Classifier-flash turns use a task-sensitive thinking budget through new
  per-call thinking/output-token overrides on `ModelConfigKey`, compression
  verification output is capped per call, provider `countTokens` no longer
  serializes media payloads, generation spans add a tool-gap measurement,
  routing decisions expose the classifier `model_choice`, and an opt-in
  live-provider perf scenario covers the remaining latency path.

### Removed

- **Engineering Workspace (`@m31a/core`, `@m31a/cli`, `docs/`, `#232`):**
  **Breaking:** Removed the complete Engineering Workspace feature — the
  `.m31a/.space/` runtime, the `space_query`/`space_manage`/`space_validate`
  tools, its prompts and specialist agents (`engineering_researcher`,
  `plan_reviewer`, `verifier`), the `m31a space` CLI subcommand, the `/space`
  TUI dialog, and ACP `/space` handling, along with its guide, tutorial, and
  concept pages in all locales. `writeFileAtomic` moved to
  `packages/core/src/utils/atomicFileUtils.ts` so the task tracker no longer
  depends on the removed feature.
- **Welcome and loading tips (`@m31a/cli`, `#243`):** Removed the welcome-screen
  and loading tips (`Tips`/`useTips` and the `tipsShown` counter). The
  `ui.hideTips` setting is dropped, and `ui.loadingPhrases` is narrowed to
  `witty`/`off` (legacy `tips` values migrate to `off` and `all` migrates to
  `witty`); loading phrases now cycle only the witty set.

## [v2.6.0] - 2026-12-19

### Added

- **RapidRouter built-in provider (`@m31a/core`, `@m31a/cli`, `docs/`,
  `#194`):** Added first-class `rapidrouter` provider (`rapidrouter/auto`
  default model, `https://rapidrouter.ai/api/v1` base URL) configured via
  `RAPIDROUTER_API_KEY` with optional `RAPIDROUTER_BASE_URL` and
  `RAPIDROUTER_MODEL` overrides. It reuses the existing OpenAI Chat Completions
  generator and live discovery pipeline — no parallel transport — parsing
  per-million-token pricing (`input_per_m`/`output_per_m`), model availability,
  context/output limits, and nested tool/JSON/reasoning/vision/audio
  capabilities, keeping unavailable catalogue entries marked unavailable in the
  model browser. Reported request cost and the upstream provider are preserved
  in usage/error metadata, HTTP 402 responses map to a clearer
  insufficient-credits error, and sandboxes forward only the active provider's
  credentials (including RapidRouter's). Documented in the README and the
  authentication, model-resolution, ACP, custom-provider, and
  environment-variable pages.
- **First-party project-aware skill catalogue (`@m31a/core`, `@m31a/cli`,
  `scripts/`, `#192`):** Every installation now ships a curated catalogue of 20
  built-in skills — `skill-creator`, a 12-skill web pack (`frontend-design`,
  `frontend-foundations`, `react-patterns`, `nextjs`, `vue-nuxt`,
  `svelte-sveltekit`, `angular`, `astro-vite`, `styling-systems`,
  `web-accessibility`, `web-performance`, `browser-testing`), and broader packs
  (`backend-api`, `python-development`, `database-design`, `devops-delivery`,
  `mobile-development`, `documentation-writing`, `testing-quality`). Skills are
  copied into npm and native bundles through the existing bundle step, which now
  fails closed if the built-in source is missing instead of silently shipping an
  empty catalogue.
- **Lightweight automatic project profile (`@m31a/core`, `#192`):** Added
  `ProjectProfileService`, a read-only, deterministic, cached detector that
  builds an evidence-based profile per package (languages, frameworks and
  versions, package managers from lockfiles, styling/UI systems, build and test
  tooling, databases, devops signals, and `monorepo` / `mobile-application` /
  `web-application` / `library` project types) without executing project code,
  installing anything, or touching the network. Detection covers Next.js (App vs
  Pages Router), React, Vue/Nuxt, Svelte/SvelteKit, Angular, Astro, Vite, React
  Native/Expo/Flutter/Capacitor, Electron/Tauri, Turborepo/Nx, and the
  Python/Rust/Go/Java ecosystems, associates technologies with the correct
  monorepo package, reports ambiguous signals honestly, and is bounded (manifest
  size, package count, sampling depth/count, symlink and `.env` exclusion) with
  stat-signature cache invalidation. A concise, sanitized summary is exposed to
  the primary agent and subagents as project-trust prompt context.
- **Task-aware skill matching (`@m31a/core`, `#192`):** Skill advertisement now
  combines project relevance with current-task relevance through a deterministic
  matcher: framework-specific skills are withheld from projects detected on
  another stack unless explicitly mentioned, documentation-only tasks no longer
  drag in the web pack, and untagged legacy skills are always advertised.
  Matching applies to the primary agent (per-request task text) and to subagents
  (templated agent query); full skill bodies still load only on demand via
  `activate_skill`, and built-in/user/workspace precedence, disabled/admin
  restrictions, folder trust, and approval/policy enforcement are unchanged.
- **Skill `applicability` frontmatter (`@m31a/core`, `#192`):** Skills may
  declare optional lowercase applicability tags (stacks and intents) in
  `SKILL.md` frontmatter. The loader normalizes and validates them in both the
  YAML and fallback parsers; skills without the field behave exactly as before.
- **Context archival before compaction (`@m31a/core`, `#163`):** Canonical
  messages — including binary content, preserved as masked evidence with an
  omitted-binary placeholder — are archived before compaction mutates the active
  history, and archive failure leaves the active history intact. Graph snapshots
  now fail closed, legacy compression snapshots are validated, full async
  snapshot draft ancestry is retained across session forks and same-id history
  rewrites, async deltas summarize only uncovered graph nodes, and metadata-only
  loads omit archive bodies instead of hydrating them.
- **Streaming file-system reads (`@m31a/core`, `@m31a/cli`, `#201`):** Extended
  `FileSystemService` with streaming, BOM-aware text range reads. The standard,
  sandboxed, and ACP backends implement range and binary capability reads, and
  `read_file`, the multi-file reader, and ACP session direct reads now honor the
  configured backend instead of bypassing it. Large files stream in bounded
  ranges with truncation metadata (including when the total line count is
  unknown) and `start_line`/`end_line` guidance instead of being loaded whole.
- **Skill Activity in the sidebar (`@m31a/core`, `@m31a/cli`, `#199`, `#203`):**
  Session-level skill activity is persisted and correlated across turns and
  subagents, exposed per turn, and shown in a configurable sidebar section so
  advertised and activated skills are visible at a glance.
- **Live MCP status in the sidebar (`@m31a/core`, `@m31a/cli`, `#154`):** The
  sidebar gained a live MCP status section reporting server readiness and
  invocation activity, honoring the consolidated administrator/user/workspace
  scope policies and recording administrator server provenance.
- **Absolute context usage in the sidebar (`@m31a/cli`, `#155`):** The sidebar
  context usage shows absolute used, total, and remaining token figures derived
  from the resolved model token limit, degrading to percentage-only at narrow
  widths and when the limit is unknown; the minimal footer keeps its legacy
  percentage-only rendering.
- **Standardized Nerd Font terminal icons (`@m31a/cli`, `docs/`, `#206`):**
  Terminal icons across the CLI, MCP, and remote surfaces are standardized on
  Nerd Font glyphs complementing the bundled Cascadia Mono NF font. The new
  `ui.iconMode` setting (`nerd-font` by default, or `ascii` via
  `M31A_ICON_MODE`) switches every icon to plain ASCII equivalents on terminals
  without Nerd Font support.

### Changed

- **Policy tier bands (`@m31a/core`, `@m31a/cli`):** Policy priority tiers are
  renumbered now that the extension tier is gone: `1.x` built-in defaults, `2.x`
  workspace, `3.x` user, `4.x` system/admin (settings-generated rules shifted
  from the `4.x` band to `3.x`). Custom policies should be re-based onto the new
  bands.
- **Settings schema (`@m31a/cli`):** Removed `extensions.*`,
  `security.blockGitExtensions`, `security.allowedExtensions`,
  `experimental.extension*`, and `admin.extensions` settings. Existing settings
  files containing those keys continue to load; the keys are ignored.
- **Skills listings show built-in skills by default (`@m31a/cli`, `#192`):**
  `m31a skills list` and `/skills list` now include built-in skills without
  needing `--all` (the flag is retained for compatibility), grouped separately
  as User / Workspace vs Built-in. Tagged skills that match the detected project
  profile are annotated `[Matches project]` in both the CLI and TUI, and the
  start-screen/status skill counts include enabled built-ins. Built-in skills
  are still not exposed as slash commands, so the command palette is unchanged.
- **Consolidated system prompt policies (`@m31a/core`, `docs/`, `#204`):**
  Primary memory is rendered once through the typed `runtime_context` envelope
  (with envelope escaping covered by regression tests), and the delegation,
  post-edit, topic, and verification policies are consolidated so assembled
  prompts no longer inject duplicate context. A post-edit response behavior eval
  was added, and `M31A_SYSTEM_MD` is now documented in English, Hindi, and
  Bangla as an operator extension.
- **Complete generated settings and shortcut references (`docs/`, `scripts/`,
  `#190`):** The generated settings index and keybindings/shortcuts reference
  are now published completely for English, Hindi, and Bangla, localized
  shortcuts are aligned with the current command registry, and documentation
  coverage and localization gaps (including the localized OpenRouter quota
  guide) are closed. Docs validation builds `@m31a/core` first and captures the
  generated references during the check.
- **Per-turn latency reduced (`@m31a/core`, `#167`):** The history masking hot
  path caches already-masked probes per part (validated by response-object
  identity) so unchanged histories are not re-serialized and re-scanned every
  turn. Compression timing is split out of context preparation, generation spans
  report time-to-first-token, total generation time, and retry count, and the
  compression verifier emits a no-changes sentinel instead of regenerating the
  full snapshot when nothing is missing.
- **Dependency refresh (`root`, `@m31a/core`, `@m31a/cli`, `@m31a/devtools`,
  `@m31a/test-utils`):** Upgraded npm dependencies to the latest compatible
  releases within their existing major lines, including TypeScript 5.9.3, ESLint
  9.39.5, `typescript-eslint` 8.76.0, Vitest 3.2.7, Prettier 3.10.3, React
  19.3.1, esbuild 0.28.2, OpenTelemetry 2.12.2/0.223.3, Express 5.3.0, and
  `simple-git` 4.3.0. Refreshed security overrides (including `brace-expansion`,
  `cross-spawn`, `ws`, `undici`, `hono`, `tar`, and the OpenTelemetry pins),
  added the new install-script allowlist entries, and adapted to
  `web-tree-sitter` 0.27's wasm path, stricter lint rules, and Prettier 3.10
  formatting. `npm audit` findings dropped from 49 (13 critical) to 13 (2
  critical, 5 high, 6 moderate); the remaining advisories require major upgrades
  (Vitest 5, Zod 4, `puppeteer-core` 26, `chrome-devtools-mcp` 1). `@types/node`
  is held on the Node 20 line (20.19.43), `@agentclientprotocol/sdk` stays on
  0.16.1, and `memfs` stays on 4.42.0 pending compatibility work. Five new
  `@vitest/eslint-plugin` recommended rules and the receiver-aware
  `no-unnecessary-type-assertion` check are disabled to preserve the existing
  lint baseline.

### Removed

- **Complete extension system (`@m31a/core`, `@m31a/cli`, `#189`):** Removed
  `ExtensionManager`/`ExtensionLoader` and the `M31AExtension` model, the
  `m31a extensions` CLI command (including
  `install`/`link`/`update`/`enable`/`disable`/`uninstall`/`validate`/`new`/`config`),
  the `/extensions` TUI and ACP commands, the extension registry and explore UI,
  extension themes/policies/agents/skills/hooks/MCP/command contributions and
  per-extension settings, extension telemetry events, the `-e`/`--extensions`
  and `-l`/`--list-extensions` flags, and bundled extension examples (including
  the CLI-only `tar` and `proper-lockfile` dependencies). MCP servers, skills,
  hooks, agents, policies, themes, and custom commands remain available through
  user/workspace configuration (`~/.m31a/` and `.m31a/`). The extension memory
  tier was also removed from hierarchical memory; `<extension_context>` is no
  longer emitted. Extension documentation pages were removed from all locales
  (en/bn/hi).

### Fixed

- **Project detection containment, cache freshness, and bounded scans
  (`@m31a/core`, `#192`):** Workspace-pattern expansion now canonicalizes the
  workspace root and rejects traversal, absolute/drive-qualified, and symlinked
  paths with proper relative-path containment checks, so a malicious workspace
  declaration can never steer detection outside the opened project. Directory
  enumeration is incremental and bounded (entries per directory, directories per
  package, glob expansion, cache size) with truncation reported on the profile,
  and sampled source directories are tracked so additions/removals/renames
  invalidate cached profiles instead of serving stale detections.
- **Package-aware skill matching (`@m31a/core`, `#192`):** Monorepo matching now
  resolves the targeted package from explicit paths, task path/name mentions,
  and framework mentions, and scopes framework-specific skills to that package —
  a Next.js task in `apps/frontend` no longer receives Vue or Express guidance
  from sibling packages, and genuinely ambiguous tasks stay framework-neutral
  instead of silently picking a package. Bare words like "next" or "nest" no
  longer count as framework mentions, and the profile-only advertisement
  fallback no longer surfaces unrelated domains (database, mobile, DevOps,
  documentation, testing) from project evidence alone.
- **Shell cancellation races and team lifecycle invariants (`@m31a/core`,
  `#158`, `#197`):** Login-shell probe cancellation races (including
  already-aborted resolver entry paths) are eliminated with hoisted probe
  handlers, cancellation propagates through shell preparation to PTY-backed
  execution, and PTY abort cleanup runs exactly once. Agent-team service and
  store lifecycle invariants are hardened to match.
- **Skill activation hardening (`@m31a/core`, `@m31a/cli`):** Skill preparation
  and activation now enforce workspace trust, apply activation transactionally
  under budgets, and escape XML boundaries in prepared skill content.
- **Remote-agent isolation and workspace integrity (`@m31a/core`, `#159`):**
  Remote (A2A) conversation state is scoped by parent M31A session and
  serialized per scoped key. Engineering task verification now uses task-scoped
  evidence only, recomputes Work Package verification from all tasks, and
  rejects executor-produced evidence; direct verified transitions enforce the
  same freshness/independence gate, human-acceptance policy cannot be relaxed by
  callers, and verifier identity derives from trusted session context instead of
  tool parameters. Dependency readiness is reconciled both ways, milestone
  cycles are detected, validation processes honor abort signals with bounded
  SIGTERM-to-SIGKILL tree termination and a distinct cancelled outcome,
  fingerprints are never truncated (legacy incomplete records are stale), and
  `complete_task` is enforced as exclusive in the local executor.
- **Deterministic SVG snapshot colors in CI (`@m31a/cli`):** The CLI test
  environment setup now forces chalk's color level to truecolor (3), so
  `supports-color@7.2`'s GitHub Actions detection (`GITHUB_ACTIONS` returns
  level 1 before honoring `FORCE_COLOR`) can no longer downgrade SVG snapshot
  colors in CI.

## [v2.5.1] - 2026-12-14

### Added

- **Explicit clarification-blocked subagent state (`@m31a/core`, `@m31a/cli`):**
  Added `NEEDS_CLARIFICATION` termination and `needs_clarification` subagent
  states. A delegated agent that stops on a material user decision now
  terminates as blocked — never as `GOAL`/completed — with the structured
  request attached through the executor, local/remote protocols, invocations,
  `SubagentProgress`, and the CLI group/progress displays. Browser-agent and
  agent-team executor paths surface the same blocked semantics.
- **Runtime clarification handoff registry (`@m31a/core`):** Added
  `ClarificationHandoffRegistry`, which associates each pending request with a
  stable `delegationId` + `requestId` pair. `invoke_agent` now accepts
  continuation parameters (`delegation_id`, `clarification_request_id`,
  `clarification_answer`); answers are validated at execution time (wrong
  delegation/request, empty answers, and re-answering settled requests are
  rejected), and continuation prompts are rebuilt from the stored original
  delegation plus the verbatim question and answer. Delegation identity is
  runtime-authoritative, including for untrusted remote agents.
- **Per-model tool-calling capability resolution (`@m31a/core`):** Added
  tri-state (`supported`/`unsupported`/`unknown`) capability resolution for the
  exact model receiving tool declarations: fallback targets are followed, the
  active generator's capability record counts only for the model it was recorded
  for, otherwise discovered-catalogue metadata for that model is used, otherwise
  the capability is explicitly `unknown`. `ask_user` is withheld only for
  explicitly `unsupported` models; tool-set caching is now keyed on model +
  capability so switches and fallbacks cannot leave stale declarations.
- **Clarification preservation across compression (`@m31a/core`):** `ask_user`
  answers are exempt from older-turn collapsing and compression-budget
  truncation, and both history summarizers now append a deterministic
  `<clarification_state>` block carrying every answered question with its
  verbatim answer and every still-pending request with its request/delegation
  IDs, independent of summarizer fidelity.
- **Remote clarification interoperability contract (`@m31a/core`, `docs/`):**
  Remote (A2A) clarification payloads are strictly validated (protocol version,
  well-formed questions, 2–4 distinct options with non-empty trade-off
  descriptions) before any state is created. Valid requests surface as blocked
  with typed `data.clarificationRequest`; malformed or unsupported payloads are
  treated as ordinary untrusted text with an explicit local warning and create
  no state, permission, or verification.
- **Provider-aware model resolution (`@m31a/core`):** Added
  `providers/modelResolution.ts` (`resolveModelForProvider`,
  `tryResolveModelForProvider`, `ModelResolutionError`) as the single shared
  resolver preserving provider-qualified `{ providerId, modelId }` identity.
  Precedence is explicit model → provider-qualified saved selection →
  registry-resolved provider model (provider env/documented defaults) →
  configured active model → documented provider default. NVIDIA NIM keeps its
  legacy alias/default behaviour; other providers without a configured or
  documented default now fail with a clear "select a model for this provider"
  error instead of silently resolving to the NIM model.
- **Independent embedding configuration (`@m31a/core`, `@m31a/cli`):** Added
  `model.embeddingProvider`, `model.embeddingModel`, and
  `model.embeddingBaseUrl` settings (plus `M31A_EMBEDDING_PROVIDER`,
  `M31A_EMBEDDING_MODEL`, and `M31A_EMBEDDING_BASE_URL`) with a dedicated
  embedding content generator using the embedding provider's own credentials and
  endpoint. The legacy `nvidia/nv-embed-v1` default now applies only when the
  embedding provider is `nvidia-nim`; unconfigured embedding requests on
  chat-only providers fail with an actionable configuration error instead of
  sending a NIM model to an unrelated endpoint.
- **Multi-provider ACP authentication (`@m31a/cli`):** ACP `initialize` now
  advertises authentication methods for every built-in provider plus configured
  custom providers (legacy `nvidia-nim` method retained first for client
  compatibility), and `authenticate` accepts those provider ids, passes the
  selected provider through `refreshAuth`, and persists `model.provider`.
  Session credential validation is generic over the active provider's metadata
  instead of checking only for an NVIDIA NIM key.
- **Request-level provider-neutrality tests (`@m31a/core`):** Added tests that
  exercise the real generator path against a local HTTP server, asserting
  request destinations, model ids, authorization headers, and payloads for Groq,
  custom, and NIM providers — including absence of NIM-only parameters
  (`chat_template_kwargs`, `reasoning_budget`, `top_k`) off-NIM and their
  preservation on NIM.
- **AI-assisted impact analysis (`@m31a/cli`):** `/impact` now accepts
  natural-language requests alongside deterministic reports, with improved
  `--compact`/`--json`/`--max-results` argument parsing, a dedicated impact
  analyst prompt (evidence rules, investigation areas, report structure), and
  client-initiated impact tool calls recorded in chat history for follow-up
  context.
- **OpenRouter free-model quota in the sidebar (`@m31a/cli`, `#164`, `#176`):**
  The sidebar shows OpenRouter daily quota and observed RPM, handles platform
  rate-limit responses, and parses key-level usage and budget fields (including
  null values and monetary formatting) with regression coverage.
- **Chocolatey package publishing (`packaging/`, `scripts/packaging/`,
  `.github/workflows/release.yml`):** Windows users can install M31A with
  `choco install m31a`. The package downloads the published win32 ZIP with
  SHA-256 verification against the release checksum, extracts it so Chocolatey
  shims `m31a.exe` onto PATH, and removes the payload on uninstall. The release
  workflow stamps and packs the `.nupkg` (stable versions only) and pushes to
  chocolatey.org when `CHOCOLATEY_API_KEY` is configured; a missing or invalid
  key never blocks a GitHub release.
- **Windows MSI installer (`packaging/windows/`, `scripts/packaging/`,
  `.github/workflows/release.yml`, `#184`):** Restored the per-machine MSI
  installer with PATH and ARP registration: the install folder is added to the
  system `PATH`, upgrades use WiX `MajorUpgrade`, and the release workflow
  builds it with pinned WiX Toolset 6.0.2 (stable tags only) and
  integration-tests install, upgrade from the previous release, and uninstall.
- **Bundled Cascadia Mono NF terminal font (`assets/fonts/cascadia-mono-nf/`,
  `@m31a/cli`, `scripts/`, `packaging/`):** Every artifact bundles the Cascadia
  Mono NF font (npm `bundle/fonts/`, embedded in SEA binaries, installed by
  Linux packages) so Unicode symbols and Nerd Font icons render instead of tofu
  boxes. On Windows the first interactive run installs it per-user (no
  administrator rights) with a one-time hint and never edits Windows Terminal
  settings; `M31A_NO_FONT_INSTALL=1` opts out, and
  `install-fonts.ps1`/`install-fonts.sh` install it manually on Windows, Linux,
  and macOS.

### Changed

- **Delegated prompt roles enforced by execution context (`@m31a/core`):** The
  local executor now strips any primary-form clarification protocol from
  delegated prompts — including the Generalist agent's full-primary prompt — and
  renders exactly one specialist escalation protocol, so delegated Generalists
  escalate structured requests to the primary agent instead of asking the user
  directly or reporting a non-interactive blocker.
- **Conflicting clarification prompt fragments removed (`@m31a/core`):** Older
  mandates ("only clarify if critically underspecified", "only seek intervention
  after exhausting all possible routes", non-interactive "work autonomously"
  overrides) now defer to the single Universal Clarification Protocol instead of
  restating weaker inconsistent rules.
- **`ask_user` empty submissions stay unresolved (`@m31a/core`):** Submitting
  the dialog without answers now reports `unresolved: true` /
  `empty_submission: true` and does not count as an answer; whitespace-only
  headers and invalid question types are rejected at build time.
- **Clarification documentation (`docs/`):** Rewrote the agent-loop Universal
  Clarification Protocol section to describe the blocked state, runtime handoff,
  capability resolution, compression preservation, and the remote trust boundary
  as implemented.
- **Generic model resolution is provider-aware (`@m31a/core`):**
  `resolveModel()` now resolves aliases and empty values within the active
  provider when provider context is available,
  `ModelConfigService.getResolvedConfig()` remaps virtual-alias and static
  NIM-default alias-chain resolutions (classifier, summarizer, compression, loop
  detection, and other internal roles) onto the active provider without
  rewriting explicit concrete models, and `createContentGenerator()` uses the
  shared resolver for every provider so the previous provider's model cannot
  leak across a switch. Availability and fallback chains are built from the
  provider-resolved model, with no implicit cross-provider substitution.
- **Internal agents inherit the active provider model (`@m31a/core`):**
  Engineering researcher/plan-reviewer/verifier, codebase investigator, browser
  agent, and skill-extraction agents (plus local-executor model fallbacks and
  the registry `inherit` mapping) now resolve through
  `resolveInheritedAgentModel()` instead of hardcoding the NIM default model;
  explicit per-agent overrides still win. The browser visual model prefers an
  explicit `visualModel`, then a vision-capable catalogue model on the active
  provider, then the inherited model, and fails clearly when the provider has no
  vision-capable model instead of routing to another provider.
- **Custom providers use the generic OpenAI-compatible generator
  (`@m31a/core`):** Custom `openai-chat` providers no longer instantiate
  `NvidiaNimContentGenerator` with extensions disabled (which also inherited NIM
  model/embedding defaults); they use `OpenAICompatibleChatGenerator` with
  neutral behaviour selection. The NIM generator remains in use only for the
  `nvidia-nim` provider with its protocol extensions intact.
- **Provider-aware sandbox environment propagation (`@m31a/cli`):** Docker and
  LXC sandboxes now share `getSandboxProviderEnvVars()`, forwarding only the
  active provider's own credential/configuration variables resolved from
  provider metadata (generic `M31A_PROVIDER_*` vars for custom providers, plus
  separately configured embedding-provider credentials). Unrelated providers'
  secrets are never forwarded; the default `nvidia-nim` provider keeps its
  legacy `NVIDIA_API_KEY` / `NVIDIA_NIM_*` forwarding.
- **Provider-accurate diagnostics, telemetry, and setup surfaces (`@m31a/core`,
  `@m31a/cli`):** Privacy notice, About (TUI and ACP), quota/fallback messages,
  and rate-limit error text now name the resolved provider and endpoint; logging
  endpoint attribution uses the resolved provider configuration (unknown
  endpoints are recorded as unknown instead of NVIDIA); telemetry
  `gen_ai.provider.name` maps per provider id; and `/setup-github` workflow
  templates are parameterized by the active provider's credential env var
  instead of always emitting NIM secrets.
- **Configured-provider model listing (`@m31a/cli`, `#174`):** `models` listing
  now lists models across configured providers by default instead of a
  single-provider view.
- **ACP available-models NIM fallback (`@m31a/cli`):** `buildAvailableModels()`
  advertises the documented NVIDIA NIM default model when NVIDIA NIM is the
  active provider and no catalogue or dynamic models are available, while
  non-NIM providers keep resolving within their own provider instead of listing
  the NIM model.
- **Compression and function-response duration tracking (`@m31a/core`):**
  Telemetry now records durations for chat compression and function-response
  measurements.

### Removed

- **Dead `TaskProfile` prompt wiring (`@m31a/core`):** Removed the `TaskProfile`
  type, its clarification fields, and the composer parameter. No runtime
  producer ever supplied a profile to the primary-agent prompt path;
  clarification state now lives in structured agent results, the handoff
  registry, and preserved history. The deterministic `requiresClarification`
  policy predicate remains in `clarification.ts`.
- **Implicit NVIDIA defaults in generic infrastructure (`@m31a/core`,
  `@m31a/cli`):** Removed the global alias→Nemotron mapping from generic model
  resolution, NIM-class generator construction (and its model/embedding
  defaults) for custom providers, hardcoded `NVIDIA_API_KEY`/`NVIDIA_NIM_*`
  sandbox forwarding, and hardcoded NVIDIA endpoint fallbacks in logging and
  About surfaces. NVIDIA NIM remains the default provider and its
  provider-specific protocol support, aliases, thinking controls, legacy
  `security.auth` values, and legacy `default-api-key` credential entry are
  unchanged.

### Fixed

- **Clarification-blocked children reported as completed (`@m31a/core`,
  `@m31a/cli`):** Fixed the executor returning `GOAL` alongside a pending
  clarification request. Pending clarifications now terminate as
  `NEEDS_CLARIFICATION` at every exit (normal, recovery, timeout recovery, and
  non-GOAL final-text escalations), and invocation layers defensively downgrade
  any `GOAL` + pending-clarification result to blocked.
- **Model-switch capability assumption (`@m31a/core`):** Fixed tool declarations
  assuming tool-calling support whenever the requested model differed from the
  active model, and stale `ask_user` declarations surviving model/capability
  changes in cached tool sets.
- **Clarification answers lost to compression (`@m31a/core`):** Fixed answered
  clarifications being collapsible/truncatable and dependent on summarizer
  fidelity; answers (and pending requests) now survive history collapsing,
  budget truncation, and summarization with identity intact.
- **Cross-provider model leakage (`@m31a/core`, `@m31a/cli`):** Fixed generic
  alias/empty-model resolution, internal-agent defaults, availability backup
  selection, and rate-limit messaging resolving to the NIM model for unrelated
  providers, custom providers inheriting NIM model/embedding defaults through
  the NIM generator class, embeddings sending `nvidia/nv-embed-v1` to chat-only
  providers, interactive startup validating `NVIDIA_API_KEY` for users
  configured with another provider, and logging attributing indeterminate
  endpoints to `integrate.api.nvidia.com`.
- **OpenCode discovery and import hardening (`@m31a/core`, `#152`):** Hardened
  OpenCode process handling, pagination, and the session import registry against
  concurrency races (corrupted registries fail safely and importer errors are
  preserved), validated Impact nodes, and preserved branched import state.
- **Sandbox runtime persistence (`@m31a/core`, `@m31a/cli`, `#180`):** A stable
  host runtime directory is mounted at `/home/node/.m31a-runtime` via
  `M31A_RUNTIME_DIR` in Docker/Podman/runsc containers, separate from the
  ephemeral sanitized-settings mount deleted on exit, so runtime state (session
  search index, persistent UI state, prompt stash) survives container
  recreations.
- **Windows sandbox AppContainer isolation (`@m31a/core`, `#151`):**
  `networkAccess: false` now launches external commands in a capability-less
  AppContainer with firewall denial of inbound and outbound traffic (including
  loopback) for the whole process tree, failing closed when the AppContainer
  cannot be established. Forbidden roots sever DACL inheritance so inheritable
  Allow ACEs no longer leak into denied subtrees, AppContainer launches pass an
  explicit sorted Unicode environment block, and the credential deny-list covers
  additional git/npm/Azure/gh/gcloud credential files.
- **Windows release signing (`scripts/`, `packaging/`, `#182`):** The Windows
  ZIP payload is signed and repacked into the published ZIP, signatures are
  verified with `signtool verify /pa` immediately after signing (fail closed),
  and CI's `-ExpectSigned` gate requires Valid Authenticode signatures on the
  standalone exe and the ZIP exe whenever `WINDOWS_PFX_BASE64` is configured.
  The arbitrary `signtool /a` machine-store fallback and soft-fail signing path
  are removed.
- **Eval and perf false-green fixes (`tests/`, `#170`):** Provider outages in
  evals are reported as skipped instead of passes, eval helper tests run in CI,
  and perf tests fail on missing CLI telemetry while measuring child CPU.

## [v0.2.5] - 2026-12-11

### Added

- **Cloudflare Workers AI built-in provider (`@m31a/core`, `@m31a/cli`,
  `docs/`):** Added `cloudflare-workers-ai` with `CLOUDFLARE_API_TOKEN`,
  `CLOUDFLARE_ACCOUNT_ID`, and optional `CLOUDFLARE_MODEL`, account-scoped
  OpenAI-compatible Chat Completions transport, live model-search discovery with
  V4 result parsing, pagination, ETag and error handling, explicit tool-calling
  capability gating, CLI authentication/readiness feedback for the separate
  Account ID, and provider documentation (`#157`).
- **OrcaRouter built-in provider (`@m31a/core`, `@m31a/cli`):** Added
  first-class `orcarouter` provider with isolated `ORCAROUTER_API_KEY`,
  `ORCAROUTER_BASE_URL`, and `ORCAROUTER_MODEL` configuration (default model
  `orcarouter/auto`), live `/v1/models` discovery with chat-compatibility
  filtering, OpenAI Chat Completions transport (streaming, tool calling, usage
  metadata), credential storage via `/auth` and `/model`, and model browser,
  CLI, and documentation coverage. M31A's NIM `auto` alias and thinking
  extensions are never sent to OrcaRouter.
- **OpenCode External Session Continuation (`@m31a/core`, `@m31a/cli`,
  `docs/`):** Added automatic non-blocking OpenCode discovery
  (`OpenCodeDiscoveryService` via local OpenCode HTTP API and executable/CLI
  fallback), secret-redacting transcript retrieval and incomplete-turn
  preservation (`normalizeOpenCodeTranscript`), read-only repository/Git
  continuation assessment (`buildContinuationAssessment`), idempotent native
  JSONL session import with read-only external tool activity preservation
  (`importOpenCodeSession`, `ExternalImportRegistry`),
  `general.externalSessions.opencode` settings, and an interactive **Continue in
  M31A** Session Browser workflow (`ExternalSessionsPanel`, `useSessionBrowser`)
  with unit, UI, and integration tests plus guide and reference documentation.
- **OpenCode slash commands (`@m31a/cli`, `docs/`):** Added `/opencode` (with
  `list`, `refresh`, `status`, and direct
  `continue <number|session-id> [projectDirectory]` subcommands) plus
  `/resume opencode` and `/chat opencode` aliases, so discovered OpenCode
  sessions can be opened and continued directly from the prompt without first
  opening `/resume` and switching views. The session browser now accepts an
  initial native/external view, and direct continuation reuses the existing
  `handleContinueExternalSession` import path.
- **`m31a-qa-bot` webhook service (`integrations/m31a-qa-bot`):** Added a
  Vercel-ready GitHub webhook service with signature validation, GitHub App
  authentication, deterministic checks, LLM-assisted review, retry/backoff
  handling, and unit tests.
- **Bundled Lightpanda runtime (`scripts/`, `packaging/`, `sea/`):** Bundled the
  Lightpanda headless browser binary into SEA and OS-native installer builds,
  added `npm run download:lightpanda`, and retained runtime fallbacks when the
  bundled binary is unavailable.

### Changed

- **Documentation platform migrated to Docus (`docs/`, `scripts/`,
  `.github/workflows/docs.yml`):** Replaced the VitePress `website/` tree with a
  Docus/Nuxt 4 site under `docs/content/{en,hi,bn}`, added locale parity,
  navigation, code-fence, and internal-route validation, updated GitHub Pages
  deployment for `docs/.output/public`, and adapted npm README link rewriting
  and build/release scripts to the new layout. Refreshed English, Hindi, and
  Bangla onboarding, provider, code-intelligence, and reference pages.
- **Provider-neutral external CLI execution (`@m31a/core`, `@m31a/cli`,
  `#149`):** Removed hard-coded external-assistant permission profiles while
  preserving generic shell execution, effective/login-shell PATH discovery, and
  approval-controlled access for general developer tools.
- **CLI settings and interface refresh (`@m31a/cli`):** Redesigned the settings
  workspace, added reduced-motion accessibility support and an extension
  registry explore view, adopted the botanical sage default palette with a
  clearer red accent, and updated the About, provider/model setup, and terminal
  compatibility surfaces.
- **Provider catalogue enrichment (`@m31a/core`, `@m31a/cli`):** Enriched NVIDIA
  NIM and TokenRouter discovery with pricing and model metadata, and surfaced
  Cloudflare Account ID readiness and validation across `/auth`, `/model`, and
  provider status.

### Removed

- **Standalone `web_search` / Exa integration (`@m31a/core`, `@m31a/cli`):**
  Removed the standalone Exa-backed `web_search` tool (`WebSearchTool`,
  `ExaSearchProvider`, `WebSearchProvider`), `WEB_SEARCH_*` declarations and
  tool-error constants, `EXA_API_KEY` configuration requirements, and associated
  UI/policy/documentation references, consolidating built-in web retrieval on
  `web_fetch`.
- **Vendor-specific AI assistant and Antigravity integrations (`@m31a/core`,
  `@m31a/cli`):** Removed Antigravity installer, banner, help-routing, IDE
  detection, editor registration, and terminal setup special cases, along with
  unused Google, GCP, Gaxios, and Antigravity CLI installer code.

### Fixed

- **M31A Impact correctness (`@m31a/core`, `#150`):** Verified SHA-256 content
  even when size and modification time were unchanged, re-resolved existing
  importers when new source files changed resolution precedence, corrected
  TypeScript/Python extraction and package-export handling, honored declared
  export targets and configuration inheritance, and added bounded dependency
  closure checks so team scheduling does not treat unproven independence as
  safe.
- **Streaming and interrupted-turn recovery (`@m31a/core`, `@m31a/cli`, `#153`,
  `#161`, `#162`):** Persisted streaming assistant output and recovered
  interrupted turns across process death, preserved continuation context,
  interruption causes, and partial agent findings, added explicit `timed_out`
  subagent state and shared terminal-state mapping, and prevented timed-out or
  failed children from being rendered as completed or still running.
- **WebFetch bounded execution and progress (`@m31a/core`, `#166`, `#168`):**
  Added a 90-second overall deadline, 45-second per-URL deadline, 5-second DNS
  preflight deadline, a two-attempt HTTP cap with deterministic retry delay,
  three-URL concurrent fetching with stable ordering, live stage output, and
  preservation of retrieved content when summarization exceeds the deadline.
- **Remote Assistant and integration reliability (`@m31a/cli`,
  `integrations/`):** Hardened gateway lock ordering, idempotency, approvals,
  and setup probes; repaired Telegram Serverless callbacks, atomic update
  claims, and retention; and added CI validation for the remote integrations.
- **Windows sandbox and compatibility (`@m31a/core`, `@m31a/cli`, `sea/`):**
  Made Windows ACL setup fail closed with descriptor restore and journal
  recovery, labeled existing descendants for mandatory integrity checks, aligned
  sandbox images and shell/PATH handling, and stabilized Windows snapshot,
  cleanup, and integration-test behavior.
- **npm release manifest (`scripts/prepare-npm-release.js`):** Included runtime
  dependencies in the published npm package metadata so the registry reflects
  the libraries shipped in the bundled CLI.
- **Test infrastructure (`@m31a/core`, `@m31a/cli`, `scripts/`):** Failed on
  missing mock exports, fixed listener leaks and shell-process cleanup, and
  refreshed stale snapshots and fixtures.

## [v0.2.4] - 2026-12-07

### Added

- **Cross-platform OS-native installers & binaries (`packaging/`,
  `scripts/packaging/`):** Added verified standalone portable `.exe`
  (`win32-x64`), `.pkg` + `.dmg` (`darwin-x64` & `darwin-arm64`), `.deb` +
  `.rpm` (`linux-x64` & `linux-arm64` via pinned nFPM `v2.49.0`), and Arch Linux
  `.pkg.tar.zst` (`linux-x64` via `makepkg`), integrated into
  `.github/workflows/release.yml` with real container/runner
  install-upgrade-uninstall verification and `SHA256SUMS.txt`.
- **M31A Remote Assistant (`@m31a/cli`, `integrations/`):** Added local
  ACP-backed `m31a remote` gateway (`setup`, `start`, `connect`, `stop`,
  `status`, `pair`, `workspaces`, `config`, `doctor`) plus **Telegram Serverless
  (`integrations/telegram-serverless`)** and **Self-Hosted Cloud Relay
  (`integrations/remote-cloud`)** backends with OS keychain secret isolation and
  interactive Telegram tool approval buttons.
- **TokenRouter built-in provider (`@m31a/core`, `@m31a/cli`):** Added
  first-class `TokenRouter` provider support (`TOKENROUTER_API_KEY`,
  `TOKENROUTER_MODEL`, `TOKENROUTER_BASE_URL`), live model catalogue discovery,
  and ACP selection (`#148`).

### Changed & Fixed

- **Documentation & npm package presentation:** Updated `README.md` (and
  localized `README.hi.md` / `README.bn-BD.md`), website guides (`intro.md`,
  `installation.md`, `releases.md`, `sandboxing.md`, `build-system.md`), removed
  stale VS Code companion references, and updated
  `scripts/prepare-npm-release.js` so relative links and screenshots rewrite to
  canonical GitHub/docs URLs for `npmjs.com`.
- **CI, ESLint & link hygiene:** Replaced direct property `typeof` checks in
  `packages/core/src/providers/catalogue/adapters.ts` with `getBooleanProp`,
  fixed broken Markdown links flagged by `lychee`, and enforced strict
  `yamllint` formatting in `packaging/linux/nfpm.yaml.tmpl`.

## [v0.2.3] - 2026-12-05

### Added

- **Branch-aware History V2 (`@m31a/core`, `@m31a/cli`):** Added branch-aware
  session history storage and navigation across `/rewind`, `/chat`, and the
  session browser, with speaker-separated full-text search indexing, numeric
  history tags, legacy JSON and FTS schema migration, and updated session
  storage documentation (`#137`, `#138`).
- **Agent-session UI parity (`@m31a/cli`):** Added `useBackgroundExecution`
  backed by `ExecutionLifecycleService`, active PTY ID tracking
  (`tool_update.pid`), background task registration from `tool_response.data`
  and `onBackground` events, `LOOP_DETECTED` confirmation handling, and
  `Config.setApprovalMode()` transitions with Plan Mode exit messaging and
  auto-approval in `YOLO` / `AUTO_EDIT` modes.
- **A2A OpenID Connect & API key placement (`@m31a/core`):** Added
  `OpenIdConnectAuthProvider` with `.well-known/openid-configuration` discovery,
  PKCE/callback authentication, and `openIdConnect` agent frontmatter support,
  plus `header`, `query`, and `cookie` API key placement in `A2AClientManager`
  and AgentCard validation.
- **Custom file exclusion patterns (`@m31a/core`, `@m31a/cli`):** Added
  `context.fileFiltering.customExcludes` settings schema support,
  `Config.getCustomExcludes()` sanitization, and `ImpactSourceDiscovery` /
  `ImpactService` configuration fingerprinting integration.
- **`/impact` CLI flags & compact reporting (`@m31a/core`, `@m31a/cli`):** Added
  `--compact`, `--max-results`, and `--json` flags to `/impact`, relative path
  formatting, and dependency-chain deduplication.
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
- **Skill activation UI (`@m31a/cli`):** Grouped multiple skill activations in
  the activity UI (`#132`, `#134`).

### Removed

- **VS Code IDE companion (`vscode-ide-companion`, `@m31a/cli`):** Removed the
  `vscode-ide-companion` package, `/ide` slash command, IDE bridge and trust
  dialogs, and associated configuration and documentation.

### Fixed

- **History V2 edge cases & search attribution (`@m31a/core`, `@m31a/cli`):**
  Resolved FTS author attribution and mixed-speaker search snippet labeling,
  preserved History V2 state across legacy JSON dual-file sync and resume
  migration, validated legacy lifecycle events, and stabilized session browser
  selection and metadata updates (`#138`).
- **M31A Impact, provider protocols, policy, & built-in tools (`@m31a/core`):**
  Avoided member `.test()` misclassification in the TypeScript provider,
  preserved LCOV coverage priority, added `parametersJsonSchema` support and
  omitted delta `finishReason` in NVIDIA NIM / OpenAI-compatible generators,
  aligned policy NUL boundary regexes and guarded empty `commandPrefix`, and
  hardened `apply-patch`, `edit`, `get-internal-docs`, `ripGrep`, `web-fetch`,
  and `BeforeToolSelection` hook aggregation.
- **SEA runtime assets, CLI commands, hub, & ACP sessions (`@m31a/cli`,
  `@m31a/core`):** Embedded runtime asset directories with `execPath` fallbacks
  for SEA builds; fixed command routing, stdout redirection, exit codes, and
  `extensions`/`mcp`/`hooks`/`skills` subcommands; hardened `M31A_HOME` hub
  locking, schedule store reload, webhook connectors, non-interactive cleanup,
  and sandbox execution; and fixed ACP session settings, lifecycle cleanup,
  error handling, and `/restore`.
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
  [M31A Impact guide](docs/content/en/4.guides/impact-analysis.md) and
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
