---
title: Engineering lifecycle
description: How M31A separates project knowledge in .m31a/.space/ from runtime execution state, enforces independent verification, and gates milestones on human acceptance.
---

M31A's **Autonomous Engineering Runtime** (`packages/core/src/engineering/`)
bridges repository understanding and verified delivery. Instead of letting
architecture decisions, requirements, and test proof vanish inside chat history,
M31A separates **human-readable specifications** inside the repository from
**machine-readable lifecycle state** in per-project runtime storage.

## Knowledge vs. runtime state

M31A intentionally keeps two stores with distinct lifetimes and security rules:

| Store | Path | Purpose | Committed to Git? |
| --- | --- | --- | --- |
| **Engineering Workspace** | `<project-root>/.m31a/.space/` | Charter, PRD, TRD, architecture docs, research notes, ADRs, milestone maps, and Work Packages. | Yes (`.gitignore` tracks `!.m31a/.space/` while ignoring `.env*`). |
| **Runtime Engineering Store** | `<globalRuntimeDir>/tmp/<projectIdentifier>/engineering/state.json` | Canonical tasks, dependency edges, validation fingerprints, plan-review verdicts, and acceptance records. | Never. Stored outside the workspace and never session-scoped. |

`resolveEngineeringPaths()` (`packages/core/src/engineering/paths.ts`) resolves
both locations from the repository root and rejects path traversal, symlink
escapes, blocked segments (`.git`, `.env`, `node_modules`), secret filenames,
filesystem roots, and `$HOME`.

## Information classification

Every requirement and discovery claim tracked in `.m31a/.space/` carries an
explicit provenance classification (`InformationClassificationSchema`):

- `user_confirmed` — explicitly confirmed by the user or maintainer.
- `repository_observed` — directly observed in files, manifests, or test signals.
- `externally_sourced` — fetched from external documentation or specs.
- `agent_proposed` — drafted by an agent and awaiting confirmation.
- `assumed` — inferred without direct confirmation.
- `unverified` — not yet checked against code or tests.
- `unresolved` — open question or contradiction that blocks approval.

By keeping assumptions and unverified claims distinct from confirmed facts, the
runtime prevents drafted proposals from silently turning into accepted
requirements.

## Document and ADR governance

Specifications follow an explicit lifecycle:

```text
draft -> in_review -> approved -> superseded | archived
```

- Approved documents cannot be silently overwritten; `SpecificationService`
  records unapproved edits and detects broken links, PRD items missing TRD
  mappings, TRD items missing acceptance mappings, invalid architecture paths,
  and unlinked Work Packages (`runConsistencyChecks()`).
- Architecture Decision Records (ADRs) under `governance/ADR/ADR-*.md` require
  explicit approval and preserve superseded decision history when replaced.

## Bounded independent plan review

When `.m31a/.space/` is initialized and the agent leaves Plan Mode via
`exit_plan_mode`, `PlanReviewService.reviewPlan()` checks the proposed plan
against requirements, ADRs, ownership boundaries, security/migration risks, and
test strategies.

If review findings fail, revision loops are bounded to **3 failed attempts**
(`halted_max_attempts`), surfacing unresolved blockers to the user instead of
looping indefinitely.

## Canonical task state machine

`CanonicalTaskService` (`packages/core/src/engineering/taskLifecycle.ts`) unifies
tasks across interactive sessions, `TrackerService`, and `TeamService`:

```text
pending -> ready -> in_progress -> needs_review -> verified -> completed
                 \-> blocked / failed / cancelled
```

Key invariants:

- **No self-certification:** Closing a tracker item or `TeamTask` moves the
  linked canonical task to `needs_review` — never directly to `verified` or
  `completed`.
- **Impact-aware batching:** `EngineeringOrchestrator.planExecutionBatch()`
  consults `ImpactService` and `expandOwnedSourceFiles()` to parallelize only
  provably independent tasks; unknown relationships or missing `ownedPaths`
  remain serialized.

## Fingerprinted validation and human acceptance

`ValidationService` and `AcceptanceService` separate automated check evidence
from human sign-off:

1. **Real execution:** `runCheck()` runs actual commands, scrubs secrets from
   output, and records `passed`, `failed`, `skipped`, `unavailable`, or
   `inconclusive` (never treating skipped or unavailable checks as passed).
2. **Deterministic fingerprinting:** `computeFingerprint()` hashes Git `HEAD`,
   dirty state, and relevant configuration, source, and test files. Any later
   change marks prior passing validations as stale (`listStaleValidations()`).
3. **Independent verification:** `verifyTaskWithEvidence()` requires a verifier
   identity distinct from the task executor (such as `engineering_verifier`)
   plus fresh passing evidence.
4. **Human acceptance:** `AcceptanceService.recordAcceptance()` records
   `accepted`, `rejected`, `changes_requested`, `partially_accepted`, or
   `not_applicable`. Unmet criteria automatically generate traceable
   gap-closure Work Packages (`isGapClosure: true`).

## Prompt protocol and subagent inheritance

The **Engineering Workspace Protocol** (`packages/core/src/prompts/engineering-workspace.ts`) connects primary and specialist prompts to the lifecycle above:

- **Primary & custom prompts:** `composePrimaryPrompt()` places the protocol outside replaceable `M31A_SYSTEM_MD` extensions, scaling consultation by task complexity, avoiding auto-initialization when `.m31a/.space/` is absent, and preferring canonical tasks over duplicate `tracker_*` or `write_todos` lists on substantial work.
- **Specialist inheritance:** `LocalAgentExecutor.buildSystemPrompt()` appends a tool-filtered `Shared Engineering Workspace Contract` to repository- and workspace-capable `shared-core` subagents, while `engineering_researcher`, `engineering_plan_reviewer`, and `engineering_verifier` enforce role-specific provenance, ADR, diff-inspection, and validation-freshness contracts.
- **Authorization & non-fabrication:** Prompts never expand runtime tool permissions, never treat `agent_proposed` or `assumed` claims as approved specs, and never fabricate verification records or human acceptance.

## Next steps

- Read the [Engineering Workspace guide](/en/guides/engineering-workspace) for
  CLI, TUI, and tool usage.
- Follow the [Engineering Workspace tutorial](/en/tutorials/engineering-workspace)
  for a hands-on walkthrough.
