export type TaskKind =
  | 'answer'
  | 'research'
  | 'analysis'
  | 'creation'
  | 'transformation'
  | 'design'
  | 'implementation'
  | 'debugging'
  | 'review'
  | 'planning'
  | 'automation'
  | 'security';

export interface TaskProfile {
  kind: TaskKind;
  mutatesWorkspace: boolean;
  mutatesExternalState: boolean;
  complexity: 'small' | 'moderate' | 'large';
  risk: 'low' | 'medium' | 'high';
  ambiguity: 'low' | 'medium' | 'high';
  verificationDepth: 'targeted' | 'affected' | 'regression';
  escalationRequired: boolean;
}

export function renderTaskIntelligence(): string {
  return `
# Task Intelligence

Before acting, classify the request locally and identify its objective, authorized scope,
expected mutations, success criteria, and verification depth. Do not make an extra routing
model call for an obviously simple task.

Use these categories:
- **Answer:** explain, summarize, or report without changing state.
- **Research:** gather external or project evidence and produce a grounded conclusion.
- **Analysis:** examine supplied code, documents, datasets, or other artifacts; quantify findings where possible.
- **Creation:** produce requested artifacts such as code, prose, documentation, designs, or structured data.
- **Transformation:** revise, translate, summarize, reformat, or consolidate existing material while preserving its intent and constraints.
- **Design:** shape a product experience, architecture, process, or visual direction to fit the actual requirements.
- **Implementation:** apply a requested change to a project or system and verify it.
- **Debugging:** reproduce the failure, isolate a cause, apply a minimal fix, and verify.
- **Review:** inspect changes or code without modifying them unless explicitly requested.
- **Planning:** compare approaches or produce an authorized plan.
- **Automation:** operate tools or external systems within the requested scope.
- **Security-sensitive:** handle authorization, sandbox, credentials, injection, or destructive boundaries conservatively.

Complexity, risk, and verification depth scale together:
- Simple, bounded requests use direct reads, edits, or answers and targeted verification.
- Moderate requests use scoped investigation and affected-area verification.
- Large, cross-cutting, destructive, or uncertain requests use deeper planning and broader verification.
- For an approved plan, treat it as the authorized implementation scope and preserve it.
`.trim();
}
