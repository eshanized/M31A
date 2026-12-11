---
title: M31A Impact (Code Intelligence & Impact Analysis)
description: How M31A Impact indexes workspace source relationships, evaluates blast radius, analyzes Git diffs, and discloses unresolved constructs.
---

M31A Impact is a native static code-intelligence and dependency impact-analysis engine built into `@m31a/core` and exposed through the `impact_analysis` tool and the `/impact` slash command.

## Capabilities

- **Symbol impact (`mode="symbol"`):** Resolves functions, classes, methods, interfaces, type aliases, enums, and exported variables; traverses direct callers, references, re-export chains, and transitive dependents.
- **File impact (`mode="file"`):** Computes direct (distance 1) and transitive (distance > 1) dependents, affected workspace modules, and associated tests.
- **Git diff impact (`mode="diff"`):** Inspects working tree, staged, or commit-range `git diff` hunks, maps modified line ranges to overlapping symbols, traces reverse dependencies, and reports unmapped or unsupported changes separately.
- **Dependency explanation (`mode="explain"`):** Finds shortest concrete dependency paths between a source and target with line-level evidence along each hop.
- **Execution coverage (LCOV):** Discovers `coverage/lcov.info` reports at workspace and `packages/*` roots, maps executed and missed line hits onto affected files and indexed symbol ranges (bounded by `max_results`), and distinguishes unmeasured targets (`coveragePercent: null`) from measured `0%` coverage.
- **Index status (`mode="status"`):** Reports discovered/indexed counts, language coverage, skipped files, and config fingerprint.

## Language Coverage

| Provider ID | Extensions / Files | Analysis Depth | Provenance |
| --- | --- | --- | --- |
| `typescript-ast` | `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs` | TypeScript compiler AST (`ts.createSourceFile` + `ts.resolveModuleName`) | `typescript-ast` |
| `json-manifest` | `package.json`, `tsconfig.json`, `tsconfig.*.json` | Workspace package entrypoints, exports maps, and `tsconfig` path aliases | `json-manifest` |
| `python-lexical` | `.py`, `.pyi` | Indentation- and lexical-structure extraction (classes, defs, imports, direct calls, `pytest`/`unittest` tests) | `python-lexical` |
| `unsupported` | All other extensions | Recorded transparently in `analysisCoverage.unsupportedFiles` and `unresolvedReferences` | `unsupported` |

## Indexing, Persistence, and Cache Invalidation

- **Source discovery:** Uses `WorkspaceContext`, `FileDiscoveryService`, `.gitignore`, `.m31aignore`, custom ignore files, and `DEFAULT_IMPACT_DIRECTORY_EXCLUDES` (`node_modules`, `.git`, `dist`, `build`, `coverage`, `bundle`, etc.).
- **Security boundaries:** Every candidate path is canonicalized with `resolveToRealPath` and verified against authorized workspace roots (`isSubpath` + `WorkspaceContext.isPathWithinWorkspace`). Symlinks escaping workspace roots and binary/oversized files (`> maxFileSizeBytes`, default 1 MiB) are rejected.
- **Incremental updates:** File modification time, size, and SHA-256 content hashes avoid re-parsing unchanged files. Deleted and renamed files invalidate affected import/export links cleanly.
- **Config invalidation:** Changes to `package.json`, `tsconfig.json`, ignore rules, workspace roots, or provider versions alter `configFingerprint` and trigger clean re-indexing.
- **Node.js compatibility & recovery:** Index snapshots are persisted atomically (temp-file + rename) to `<projectTempDir>/impact/index-v1.json` with a SHA-256 envelope checksum—compatible with Node.js >=20 without requiring `node:sqlite`. Corrupted or schema-mismatched indexes are quarantined automatically and rebuilt.

## Evidence, Provenance, and Limitations

Every relationship carries `resolutionStatus` (`statically_resolved`, `partially_resolved`, `inferred`, or `unresolved`) and `provenance`.

- Static test associations (`tests` edges from test imports/calls) are distinguished from heuristic filename matches (`isHeuristic: true`, `provenance: "test-heuristic"`).
- TypeScript parser diagnostics are retained with source locations in `unresolvedReferences` and `unsupportedSyntax`; reports disclose that extracted relationships may be incomplete for files containing syntax errors.
- Dynamic `import(expr)`, non-literal `require(expr)`, `eval()`, `new Function()`, and dynamic Python `importlib`/`getattr` calls are disclosed in `unresolvedReferences` rather than guessed.
- Absent LCOV reports or files with no matching executable lines are reported as unavailable/unmeasured rather than `0%` coverage; malformed `DA:` records emit diagnostics rather than synthetic hits.
- Risk calculations use the complete discovered impact set; `max_results` limits returned entries only and does not change the score.

## AI-Powered Impact Analysis (`/impact`)

By default, `/impact` combines the deterministic engine with interpretation by the currently active model through the normal M31A model/tool-calling pipeline — no separate LLM client, provider, or model selection is involved:

- **Explicit queries** (bare `/impact`, `diff`, `file`, `symbol`, `explain`) first schedule a deterministic `impact_analysis` tool call. The tool result (Markdown summary and JSON report) is recorded in the conversation, and only then is the AI Impact Analyst prompt submitted through the active model, which inspects the actual source code with read-only tools (for example `read_file`, `grep_search`, `glob`, `list_directory`, `lsp`, `git_diff`, `git_status`, and `space_query` when available) before producing a Markdown **M31A Impact Assessment** (executive summary, overall impact, affected components, architectural consequences, potential regressions, data/compatibility/security, testing, recommended implementation strategy, unresolved questions, and confidence).
- **Natural-language requests** that cannot be expressed as a single deterministic query are submitted directly to the active model, which investigates the workspace, invokes `impact_analysis` for relevant discovered files or symbols, and produces the same evidence-backed assessment. When material ambiguity remains after investigating the repository, the analyst can ask clarifying questions with concrete options instead of silently choosing a direction.
- **Deterministic evidence and AI interpretation remain separate.** Static analysis establishes machine-discovered relationships (`statically_resolved`, `partially_resolved`, `inferred`, `unresolved`, with provenance); the model interprets their engineering significance and must label inferences, disclose unsupported/dynamic constructs, and never treat unmeasured coverage as 0% or the heuristic `m31a-impact-risk-v1` score as a probability.
- **Read-only:** AI impact analysis never modifies files, installs dependencies, runs migrations, or creates commits. If a diff query finds no meaningful changes, the analyst reports that no relevant changes were detected instead of inventing an assessment.

### Slash command

```text
/impact
/impact --staged
/impact diff [--staged]
/impact file packages/core/src/tools/tools.ts
/impact symbol ImpactService [packages/core/src/impact/service.ts]
/impact explain packages/cli/src/ui/commands/impactCommand.ts packages/core/src/impact/service.ts
/impact What would happen if we replaced the session persistence mechanism?
/impact status
/impact index [--rebuild]
```

Flags:

- `--json` returns the raw deterministic JSON report without AI synthesis (applies to `diff`, `file`, `symbol`, and `explain`; bare `/impact --json` reports the working-tree diff). `/impact status` and `/impact index` are always deterministic.
- `--compact` requests a concise AI assessment that still preserves important risks and uncertainties (and keeps the compact deterministic formatting for raw reports, such as `status`).
- `--max-results <n>` is forwarded to the deterministic Impact tool.
- `--staged` applies to diff analysis, including bare `/impact`.
- `--rebuild` applies only to `/impact index`.

### Agent tool (`impact_analysis`)

`impact_analysis` is registered as a read-only (`Kind.Search`) built-in tool and is allowed in Default and Plan modes via `read-only.toml` and `PLAN_MODE_TOOLS`.
