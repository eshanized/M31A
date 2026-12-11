export type TaskKind =
  | 'answer'
  | 'research'
  | 'implementation'
  | 'debugging'
  | 'review'
  | 'planning'
  | 'automation'
  | 'security';

import {
  requiresClarification,
  type ClarificationImpact,
  type ClarificationStatus,
} from './clarification.js';

export interface TaskProfile {
  kind: TaskKind;
  mutatesWorkspace: boolean;
  mutatesExternalState: boolean;
  complexity: 'small' | 'moderate' | 'large';
  risk: 'low' | 'medium' | 'high';
  ambiguity: 'low' | 'medium' | 'high';
  verificationDepth: 'targeted' | 'affected' | 'regression';
  escalationRequired: boolean;
  /**
   * Unresolved material decision, when one is known. This is the runtime
   * representation the Universal Clarification Protocol consumes; omit it
   * for tasks with no known material ambiguity.
   */
  clarification?: {
    /** The precise decision that remains unresolved. */
    materialDecision?: string;
    impact?: ClarificationImpact;
    reversible?: boolean;
    blocksImplementation?: boolean;
    status?: ClarificationStatus;
  };
}

/**
 * Whether this profile still needs user clarification before dependent
 * implementation. Answered/already-handled decisions never require asking
 * again; low-impact reversible details never do.
 */
export function deriveClarificationRequirement(profile: TaskProfile): {
  required: boolean;
  reason: string;
} {
  const c = profile.clarification;
  if (!c) return { required: false, reason: 'no material decision recorded' };
  if (c.status === 'answered') {
    return { required: false, reason: 'clarification already answered' };
  }
  if (c.status === 'not-needed') {
    return { required: false, reason: 'clarification marked not-needed' };
  }
  const required = requiresClarification({
    ambiguity: profile.ambiguity,
    impact: c.impact,
    reversible: c.reversible,
    blocksImplementation: c.blocksImplementation,
    status: c.status,
  });
  return {
    required,
    reason: required
      ? 'material decision blocks implementation and is not resolvable from repository evidence'
      : 'no blocking material decision (investigate or use a reversible default)',
  };
}

export function renderTaskIntelligence(profile?: TaskProfile): string {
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
- Apply the Universal Clarification Protocol: when ambiguity is medium/high and a material decision blocks implementation, clarify (or escalate/block) before dependent work; when ambiguity is low or the detail is minor and reversible, investigate or choose a recorded default instead.${renderClarificationRequirement(profile)}
`.trim();
}

function renderClarificationRequirement(profile?: TaskProfile): string {
  if (!profile?.clarification) return '';
  const { required, reason } = deriveClarificationRequirement(profile);
  const decision = profile.clarification.materialDecision
    ? ` Decision: ${profile.clarification.materialDecision}.`
    : '';
  const status = profile.clarification.status
    ? ` Status: ${profile.clarification.status}.`
    : '';
  return `\n- Active task clarification assessment: ${required ? 'REQUIRED before dependent implementation' : 'not required'} (${reason}).${decision}${status}`;
}
