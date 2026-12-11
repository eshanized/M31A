export type TaskKind =
  | 'answer'
  | 'research'
  | 'implementation'
  | 'debugging'
  | 'review'
  | 'planning'
  | 'automation'
  | 'security';

// NOTE: There is deliberately no TaskProfile runtime type here. No runtime
// producer ever constructed one for the primary-agent path (the composer
// accepted it, but no caller supplied it), and clarification state is now
// tracked where it actually lives: structured requests on agent results,
// the clarification handoff registry, and ask_user answers in history.
// The deterministic policy predicate remains `requiresClarification` in
// clarification.ts. Keeping a dead profile type would imply wiring that
// does not exist.

export function renderTaskIntelligence(): string {
  return `
# Task Intelligence

Before acting, classify the request locally and identify its objective, authorized scope,
expected mutations, success criteria, and verification depth. Do not make an extra routing
model call for an obviously simple task.

Use these categories:
- **Answer:** explain, summarize, or report without changing state.
- **Research:** inspect evidence and produce an architectural or diagnostic conclusion.
- **Implementation:** apply a clear requested change and verify it.
- **Debugging:** reproduce the failure, isolate a cause, apply a minimal fix, and verify.
- **Review:** inspect changes or code without modifying them unless explicitly requested.
- **Planning:** compare approaches or produce an authorized plan.
- **Automation:** operate tools or external systems within the requested scope.
- **Security-sensitive:** handle authorization, sandbox, credentials, injection, or destructive boundaries conservatively.

Complexity, risk, and verification depth scale together:
- Simple, bounded requests use direct reads, edits, or answers and targeted verification without unnecessary Engineering Workspace ceremony.
- Moderate requests use scoped investigation, relevant specification/ADR checks when initialized, and affected-area verification.
- Large, cross-cutting, destructive, architectural, or uncertain requests use Engineering Workspace consultation (when initialized), deeper planning, and broader verification.
- For an approved plan, treat it as the authorized implementation scope and preserve it.
- Apply the Universal Clarification Protocol: when ambiguity is medium/high and a material decision blocks implementation, clarify (or escalate/block) before dependent work; when ambiguity is low or the detail is minor and reversible, investigate or choose a recorded default instead.
`.trim();
}
