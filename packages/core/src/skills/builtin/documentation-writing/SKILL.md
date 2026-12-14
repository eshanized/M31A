---
name: documentation-writing
description: Technical documentation writing and editing for READMEs, guides, tutorials, API references, and changelogs, with accurate, scannable, task-oriented prose verified against the actual code. Use for docs files, doc comments for public APIs, or release notes.
applicability: [documentation]
---

# Documentation Writing

## Scope

Reader-facing documentation in the repository. Match the project's docs
system (Docusaurus/MkDocs/plain Markdown), voice, and formatting tooling;
verify every command, flag, and path against the code before writing it.

## Core guidance

1. **Write for the reader's task.** Lead with what the reader is trying to
   accomplish, then prerequisites, then steps. Reference material supports
   the task flow; it does not replace it.
2. **Accuracy is non-negotiable.** Commands must run as written in the
   documented environment; flags, paths, ports, env vars, and defaults are
   checked against source/config, never copied from memory or older docs.
   When docs and code disagree, fix the doc (and flag the code discrepancy
   rather than documenting buggy behavior as intended).
3. **Structure that scans.** Short headings, one idea per paragraph, lists
   for sequences/options, tables for comparisons. Code blocks are complete
   and copy-paste runnable; annotate output where it aids understanding.
4. **Examples over adjectives.** Replace "powerful/flexible/easy" with a
   concrete example, a measured claim, or the exact behavior. Document
   limits and failure modes next to the happy path.
5. **Voice and consistency.** Active voice, second person ("Run the
   command"), present tense. Reuse the project's terminology exactly
   (product names, feature names, casing) — consistency is navigability.
6. **Changelogs** are written for upgraders: user-visible changes grouped
   (Added/Changed/Fixed/Removed), breaking changes called out first with
   migration steps, no internal commit noise.

## Editing existing docs

- Preserve the document's structure and links unless restructuring is the
  task; update the table of contents/navigation when sections move.
- Remove stale content decisively — a shorter correct page beats a long
  speculative one. Mark genuinely unknown behavior as such instead of
  guessing.

## Pitfalls

- Documenting aspirational features that don't exist yet as if shipped.
- Screenshots where a text command/output would be more durable.
- Duplicating reference content in multiple pages that then drift;
  link to the single source instead.
- Absolute local paths (`/home/user/...`) in examples.

## Verification

- Run every command block you added/changed in the documented environment
  (or the closest available), and click every new link.
- Run the project's docs build/lint (link checker, formatter) where configured.
