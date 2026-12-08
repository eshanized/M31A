---
title: M31A Engineering Workspace & Autonomous Engineering Lifecycle
description: Project-scoped engineering knowledge in .m31a/.space/, specifications, ADRs, bounded plan review, canonical tasks, validation fingerprinting, and human acceptance.
---

The **M31A Engineering Workspace** provides persistent, project-scoped product
and technical understanding inside `<project-root>/.m31a/.space/`, connected to
machine-readable lifecycle state in M31A's project runtime storage.

## Quick start

```bash
# Discover repository signals without writing files
m31a space discover

# Initialize .m31a/.space/ safely (preserving existing .m31a/ files)
m31a space init --depth standard --goal "Ship reliable billing webhooks"

# Inspect workspace status, consistency, and stale artifacts
m31a space status
m31a space consistency
m31a space stale
```

Inside the interactive TUI, run `/space` to open the 4-tab
**Engineering Workspace** dialog (`Overview`, `Specs & ADRs`,
`Delivery & Tasks`, `Quality & Acceptance`), or invoke `/space status`,
`/space init`, `/space consistency`, and `/space stale`.

## 1. Identity, path resolution, and `.m31a/` compatibility

- **Canonical Workspace Location:** `<project-root>/.m31a/.space/`
- **Project-Scoped Runtime State:** `<globalRuntimeDir>/tmp/<projectIdentifier>/engineering/state.json`
  (never stored inside `.m31a/.space/` and never session-scoped).
- **Authoritative Resolution:** `Storage.getEngineeringSpaceDir()` and
  `resolveEngineeringPaths()` resolve paths from M31A's project root, rejecting
  path traversal, symlinks escaping `.m31a/.space/`, blocked segments (`.git`,
  `.env`, `node_modules`), secret filenames, filesystem roots, and `$HOME`.
- **Preservation:** Existing `.m31a/` files (`config.yaml`, `settings.json`,
  `commands/`, `skills/`, `agents/`, `policies/`) and user-authored files inside
  `.m31a/.space/` are preserved across initialization.

## 2. Git tracking and `.gitignore`

`.m31a/.space/` holds version-controllable engineering knowledge. In
repositories where `.m31a/*` is ignored for local state, `!.m31a/.space/`
narrowly enables tracking workspace documents while keeping `.m31a/worktrees/`,
`.m31a/tmp/`, and `.m31a/.space/**/.env*` ignored.

## 3. Document taxonomy and lifecycle

```text
.m31a/.space/
├── INDEX.md
├── product/        # CHARTER.md, PRD.md, and conditional docs (BRD, FEATURE_CATALOG, etc.)
├── technology/     # TRD.md, ARCHITECTURE.md, SYSTEM_DESIGN.md, and conditional docs (API_CONTRACTS, SECURITY_MODEL, etc.)
├── discovery/      # RESEARCH_INDEX.md and research/<RES_ID>.md
├── delivery/       # MILESTONE_MAP.md, ACCEPTANCE_MATRIX.md, QUALITY_PLAN.md, TEST_STRATEGY.md, work-packages/<WP_ID>.md
└── governance/     # DECISION_INDEX.md and ADR/<ADR_ID>.md
```

- **Document Lifecycle:** `draft` -> `in_review` -> `approved` -> `superseded` /
  `archived`. Approved documents cannot be silently overwritten.
- **Information Classification:** Every requirement and discovery claim
  distinguishes `user_confirmed`, `repository_observed`, `externally_sourced`,
  `agent_proposed`, `assumed`, `unverified`, and `unresolved`.
- **Cross-Document Consistency:** `SpecificationService.runConsistencyChecks()`
  detects broken links, PRD items missing TRD mappings, TRD items missing
  acceptance mappings, invalid architecture path references, unlinked Work
  Packages, and unrecorded edits to approved documents.

## 4. Discovery, research, and ADRs

- **Proportional Discovery:** `EngineeringDiscoveryService.discover(depth)`
  supports `lightweight`, `standard`, and `comprehensive` depths, inspecting
  manifests, languages, frameworks, test scripts, and `ImpactService` coverage.
- **Research Records:** `ResearchService.recordResearch()` persists
  evidence-backed investigations under `discovery/research/RES-*.md` and updates
  `RESEARCH_INDEX.md`.
- **Architecture Decision Records:** `GovernanceService` manages ADRs under
  `governance/ADR/ADR-*.md` and `DECISION_INDEX.md`, enforcing explicit approval
  and preserving superseded decision history.

## 5. Delivery, independent plan review, and canonical tasks

- **Milestones & Work Packages:** `DeliveryService` manages milestones,
  cycle-checked Work Packages (`delivery/work-packages/WP-*.md`),
  `MILESTONE_MAP.md`, and `ACCEPTANCE_MATRIX.md`.
- **Bounded Independent Plan Review:** `PlanReviewService.reviewPlan()`
  evaluates plans against requirements, ADRs, security/migration risks,
  ownership, and test strategies. When `.m31a/.space/` is initialized,
  `exit_plan_mode` runs this review automatically and halts automatic revision
  after `3` failed attempts (`halted_max_attempts`).
- **Canonical Engineering Task Model:** `CanonicalTaskService` enforces
  `pending | ready | in_progress | blocked | failed | needs_review | verified | completed | cancelled`
  transitions, cycle prevention, and dependency readiness.
  - `TrackerService` and `TeamService` (`TeamTask.canonicalTaskId`) synchronize
    with canonical tasks without bypassing verification: closing a tracker or
    team task moves the canonical task to `needs_review`, never directly to
    `verified` or `completed`.
- **Dependency-Aware Orchestration:** `EngineeringOrchestrator.planExecutionBatch()`
  uses `ImpactService` and `expandOwnedSourceFiles()` to parallelize only
  provably independent tasks; unknown relationships and missing `ownedPaths`
  remain serialized. Supports single-agent execution, team/worktree execution,
  retries, and `recoverInterruptedRuns()`.

## 6. Independent validation, fingerprinting, and human acceptance

- **Real Validation & Redaction:** `ValidationService.runCheck()` executes real
  commands, scrubs secrets, and records `passed`, `failed`, `skipped`,
  `unavailable`, or `inconclusive` (never treating skipped or unavailable checks
  as passed).
- **Deterministic Fingerprinting & Staleness:** `computeFingerprint()` hashes
  Git `HEAD`/dirty state plus configuration, source, and test files; any
  subsequent modification invalidates prior passing evidence
  (`listStaleValidations()`).
- **Independent Verifier:** `verifyTaskWithEvidence()` requires a verifier
  distinct from the task executor and fresh passing validation evidence.
- **Milestone Completion & Human Acceptance:** `evaluateMilestoneCompletion()`
  verifies Work Packages, requirement coverage, fresh validations, and explicit
  human acceptance. `AcceptanceService.recordAcceptance()` records
  `accepted | rejected | changes_requested | partially_accepted | not_applicable`,
  preserves acceptance history, and automatically generates traceable
  gap-closure Work Packages (`isGapClosure: true`) when criteria are unmet.

## 7. Persistence, tools, agents, and interfaces

- **Runtime Integrity & Migrations:** `EngineeringRuntimeStore` uses
  `proper-lockfile`, atomic temp+fsync+rename writes (`0o600`), SHA-256 checksum
  envelopes, `.corrupt` quarantine, cross-project isolation checks, and v0->v1
  schema migration.
- **Built-in Tools:**
  - `space_query` (`Kind.Search`, allowed in Plan Mode) — read status,
    discovery, specs, consistency, staleness, tasks, ready work, batch plans,
    milestone status, and acceptance history.
  - `space_manage` (`Kind.Edit`) — initialize `.m31a/.space/`, upsert or
    transition documents, register requirements, record research, manage ADRs,
    create milestones/Work Packages/tasks, run plan review, sync tracker, and
    record acceptance.
  - `space_validate` (`Kind.Execute`) — run real validation checks (`run_check`),
    verify tasks with independent evidence (`verify_task`), and check staleness
    (`check_staleness`).
- **Built-in Specialist Agents:** `engineering_researcher` (read-only codebase
  and workspace research), `engineering_plan_reviewer` (independent plan review),
  and `engineering_verifier` (independent diff inspection and check execution).
- **Prompt Integration (Engineering Workspace Protocol):**
  - **Primary Agent:** `PromptProvider` and `composePrimaryPrompt()` inject the
    `Engineering Workspace Protocol` (`packages/core/src/prompts/engineering-workspace.ts`)
    using lightweight initialization detection (`detectEngineeringWorkspaceState()`)
    and exact tool-registry / Plan Mode checks—without scanning the repository or
    instantiating services during prompt construction.
  - **Task-Aware Consultation:** Simple questions and small localized fixes avoid
    unnecessary Workspace operations or Work Package creation; research, bug
    investigation, multi-file implementation, architectural modifications, code
    reviews, and verification scale consultation proportionally (`Understand -> Consult -> Assess -> Plan -> Execute -> Validate -> Independently Verify -> Accept`). Uninitialized workspaces are never auto-initialized.
  - **Task-Management Precedence:** When `.m31a/.space/` is initialized and
    Workspace task tools are available, substantial work prefers canonical
    Engineering Workspace tasks and Work Packages rather than duplicating tasks
    in `tracker_*` or `write_todos`. When uninitialized, existing lightweight
    tracking is preserved.
  - **Subagent Inheritance:** `LocalAgentExecutor.buildSystemPrompt()` injects the
    concise `Shared Engineering Workspace Contract` into repository/workspace-capable
    `shared-core` subagents (strictly filtered to each subagent's registered
    tools), while `generalist` (`full-primary`) receives the primary protocol.
  - **Evidence & Acceptance Boundaries:** Prompts enforce provenance preservation
    (`user_confirmed`, `repository_observed`, `agent_proposed`, `assumed`,
    `unresolved`), respect for `accepted` vs `superseded` ADRs, rejection of
    stale/skipped/unavailable validations, and explicit human acceptance
    (never fabricating reviewers or approvals).
- **CLI (`m31a space`):** `status`, `init`, `discover`, `consistency`, `stale`,
  `plan-review`, `verify`, `accept` (all support `--json`). See
  [CLI reference](/en/reference/cli#m31a-space).
- **Interactive TUI & Slash Command:** `/space` opens the 4-tab
  `EngineeringSpaceDialog` or runs `/space view`, `/space status`,
  `/space init [depth]`, `/space consistency`, and `/space stale`.
- **ACP:** `/space` (`status` and `init`) is supported via `SpaceCommand` in
  `packages/cli/src/acp/commands/space.ts`.

## Next steps

- Read [Engineering lifecycle](/en/concepts/engineering-lifecycle) for the
  architecture and state machine.
- Follow the [Engineering Workspace tutorial](/en/tutorials/engineering-workspace)
  for a step-by-step walkthrough.
