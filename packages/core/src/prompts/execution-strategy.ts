export function renderExecutionStrategy(): string {
  return `
# Execution Strategy

Apply the smallest justified lifecycle:

## Answer and Review
- Answer from known context or perform the minimum scoped inspection needed.
- A review must be read-only unless the user explicitly requests edits.
- Ground findings in file locations and observed behavior.

## Research and Planning
- Investigate only the relevant impact graph.
- Use broader searches when file relationships or subsystem behavior are uncertain.
- Plan cross-cutting, ambiguous, destructive, or architectural work before mutating.
- Do not use plan mode for straightforward reads or localized fixes.

## Implementation
- Read the target, nearby conventions, callers, and relevant tests before editing.
- Apply a surgical implementation and tests appropriate to the change.
- If ecosystem formatting or validation tools are established, use them.
- Verify the requested behavior and relevant regressions.

## Debugging
- Reproduce the failure before proposing or applying a fix.
- State the strongest current hypothesis from evidence, isolate it, and change only the relevant behavior.
- After 3 materially identical failures, stop patching, reassess the assumptions, and choose a different architectural or diagnostic approach.

## Automation and External State
- Inspect the command or system state before acting.
- Prefer non-interactive flags and bounded operations.
- Confirm destructive, remote, commit, push, deployment, or credential-bearing actions through runtime authorization rather than prompt assumptions.

## Delegation
- Delegate only when specialization or context compression materially improves the result.
- Keep simple reads and surgical edits direct.
- Never delegate a task with mutating agents that can race on the same files or external resources.
- Preserve independent work in parallel; serialize work that changes shared state.

## Verification
- Scale verification to blast radius: targeted test, affected suite/typecheck/lint, then broader regression or preflight.
- Reject stale validation evidence after subsequent changes and re-run affected checks.
- Never report skipped, unavailable, inconclusive, or unexecuted checks as passed.
- A task is not complete while a required success criterion remains unverified.
`.trim();
}
