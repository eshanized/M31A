---
title: Code intelligence with Impact & Native LSP
description: Combine M31A Impact dependency graphs with native LSP symbol resolution and rename previews to refactor safely.
---

This tutorial shows how to combine **M31A Impact** (deterministic static
dependency graphs, git-diff blast radius, and LCOV coverage) with **Native LSP**
(live language-server definitions, diagnostics, and rename previews) before
editing shared code.

## Prerequisites

- M31A `0.2.5` installed in a TypeScript, JavaScript, or Python repository.
- A stdio language server on your `PATH` (for example `typescript-language-server`
  for TypeScript/JavaScript or `pyright-langserver` for Python). M31A never
  auto-installs language servers; see [Native LSP](/en/guides/lsp).

## Step 1: Sync and inspect the Impact index

Start an interactive session in your repository and check Impact coverage:

```text
/impact status
/impact index
```

M31A indexes supported files incrementally using SHA-256 content hashes and
discloses any unsupported file extensions or dynamic constructs rather than
guessing.

## Step 2: Measure blast radius before editing

Inspect who depends on a shared module or symbol before modifying its signature:

```text
/impact file packages/core/src/tools/tools.ts --compact
/impact symbol ImpactService --max-results 20
```

To trace why one file depends on another:

```text
/impact explain packages/cli/src/ui/commands/impactCommand.ts packages/core/src/impact/service.ts
```

If `coverage/lcov.info` is present in the workspace, M31A Impact automatically
maps line coverage onto affected files and symbols while clearly distinguishing
unmeasured code (`null`) from `0%` coverage.

## Step 3: Pair with Native LSP in Plan Mode

Switch to Plan Mode (`Shift+Tab`) and ask the agent to verify exact symbol
locations, compiler diagnostics, and a non-destructive rename preview using
`lsp`:

```text
Find all references to ImpactService, check current workspace diagnostics, and
preview renaming getStatus to fetchStatus using lsp without modifying any files.
```

Because both `impact_analysis` and `lsp` are read-only (`Kind.Search`) tools
allowed in Plan Mode:

- `lsp` with `operation: "references"` returns 1-based workspace-relative
  locations from the live language server.
- `lsp` with `operation: "diagnostics"` surfaces live type errors.
- `lsp` with `operation: "rename_preview"` returns a `WorkspaceEdit` preview
  without touching disk.

## Step 4: Inspect git diff impact after changes

After switching back to `default` or `auto_edit` mode and applying your refactor,
verify the blast radius of your uncommitted or staged changes:

```text
/impact diff
/impact diff --staged --json
```

## Next steps

- Read [Impact Analysis](/en/guides/impact-analysis) for language coverage,
  LCOV integration, and limitations.
- Read [Native LSP](/en/guides/lsp) for custom server configuration and security
  boundaries.
