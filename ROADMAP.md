# M31A Roadmap

M31A is an open-source, MIT-licensed autonomous software-engineering agent. Its
goal is to help developers understand existing systems, plan and execute changes
safely, coordinate engineering work, and provide evidence that the result is
correct.

This roadmap describes the intended product direction. It is not a promise that
every capability will ship on a fixed date. Estimates are engineering ranges,
subject to repository audits, technical discoveries, available contributors, and
validation results.

## Product Direction

**M31A is an engineering system, not just a conversational coding interface.**

Its defining workflow is:

1. **Understand** the repository and the engineering context.
2. **Plan** changes using explicit dependencies, constraints, and acceptance
   criteria.
3. **Execute** work through controlled tools and coordinated agents.
4. **Verify** the result using reproducible evidence.
5. **Explain** what changed, what was tested, and what remains uncertain.

M31A should remain useful with different model providers. The model supplies
reasoning; M31A owns the engineering workflow, repository intelligence,
execution controls, and evidence.

## Guiding Principles

- **Engineering outcomes over feature count:** Prioritize correctness,
  maintainability, and developer trust over adding commands or integrations
  without a clear use case.
- **Repository understanding before modification:** Reuse structured repository
  intelligence instead of repeatedly rediscovering the same relationships
  through prompts.
- **Evidence over assertions:** Never treat an LLM's statement that work is
  complete as proof that it is complete.
- **Safe by default:** Preserve workspace trust, explicit permissions, policy
  enforcement, sandboxing, and clear approval boundaries.
- **Provider-independent core:** Keep orchestration and engineering intelligence
  separate from provider-specific APIs and model assumptions.
- **Composable architecture:** Build capabilities as testable subsystems with
  stable contracts, not as unrelated features coupled to the UI.
- **Incremental adoption:** Work in ordinary repositories without requiring a
  heavyweight server, hosted service, or proprietary infrastructure.
- **Open source and transparent:** Document limitations, supported languages,
  evaluation methods, and known gaps honestly.

## Strategic Pillars

### 1. Engineering Intelligence

M31A should maintain a queryable, incrementally updated model of a repository:
files, symbols, modules, imports, callers, dependencies, public interfaces, and
relevant engineering metadata.

M31A Impact is the foundation of this pillar. Static analysis must be combined
with available test coverage, diagnostics, build information, and model
reasoning. The system must communicate uncertainty: static dependency graphs
cannot prove every runtime effect.

### 2. Autonomous Engineering Runtime

Large tasks should become persistent, dependency-aware workflows rather than a
transient sequence of chat messages and tool calls. The runtime should support
task state, prerequisites, execution policies, cancellation, retries,
checkpoints, recovery, and controlled parallelism.

### 3. Verification and Trust

Every task should have explicit acceptance criteria and a verification record.
M31A must distinguish checks that passed, failed, were skipped, or could not be
run. A successful tool invocation is not automatically proof of a correct
implementation.

### 4. Coordinated Agents

Specialized agents should be introduced only where delegation provides
measurable value. They need bounded responsibilities, explicit inputs and
outputs, least-privilege tools, isolated workspaces when modifying code, and a
reliable integration process.

### 5. Engineering Workspace Experience

The interface should expose the state of engineering work: repository health,
current task, impact analysis, execution progress, changes, and verification
evidence. Conversation remains available, but should not be the only way to
understand what the system is doing.

> **Delivered Foundation (`.m31a/.space/`):** The project-local Engineering
> Workspace (`packages/core/src/engineering/`), separated runtime store,
> proportional discovery, PRD/TRD/ADR/Work Package lifecycle, bounded plan
> review (`exit_plan_mode`), canonical task unification across `TrackerService`
> and `TeamService`, `ValidationService` with deterministic fingerprinting,
> explicit human acceptance with gap-closure Work Packages, `space_*` tools,
> `m31a space` CLI, `/space` TUI dialog, and ACP support are now implemented.
> Remaining long-term enhancements (such as richer interactive task/diff editing
> panels or dedicated desktop GUIs outside the terminal Ink UI) remain
> incremental.

## Roadmap and Estimates

Estimates below assume one experienced engineer working primarily on M31A, with
focused scope and normal review/testing time. They are elapsed engineering-week
ranges, not calendar-date commitments. Work can overlap only when subsystem
contracts and dependencies allow it. Community contributions may shorten or
lengthen the schedule.

| Initiative                                |  Estimate | Dependency                        |
| ----------------------------------------- | --------: | --------------------------------- |
| Phase 0 — Baseline and architecture audit | 1–2 weeks | None                              |
| Phase 1 — M31A Impact maturity            | 4–6 weeks | Phase 0                           |
| Phase 2 — Engineering Intelligence        | 3–5 weeks | Phase 1                           |
| Phase 3 — Engineering Execution Runtime   | 4–6 weeks | Phase 0; uses Phase 1/2 data      |
| Phase 4 — Verification Intelligence       | 3–5 weeks | Phases 1–3                        |
| Phase 5 — Agent Orchestra                 | 4–6 weeks | Phase 3; Phase 4 contracts        |
| Phase 6 — Engineering Workspace UI        | 3–5 weeks | Stable runtime and subsystem APIs |

**Indicative total:** approximately 22–35 engineering weeks if delivered mostly
sequentially by one experienced engineer. Parallel work may reduce elapsed time,
but only after interfaces are stable. This estimate excludes major rewrites,
unsupported-language expansion, external service dependencies, and long-term
maintenance.

### Phase 0 — Baseline and Architecture Audit

**Estimate:** 1–2 weeks

**Objective:** Establish what already exists, what is reliable, and where the
current architecture needs work before adding new product layers.

Scope:

- Inventory the current runtime, provider adapters, tools, permissions, session
  persistence, context management, UI, MCP, skills, hooks, ACP, and IDE
  integration.
- Map existing M31A Impact implementation and its supported languages, syntax
  forms, graph semantics, caching, invalidation, and limitations.
- Identify duplicated responsibilities, unstable interfaces, and dependencies
  that would block incremental development.
- Define subsystem contracts for repository intelligence, task execution,
  verification evidence, agent coordination, and UI state.
- Establish reproducible baseline benchmarks and representative test
  repositories.
- Record known gaps and decisions in project documentation.

Exit criteria:

- A current architecture map and subsystem ownership document exist.
- Existing capabilities are classified as implemented, partial, experimental, or
  absent.
- Baseline correctness and performance measurements are reproducible.
- No planned phase duplicates an existing capability without a documented
  reason.

### Phase 1 — M31A Impact Maturity

**Estimate:** 4–6 weeks

**Objective:** Make M31A Impact a dependable foundation for change-aware
engineering.

Scope:

- Audit and harden incremental graph construction, cache invalidation, and
  file-change detection.
- Improve symbol, module, import, caller, and dependency extraction for the
  languages already supported.
- Define stable graph entities and relationships, including unresolved and
  dynamic dependencies.
- Add precise queries for incoming dependencies, outgoing dependencies, symbol
  references, and affected modules.
- Implement change-set analysis that maps a proposed diff to potentially
  affected code.
- Improve handling of generated files, ignored paths, monorepos, aliases, and
  ambiguous resolution where applicable.
- Expose confidence and unsupported-analysis information instead of silently
  presenting incomplete graphs as complete.
- Add deterministic fixtures and real-repository integration tests.

Exit criteria:

- Repeated scans of unchanged repositories produce stable results.
- Incremental updates agree with clean rebuilds for the supported test corpus.
- Graph queries are deterministic and have documented semantics.
- Unsupported syntax and unresolved dependencies are surfaced explicitly.
- Performance and memory baselines are documented for representative
  repositories.

Deliverable: a reliable, queryable M31A Impact engine that other M31A subsystems
can consume.

### Phase 2 — Engineering Intelligence

**Estimate:** 3–5 weeks

**Objective:** Turn repository analysis into useful, structured engineering
context for planning and implementation.

Scope:

- Build a repository intelligence service on top of M31A Impact.
- Represent modules, symbols, dependency boundaries, public interfaces,
  configuration surfaces, and relevant project metadata.
- Add change-impact reports that explain why a file or symbol is considered
  affected and show the supporting relationships.
- Introduce a change-risk assessment using explainable signals such as
  dependency reach, interface exposure, change size, available test coverage,
  and known critical areas.
- Keep risk dimensions visible; do not present an unvalidated heuristic as a
  calibrated probability.
- Connect available test metadata and coverage information to affected modules
  and symbols.
- Provide compact, structured context to planning and implementation workflows.
- Cache repository intelligence and invalidate it safely when relevant files
  change.
- Keep model-generated interpretations separate from facts extracted by
  deterministic analysis.

Exit criteria:

- The agent can request structured repository context through stable APIs.
- Impact reports include traceable reasons and known limitations.
- Risk assessments expose their inputs and uncertainty.
- Repository changes invalidate only the necessary derived data.
- Tests cover stale-cache, partial-analysis, and monorepo scenarios.

Deliverable: a repository intelligence layer that helps M31A plan changes from
evidence about the actual codebase.

### Phase 3 — Autonomous Engineering Execution Runtime

**Estimate:** 4–6 weeks

**Objective:** Make complex engineering tasks persistent, observable,
recoverable workflows.

Scope:

- Introduce a task graph with explicit task IDs, descriptions, dependencies,
  ownership, status, and acceptance criteria.
- Support task states such as pending, ready, running, blocked, succeeded,
  failed, cancelled, and needs-review.
- Persist workflow state so interrupted work can be inspected and resumed.
- Implement dependency-aware scheduling and bounded concurrency.
- Define cancellation, timeout, retry, and failure-propagation semantics.
- Add checkpoints around consequential operations and preserve a clear execution
  history.
- Make tool execution observable through structured events rather than relying
  only on terminal text.
- Enforce workspace permissions and approval policies consistently across task
  execution paths.
- Prevent concurrent workers from silently overwriting each other's changes.
- Keep the runtime independent of a particular visual interface.

Exit criteria:

- A multi-step task survives process interruption and can be resumed without
  corrupting state.
- Dependency constraints are enforced by the scheduler.
- Cancellation and failures leave understandable, recoverable task states.
- Concurrent execution is bounded and respects workspace isolation rules.
- Execution events can be consumed by both terminal and future desktop
  interfaces.

Deliverable: a durable engineering workflow runtime with explicit state and
controlled execution.

### Phase 4 — Verification Intelligence

**Estimate:** 3–5 weeks

**Objective:** Make M31A's completion claims traceable to actual verification
evidence.

Scope:

- Define acceptance criteria and verification plans as structured task
  artifacts.
- Build a verification record for commands, tests, builds, diagnostics, static
  checks, and review findings.
- Distinguish passed, failed, skipped, unavailable, and inconclusive checks.
- Use impact and available coverage data to recommend relevant tests.
- Treat test selection as an optimization, not a replacement for broader
  validation when required.
- Add independent change review for unintended edits, API compatibility,
  dependency violations, and missing tests.
- Provide security-oriented checks for relevant changes without claiming to
  replace specialist security review.
- Preserve command output, exit status, environment metadata, and references to
  the changes being verified.
- Ensure the model cannot mark a check as passed without a corresponding
  execution result.
- Generate a concise final engineering report with evidence and unresolved
  risks.

Exit criteria:

- Every reported check links to an actual result or is explicitly marked
  unavailable.
- Failed and skipped checks cannot be represented as successful.
- Verification records are associated with the relevant task and change set.
- Test recommendations explain their selection basis.
- Completion summaries accurately disclose what was and was not verified.

Deliverable: evidence-backed verification and review integrated with the
execution runtime.

### Phase 5 — M31A Agent Orchestra

**Estimate:** 4–6 weeks

**Objective:** Coordinate specialized agents for tasks that benefit from
independent work, without sacrificing safety or integration quality.

Initial specialist roles:

- **Architect:** investigates constraints and proposes system-level designs.
- **Investigator:** traces existing behavior, dependencies, and likely fault
  locations.
- **Implementer:** performs a bounded implementation task.
- **Tester:** designs and executes relevant tests.
- **Reviewer:** independently inspects changes and verification evidence.
- **Security Auditor:** examines security-sensitive changes within explicitly
  defined scope.

Scope:

- Define agent contracts, task inputs, expected outputs, and completion
  conditions.
- Provide role-specific tool permissions and context boundaries.
- Support isolated worktrees or equivalent workspace isolation for concurrent
  code modification.
- Coordinate task assignment through the execution graph rather than
  unconstrained agent-to-agent conversations.
- Detect overlapping file ownership and conflicting changes before integration.
- Require integration checks and verification after combining agent work.
- Support delegation limits, cancellation, timeouts, and failure recovery.
- Track agent activity, resource usage, and provenance of contributed changes.
- Keep a single-agent path efficient; orchestration must not be mandatory for
  simple tasks.

Exit criteria:

- Agents cannot exceed their assigned tool and workspace permissions.
- Concurrent modifications are isolated or explicitly serialized.
- Conflicts are detected and resolved through a controlled integration step.
- The final result is independently reviewed and verified.
- Benchmarks demonstrate when delegation improves quality or elapsed time enough
  to justify its overhead.

Deliverable: a controlled multi-agent engineering system, not merely a
collection of agent personas.

### Phase 6 — Engineering Workspace UI

**Estimate:** 3–5 weeks

**Objective:** Present M31A as an understandable engineering workspace rather
than an undifferentiated stream of prompts and tool calls.

The first implementation should build on the repository's supported interface
architecture and stable runtime events. A new desktop application or separate UI
framework should be treated as a distinct architectural decision, not assumed by
this roadmap.

Proposed workspace areas:

- **Overview:** repository status, active task, recent activity, and outstanding
  verification.
- **Session:** conversation, model activity, tool events, and task context.
- **Impact:** dependency exploration, affected symbols, and change-risk
  explanations.
- **Execution:** task graph, dependencies, worker assignments, and execution
  timeline.
- **Changes:** modified files, patch summaries, review findings, and Git state.
- **Verification:** test/build results, evidence, skipped checks, and remaining
  risks.

Scope:

- Define a consistent information architecture and keyboard interaction model.
- Consume runtime events and subsystem APIs rather than reimplementing business
  logic in the UI.
- Make consequential actions, approvals, and permission boundaries visible.
- Provide useful empty, loading, error, partial-data, and recovery states.
- Keep typography, spacing, contrast, and motion restrained and functional.
- Preserve an efficient terminal workflow and accessibility for keyboard-first
  developers.
- Add UI tests for critical task, review, and recovery flows.

Exit criteria:

- Users can understand current task state without reading the entire
  conversation.
- Impact, execution, changes, and verification views show consistent data.
- Approval and permission states are unambiguous.
- UI failures do not corrupt or block the underlying execution runtime.
- Critical workflows are covered by automated tests.

Deliverable: a cohesive, evidence-oriented M31A engineering workspace.

## Continuing Workstreams

These areas remain important throughout the roadmap and should not be postponed
until the final phase.

### Providers and Model Intelligence

- Maintain provider-independent runtime contracts.
- Keep NVIDIA NIM and OpenAI-compatible protocol support reliable.
- Improve streaming, context limits, cancellation, and error handling.
- Evaluate models against real M31A tasks for tool reliability, code quality,
  context handling, latency, and cost.
- Add model routing or fallback only when evaluation demonstrates a useful and
  predictable policy.
- Keep credentials out of source code, logs, and persisted task artifacts.

### Core Runtime and Context Management

- Improve context compaction without losing task constraints, decisions, or
  important tool evidence.
- Make session recovery and state transitions deterministic.
- Prevent duplicate or stale tool execution after retries and reconnects.
- Maintain clear separation between model output, tool results, and trusted
  runtime state.

### Tooling, MCP, Skills, Hooks, and ACP

- Prioritize reliable built-in tools and stable integration contracts.
- Apply consistent permission and trust policies to built-in and external tools.
- Validate external tool inputs and outputs.
- Document compatibility and failure behavior.
- Avoid adding integrations that duplicate existing capabilities without a clear
  user benefit.

### IDE and Developer Workflow Integration

- Keep editor integration aligned with the same repository intelligence and task
  state used by the core runtime.
- Surface relevant impact and verification information without creating a
  separate source of truth.
- Preserve interoperability with Git, common build systems, and developer
  environments.

### Quality, Security, and CI

- Require real tests for behavior changes; do not substitute mocks for
  integration guarantees.
- Maintain deterministic unit tests and representative integration tests.
- Test on supported operating systems and runtimes.
- Track performance regressions in repository analysis, context processing, and
  execution.
- Audit dependencies, permissions, sandbox boundaries, and secret handling.
- Keep release artifacts reproducible and document supported platforms.

## Evaluation and Success Measures

M31A should measure engineering outcomes, not just feature completion.

| Area                    | Measures                                                                                                   |
| ----------------------- | ---------------------------------------------------------------------------------------------------------- |
| Repository intelligence | Extraction correctness, unresolved-reference rate, incremental-vs-clean consistency, scan time, memory use |
| Impact analysis         | Precision and recall against manually validated change-impact fixtures; explanation coverage               |
| Planning                | Acceptance-criteria coverage, missed dependencies, unnecessary task count                                  |
| Execution               | Task completion rate, recovery correctness, duplicate execution rate, conflict rate                        |
| Verification            | Evidence completeness, false-success rate, regression detection, test-selection precision                  |
| Agent coordination      | Integration conflict rate, review findings, quality versus single-agent baseline, orchestration overhead   |
| User experience         | Time to understand task state, interaction efficiency, accessibility, workflow failure rate                |
| Reliability             | Crash rate, corrupted session rate, provider recovery, reproducible build/test results                     |

Evaluation must use versioned fixtures and real repositories. Publish
methodology and limitations; do not claim a percentage improvement without
repeatable measurements.

## Explicit Non-Goals

M31A should not pursue these merely to match competitors:

- Feature-count parity or a large collection of redundant slash commands.
- Decorative dashboards that do not improve engineering decisions.
- Unbounded agent spawning or parallel file editing without isolation.
- A generic agent marketplace before the agent runtime and security model are
  mature.
- Provider-specific assumptions inside the engineering core.
- Risk scores presented as precise probabilities without calibration.
- Claims of complete repository understanding or guaranteed correctness.
- A mandatory hosted service or account system for local development.
- A separate desktop UI before the runtime and interface contracts justify it.

## Release and Scope Policy

- Each phase should be broken into reviewable implementation milestones before
  coding begins.
- Audit the current codebase before implementing a roadmap item; existing
  working functionality must be reused rather than rebuilt.
- Update this roadmap when evidence changes scope or estimates.
- A phase is complete only when its exit criteria are met, tests pass,
  documentation is updated, and known limitations are recorded.
- Do not mark work complete solely because code has been merged.
- Prefer small, independently verifiable releases over one large architectural
  rewrite.

## How to Contribute

- **Report Bugs:** Open an issue at
  [GitHub Issues](https://github.com/eshanized/M31A/issues/new?template=bug_report.yml).
- **Contribute Code:** See [CONTRIBUTING.md](CONTRIBUTING.md).
- **Discuss Direction:** Open a discussion or issue with the problem, use case,
  evidence, and proposed scope.

M31A's long-term goal is straightforward: help developers make complex software
changes with a deeper understanding of the system, controlled autonomous
execution, and evidence they can trust.
