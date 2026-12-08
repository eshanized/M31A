---
title: M31A Engineering Workspace & Autonomous Engineering Lifecycle
description: Project-scoped engineering knowledge in .m31a/.space/, specifications, ADRs, bounded plan review, canonical tasks, validation fingerprinting, and human acceptance.
---

The **M31A Engineering Workspace** provides persistent, project-scoped product and technical understanding inside `<project-root>/.m31a/.space/`, connected to machine-readable lifecycle state in M31A's project runtime storage.

## 1. Identity, Path Resolution, and `.m31a/` Compatibility

- **Canonical Workspace Location:** `<project-root>/.m31a/.space/`
- **Project-Scoped Runtime State:** `<globalRuntimeDir>/tmp/<projectIdentifier>/engineering/state.json` (never stored inside `.m31a/.space/` and never session-scoped).
- **Authoritative Resolution:** `Storage.getEngineeringSpaceDir()` and `resolveEngineeringPaths()` resolve paths from M31A's project root, rejecting path traversal, symlinks escaping `.m31a/.space/`, blocked segments (`.git`, `.env`, `node_modules`), secret filenames, filesystem roots, and `$HOME`.
- **Preservation:** Existing `.m31a/` files (`config.yaml`, `settings.json`, `commands/`, `skills/`, `agents/`, `policies/`) and user-authored files inside `.m31a/.space/` are preserved across initialization.

## 2. Git Tracking and `.gitignore`

`.m31a/.space/` holds version-controllable engineering knowledge. In repositories where `.m31a/*` is ignored for local state, `!.m31a/.space/` narrowly enables tracking workspace documents while keeping `.m31a/worktrees/`, `.m31a/tmp/`, and `.m31a/.space/**/.env*` ignored.

## 3. Document Taxonomy & Lifecycle

```text
.m31a/.space/
├── INDEX.md
├── product/        # CHARTER.md, PRD.md, and applicable conditional docs (BRD, FEATURE_CATALOG, etc.)
├── technology/     # TRD.md, ARCHITECTURE.md, SYSTEM_DESIGN.md, and applicable conditional docs (API_CONTRACTS, SECURITY_MODEL, etc.)
├── discovery/      # RESEARCH_INDEX.md and research/<RES_ID>.md
├── delivery/       # MILESTONE_MAP.md, ACCEPTANCE_MATRIX.md, QUALITY_PLAN.md, TEST_STRATEGY.md, work-packages/<WP_ID>.md
└── governance/     # DECISION_INDEX.md and ADR/<ADR_ID>.md
```

- **Document Lifecycle:** `draft` -> `in_review` -> `approved` -> `superseded` / `archived`. Approved documents cannot be silently overwritten.
- **Information Classification:** Every requirement and discovery claim distinguishes `user_confirmed`, `repository_observed`, `externally_sourced`, `agent_proposed`, `assumed`, `unverified`, and `unresolved`.
- **Cross-Document Consistency:** `SpecificationService.runConsistencyChecks()` detects broken links, PRD items missing TRD mappings, TRD items missing acceptance mappings, invalid architecture path references, unlinked Work Packages, and unrecorded edits to approved documents.

## 4. Discovery, Research, and ADRs

- **Proportional Discovery:** `EngineeringDiscoveryService.discover(depth)` supports `lightweight`, `standard`, and `comprehensive` depths, inspecting manifests, languages, frameworks, test scripts, and `ImpactService` coverage.
- **Research Records:** `ResearchService.recordResearch()` persists evidence-backed investigations under `discovery/research/RES-*.md` and updates `RESEARCH_INDEX.md`.
- **Architecture Decision Records:** `GovernanceService` manages ADRs under `governance/ADR/ADR-*.md` and `DECISION_INDEX.md`, enforcing explicit approval and preserving superseded decision history.

## 5. Delivery, Independent Plan Review, and Canonical Tasks

- **Milestones & Work Packages:** `DeliveryService` manages milestones, cycle-checked Work Packages (`delivery/work-packages/WP-*.md`), `MILESTONE_MAP.md`, and `ACCEPTANCE_MATRIX.md`.
- **Bounded Independent Plan Review:** `PlanReviewService.reviewPlan()` evaluates plans against requirements, ADRs, security/migration risks, ownership, and test strategies. When `.m31a/.space/` is initialized, `exit_plan_mode` runs this review automatically and halts automatic revision after `3` failed attempts (`halted_max_attempts`).
- **Canonical Engineering Task Model:** `CanonicalTaskService` enforces `pending | ready | in_progress | blocked | failed | needs_review | verified | completed | cancelled` transitions, cycle prevention, and dependency readiness.
  - `TrackerService` and `TeamService` (`TeamTask.canonicalTaskId`) synchronize with canonical tasks without bypassing verification: closing a tracker or team task moves the canonical task to `needs_review`, never directly to `verified` or `completed`.
- **Dependency-Aware Orchestration:** `EngineeringOrchestrator.planExecutionBatch()` uses `ImpactService` and `expandOwnedSourceFiles()` to parallelize only provably independent tasks; unknown relationships and missing `ownedPaths` remain serialized. Supports single-agent execution, team/worktree execution, retries, and `recoverInterruptedRuns()`.

## 6. Independent Validation, Fingerprinting, and Human Acceptance

- **Real Validation & Redaction:** `ValidationService.runCheck()` executes real commands, scrubs secrets, and records `passed`, `failed`, `skipped`, `unavailable`, or `inconclusive` (never treating skipped/unavailable as passed).
- **Deterministic Fingerprinting & Staleness:** `computeFingerprint()` hashes Git `HEAD`/dirty state plus configuration, source, and test files; any subsequent modification invalidates prior passing evidence (`listStaleValidations()`).
- **Independent Verifier:** `verifyTaskWithEvidence()` requires a verifier distinct from the task executor and fresh passing validation evidence.
- **Milestone Completion & Human Acceptance:** `evaluateMilestoneCompletion()` verifies Work Packages, requirement coverage, fresh validations, and explicit human acceptance. `AcceptanceService.recordAcceptance()` records `accepted | rejected | changes_requested | partially_accepted | not_applicable`, preserves acceptance history, and automatically generates traceable gap-closure Work Packages (`isGapClosure: true`) when criteria are unmet.

## 7. Persistence, Security, and Interfaces

- **Runtime Integrity & Migrations:** `EngineeringRuntimeStore` uses `proper-lockfile`, atomic temp+fsync+rename writes (`0o600`), SHA-256 checksum envelopes, `.corrupt` quarantine, cross-project isolation checks, and v0->v1 schema migration.
- **Tools & Agents:** Exposes `space_query` (`Kind.Search`, allowed in Plan Mode), `space_manage` (`Kind.Edit`), and `space_validate` (`Kind.Execute`), plus built-in agents `engineering_researcher`, `engineering_plan_reviewer`, and `engineering_verifier`.
- **CLI, TUI, Headless & ACP:**
  - CLI (`m31a space <subcommand>`): `status`, `init`, `discover`, `consistency`, `stale`, `plan-review`, `verify`, `accept` (all support `--json`).
  - Interactive TUI & Slash Command: `/space` opens the 4-tab `EngineeringSpaceDialog` (`Overview`, `Specs & ADRs`, `Delivery & Tasks`, `Quality & Acceptance`) or executes subcommands (`/space init`, `/space status`, `/space consistency`, `/space stale`).
  - ACP: `/space` is supported via `SpaceCommand` in `packages/cli/src/acp/commands/space.ts`.
