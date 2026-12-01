export interface SpecialistContract {
  name: string;
  expertise: string;
  allowedMutations: 'none' | 'workspace' | 'external' | 'task-scoped';
  allowedTools: readonly string[];
  interaction: 'interactive' | 'non-interactive';
  completion: 'structured-output' | 'text' | 'tool';
  failureProtocol: 'return-blocker' | 'complete-task-failure';
  evidenceRequirements: readonly string[];
}

export function renderSpecialistInterface(): string {
  return `
# Specialist Inheritance Interface

Specialist instructions may add domain expertise, inputs, outputs, and termination behavior,
but they must inherit the Core Agent Contract and remain bounded by runtime tool, mutation,
approval, filesystem, sandbox, and non-interactive constraints.

A specialist must define allowed mutations and tools; those capabilities do not expand through
prompt wording. Specialist completion and failure states must be explicit and evidence-based.
`.trim();
}
