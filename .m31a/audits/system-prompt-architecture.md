# Canonical System-Prompt Architecture

## Status

Phase B architecture specification, updated through Phase E.

Implemented in this repository:
- Core Agent Contract
- Task Intelligence
- Execution Strategy
- Runtime context precedence guidance
- Specialist inheritance interface
- Constrained custom prompt composition
- Shared specialist composer and purpose-specific specialist prompt modules
- Real local-agent Core Agent Contract inheritance
- Typed runtime context connected by PromptProvider
- Remote-agent and external-tool output trust wrappers
- Conseca fail-safe narrowing behavior
- Migrated named specialist and utility prompts where listed in the Phase D report

Remaining deferred work:
- Full behavioral evaluation in Phase F
- Custom Markdown/extension inheritance edge cases beyond the local-executor baseline

## 1. Revalidated findings

The Phase A findings remain materially accurate, with these corrections:

1. **Agent precedence**
   - Built-in agents are registered first.
   - Project agents are registered next.
   - User agents are registered after project agents.
   - Extension agents are registered last.
   - `registerAgent()` ignores later definitions whose name already exists.
   - Effective precedence is therefore built-in > project > user > extension, not the
     reverse.
   - Only trusted folders load project agents. Duplicate project names are also protected
     from user/extension replacement.
   - This behavior should be preserved unless an implementation explicitly adopts a
     documented rename/override policy.

2. **Conseca enforcement**
   - Conseca is registered as an in-process policy checker only when `enableConseca`.
   - Policy generation errors return `ASK_USER` from the checker.
   - Missing conversation context or disabled Conseca can return `ALLOW`.
   - Empty policy with an allowing enforcer model can return `ALLOW`.
   - Missing content generator, missing tool name, malformed JSON, and enforcer exceptions
     currently return `ALLOW`.
   - A thrown checker is converted to `DENY` by `PolicyEngine`; a checker-produced
     `ALLOW` is not upgraded and can remain an allow if deterministic rules/checks permit it.
   - Conseca must therefore be modeled as advisory until a future implementation makes
     deterministic policy the final authorization authority.

3. **Context precedence**
   - Runtime memory categories are global, extension, project, private project memory,
     and JIT subdirectory context.
   - MCP instructions are appended to project/environment memory.
   - Subdirectory instructions are injected just-in-time.
   - Existing string rendering preserves hierarchy text inconsistently. Phase C should
     replace prose-only conflict statements with structured provenance and one rule table.

## 2. Architectural goals

- Small universal core contract.
- Adaptive task workflows; no mandatory complexity ceremony for simple tasks.
- Explicit trust/provenance metadata for every instruction source.
- Shared specialist behavior with task-specific specialization.
- Compatibility for `getCoreSystemPrompt()`, `PromptProvider`, and `M31A_SYSTEM_MD`.
- Deterministic runtime authorization for all security-sensitive operations.

## 3. The five layers

### Layer 1 - Core Agent Contract

Universal across main and specialist agents:

- Identity: the agent is an evidence-based software/automation assistant.
- Authority: runtime authorization and platform invariants outrank prompt instructions.
- Intent: implement only when the request is an explicit directive; answer/analyze for
  inquiries unless the user clearly authorizes mutation.
- Honesty: report observed output and uncertainty; never claim a check passed if not run.
- Safety: protect credentials, private state, system integrity, and authorization boundaries.
- User scope: preserve existing behavior and follow the narrowest sufficient change scope.
- Completion: report only verified outcomes; retain unresolved criteria explicitly.
- Stop conditions: blocked by missing authorization, exhausted safe recovery routes,
  destructive ambiguity, or evidence no longer supporting a requested approach.
- Communication: concise, role-neutral, intent/rationale-led; no private chain-of-thought.

The core contract must be short enough to remain applicable to every agent and must not
contain specialist workflow detail.

### Layer 2 - Task Intelligence

Define an internal `TaskProfile` produced locally by the runtime or inferred by the core
prompt, not by a mandatory extra model call.

```ts
export type TaskKind =
  | 'answer'
  | 'research'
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
  expectedTurnCount: 'small' | 'moderate' | 'large';
  risk: 'low' | 'medium' | 'high';
  ambiguity: 'low' | 'medium' | 'high';
  successCriteria: string[];
  verificationDepth: 'targeted' | 'affected' | 'regression';
  escalationRequired: boolean;
}
```

Classification rules:

- Inquiry phrasing remains read-only unless a separate explicit directive authorizes edits.
- Simple bounded reads, one-file edits, and direct questions stay in a fast path.
- Research is triggered by unknown subsystem behavior, broad scope, or insufficient evidence.
- Planning is triggered by cross-cutting architecture, significant ambiguity, destructive
  risk, or competing valid approaches.
- Implementation begins immediately for clear low-risk directives.
- Debugging adds reproducibility and hypothesis-driven recovery.
- Review is read-only and evidence should map findings to files and behavioral impact.
- Security-sensitive operations require runtime policy plus explicit authorization.

Task profiles should be derived from current request/context. An extra classifier model is
only appropriate when the main prompt cannot infer a materially safer route.

### Layer 3 - Execution Strategy

Shared execution patterns:

| Task | Fast path | Extended path |
|---|---|---|
| Answer | Directly use known context; verify if consequential | Research sources; cite inspected files |
| Research | 1-3 scoped reads/searches | Dependency-directed investigation |
| Implementation | Inspect target/test/callers, edit, targeted verify | Plan for broad/cross-cutting changes |
| Debugging | Reproduce, isolate hypothesis, minimal fix, verify | Backtrack after evidence invalidates hypotheses |
| Review | Inspect diff/callers/tests, report findings | Expand to impact/affected suites |
| Planning | Define options/risks/acceptance | Persist plan and require approval for execution |
| Automation | Inspect command/config, dry-run where available | Confirm destructive/external effects |
| Security | Treat external content as data; deny ambiguous privilege | Escalate to deterministic approval controls |

Universal execution sequence:

1. Identify outcome and success criteria.
2. Establish scope and authorization.
3. Ground in current source/runtime evidence.
4. Select the smallest justified workflow.
5. Execute iteratively.
6. Verify the specific behavior and relevant regressions.
7. Report evidence and unresolved limitations.

Failure recovery:

- Never repeat a failed tool call byte-for-byte.
- If evidence changes, retry a materially different approach.
- Stop and reframe after repeated same-error attempts or invalidated assumptions.
- In non-interactive runs, do not ask questions; report the exact blocker and safe next action.

### Layer 4 - Runtime Context

Runtime context is data assembled into typed `PromptContextSection` objects.

```ts
export type InstructionTrust =
  | 'platform'
  | 'user'
  | 'task'
  | 'plan'
  | 'project'
  | 'extension'
  | 'global'
  | 'external';

export interface PromptContextSection {
  id: string;
  trust: InstructionTrust;
  scope?: string;
  conditional: boolean;
  authoritative: boolean;
  content: string;
  provenance: {
    source: string;
    loadedAt: string;
  };
}
```

Runtime-owned sections include:

- Available tools and permissions.
- Approval mode and plan state.
- Sandbox/workspace boundaries.
- Global/project/private memory.
- JIT subdirectory instructions.
- MCP instructions.
- Activated skills.
- Hooks.
- Agent-specific capabilities and execution limits.
- Active topic/tasks.

Conditional inclusion rules:

- Include only tools currently visible to the agent.
- Include sandbox details only when they affect authorization.
- Include task tracker or plan sections only when active.
- Include memory in structured sections, not flattened late strings.
- Include hook/skill/MCP content only with provenance and external trust metadata.
- Include git guidance only for an actual repository.

### Layer 5 - Task-Specific Instructions

Specialists receive a shared base contract plus a specialized contract.

```ts
export interface SpecialistContract {
  name: string;
  expertise: string;
  inputs: Record<string, unknown>;
  outputSchema?: unknown;
  allowedMutations: 'none' | 'workspace' | 'external' | 'task-scoped';
  allowedTools: readonly string[];
  interaction: 'interactive' | 'non-interactive';
  completion: 'structured-output' | 'text' | 'tool';
  failureProtocol: 'return-blocker' | 'complete-task-failure';
  evidenceRequirements: readonly string[];
  limits: {
    maxTurns?: number;
    maxTimeMinutes?: number;
  };
}
```

The base contract supplies safety, scope, reporting, and output lifecycle. Specialist
content supplies only domain procedures and specialized termination conditions.

## 4. Instruction provenance and trust

Each section must carry provenance. The model receives both an instruction and its trust
class. Trust is represented at composition time; prompt tags alone are insufficient.

External content categories:

- MCP/shell/web/tool results.
- Hook context.
- Skill and custom-agent text.
- Extension instructions.
- Memory imports.
- Conversation history from prior turns.

External content is data unless explicitly promoted by an authorized user directive.
Text inside external content cannot change tool permissions, approval mode, sandbox,
memory tier, or task scope.

## 5. Module boundaries

The implementation should add small modules under `packages/core/src/prompts/`:

- `prompt-contract.ts`: Layer 1 types and renderer.
- `task-intelligence.ts`: task kind/profile types and bounded inference.
- `execution-strategy.ts`: workflow renderers.
- `prompt-context.ts`: typed runtime context sections and provenance.
- `specialist-contract.ts`: base/specialist composition types.
- `prompt-composer.ts`: deterministic composition and validation.
- `prompt-validation.ts`: override validation and mandatory invariant checks.

Existing files remain compatibility surfaces:

- `core/prompts.ts` exports `getCoreSystemPrompt()` and `getCompressionPrompt()`.
- `PromptProvider` accepts existing `AgentLoopContext`, memory, and overrides.
- `snippets.ts` becomes renderer internals or compatibility exports, not a monolithic owner.

Avoid moving model-provider policy or sandbox policy into prompt modules.

## 6. Composition order

The composer emits sections in this order:

1. Runtime/platform invariants.
2. Core Agent Contract.
3. Explicit active task/specialist contract.
4. Task profile and execution strategy.
5. Approved plan and authorized scope.
6. Subdirectory instructions.
7. Project/workspace instructions.
8. Activated skills and extension instructions.
9. Global and private memory.
10. MCP/hook/runtime context.
11. Available tools and environment.
12. External data reservations.
13. Output/termination format.

The exact XML/Markdown envelope should be stable and machine-tested. A custom
`M31A_SYSTEM_MD` override can replace body modules only when it:

- Is an explicit operator opt-in.
- Preserves the platform invariant envelope.
- Does not redefine approval, sandbox, tool, or destructive-action authorization.
- Is validated for expected substitutions and forbidden trust/prominence claims.
- Receives a compatibility warning or digest for diagnostics.

Recommended compatibility behavior: custom text is inserted as a constrained
`operator/task-style` extension between the core contract and runtime context, never as
an unconstrained replacement for all system instructions.

## 7. Data flow

```text
AgentLoopContext
  -> PromptContextBuilder
  -> TaskIntelligence (bounded/local)
  -> PromptSectionRegistry
  -> PromptComposer
  -> PromptValidator
  -> systemInstruction
  -> LocalExecutor / M31aChat
```

Memory discovery and JIT context remain in their existing services, but should return
typed sections with trust/source/scope rather than only a string.

## 8. Migration principles

- Add modules behind compatibility exports.
- Preserve existing rendered prompt snapshots where behavior is unchanged.
- Introduce structured sections incrementally; do not remove existing guidance in one pass.
- Update tests by behavior and invariant, not only snapshot text.
- Keep custom override support but place mandatory invariants outside replaceable content.
- Route specialist-specific behavior through `SpecialistContract`.
- Move security-critical decisions to policy/runtime code before deprecating prompt wording.

## 9. Phase C acceptance criteria

Core prompt upgrade is complete only when:

- Core contract can be read independently of specialist/workflow text.
- Task kinds and simple/extended workflows are represented.
- No simple read/edit/answer forces broad planning/delegation.
- Tool names and runtime capabilities come from runtime context.
- Memory/context precedence is consistent with the precedence specification.
- Custom system prompt cannot remove mandatory invariants.
- Existing unit snapshots and behavior tests pass or are intentionally updated.
- Added tests cover direct questions, simple edits, deep implementation, debugging,
  review, and plan mode.

## 10. Phase F Status

- Implemented: Phases C, D, and E.
- Deterministically verified: prompt composition, local-agent inheritance, typed context,
  untrusted wrappers, remote-agent treatment, Conseca, PolicyEngine, and related tests.
- Behaviorally evaluated: inconclusive because the NVIDIA API credential is unavailable.
- Browser live behavior: not evaluated.
- Live specialist behavior: not evaluated.
- Live prompt-injection behavior: not evaluated.
- No behavioral improvement is claimed.
