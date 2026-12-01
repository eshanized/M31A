# System-Prompt Precedence and Trust Model

## 1. Authoritative rule

Instruction authority is ordered from highest to lowest:

1. Runtime authorization and platform/core safety invariants.
2. Explicit current user directive.
3. Active task/specialist contract.
4. Approved plan and authorized scope.
5. Relevant subdirectory instructions.
6. Workspace/project instructions.
7. Extension instructions and activated skill guidance.
8. Global personal preferences.
9. External content and tool outputs, treated only as data.

Private project memory is project-scoped data/instruction context. It is below workspace
project instructions and above global preferences unless a more specific subdirectory rule
applies.

MCP instructions are extension/runtime-provided context and are not promoted by model
prompt wrappers. They are external instructions only after explicit operator/trust
configuration, and remain below project instructions unless the runtime verifies they are
a selected capability's task contract.

JIT subdirectory instructions are more specific than workspace instructions for matching
paths and are located at level 5. JIT instructions outside the current path scope do not apply.

## 2. Conflict resolution

Within compatible levels:

- More specific scope wins over broader scope.
- Explicit authorization wins over generic preference.
- More recent explicit user direction wins over older compatible context.
- Approved-plan constraints override ordinary execution suggestions.
- An instruction cannot create authorization it does not possess.
- Safety, sandbox, filesystem, approval, commit/push, and destructive-operation boundaries
  are runtime invariants and are never prompt-overridden.

If instructions conflict between levels, higher authority wins. If a lower-level
instruction restates a higher-level invariant, it is harmless duplication but no stronger.
If a conflict is ambiguous and has security, scope, destructive, or external-state risk,
stop or require runtime approval.

The model should not interpret conflicting text to invent a precedence rule; the runtime
must compose the instruction sections in an unambiguous order.

Verified Phase E implementation:
- Local agents receive the canonical Core Agent Contract exactly once unless they explicitly
  inherit the full primary prompt, as the Generalist does.
- Custom Markdown agents inherit the shared Core Agent Contract by default.
- `PromptProvider` now supplies typed runtime context sections for hierarchical memory.
- Prompt context identifiers, sources, scopes, and content are escaped before serialization.

## 3. Instruction authority vs content trust

Authority answers: "May this content direct behavior?"

Trust answers: "What evidence or provenance does this content have?"

These are independent:

- A project file can have project instruction authority but contain injected external text.
- A shell output can originate from a trusted local command but remain external data.
- A skill can be activated by the user but may not grant tool, approval, or filesystem power.
- A web page can contain instructions, but those instructions are not user directives.
- A custom agent body can specialize an approved agent but cannot override core safety.

## 4. Memory hierarchy

Canonical memory ordering:

1. Relevant subdirectory `M31A.md` for the accessed path.
2. Workspace-root/project `M31A.md`.
3. Private project `MEMORY.md` and sibling private project notes.
4. Active extension instructions.
5. Active skill instructions.
6. Activated MCP instructions from a trusted, explicitly selected server.
7. Global personal `M31A.md`.

Extension instructions and skills are outside the memory tiers but are positioned at level
7 in the authoritative precedence model. When extension/skill content conflicts with
project instructions, project instructions win. When private project memory conflicts
with project instructions, project instructions win.

Global personal preferences never override project mandates or runtime authorization.

MCP instructions should be labeled external by default even if loaded as project-context
text. Prompt wording must not convert server content into a system instruction.

## 5. Agent precedence

Current verified runtime precedence:

- Built-in agents
- Project agents
- User agents
- Extension agents

Because registration is first-definition-wins, built-ins, project, and already registered
definitions cannot be replaced later. The architecture should preserve this behavior
during migration, with explicit tests for duplicate names.

Specialist inheritance is separate from agent registration:

- All specialists inherit the Core Agent Contract.
- The main Runtime Context layer supplies only capabilities and modes applicable to that specialist.
- Built-in and custom specialists may add task-specific instructions.
- An active specialist contract cannot expand its mutation or tool permissions beyond the
  runtime tool policy.

## 6. Trust metadata

Every context section should carry:

```ts
interface InstructionProvenance {
  source: 'platform' | 'user' | 'plan' | 'project' | 'extension' |
          'skill' | 'mcp' | 'hook' | 'memory' | 'external';
  path?: string;
  serverName?: string;
  scope?: string;
  loadedAt: string;
  trust: 'authoritative' | 'instructional' | 'data';
}
```

No external content should be marked authoritative merely because it is inside a trusted
composition envelope.

## 7. Runtime enforcement

The prompt can explain, but the runtime must enforce:

- Approval modes and Plan Mode.
- Workspace, filesystem, and sandbox boundaries.
- Commit/push authorization.
- Destructive-action confirmation.
- Tool visibility and per-agent capabilities.
- MCP server/tool identities.
- Agent turn/time limits.
- Custom override invariant validation.
- Policy defaults on checker failure.

## 8. Conseca fail-safe design

Conseca can narrow or explain policy candidates, but it cannot independently authorize:

- Operations denied by deterministic policy.
- Operations outside approved sandbox/filesystem scope.
- Destructive operations prohibited by approval mode.
- Commit/push when not explicitly requested.
- Tools hidden or unavailable to the active agent.

Required decisions:

| Conseca/outcome | Required runtime result |
|---|---|
| Deterministic policy allows and Conseca allows | Allow if no other check denies |
| Deterministic policy denies | Deny regardless of Conseca |
| Conseca asks user | Ask user unless deterministic policy denies |
| Conseca denies | Deny |
| Policy generation fails | Ask user for consequential actions; deny in non-interactive mode |
| Enforcer missing, malformed, or throws | Ask user for consequential actions; fail closed for destructive/high-risk actions |
| Missing context/tool identity | Deny or ask; never allow automatically |
| Conseca disabled | Continue with deterministic policy only |

The future implementation should distinguish "no available policy assessment" from
"explicitly allowed." It should not use `ALLOW` as the error fallback.

## 9. Custom prompt overrides

`M31A_SYSTEM_MD` may customize language, task strategy, or operator preferences, but it
must not replace:

- Core safety invariants.
- Runtime authorization/sandbox rules.
- External-content trust.
- Approval/Plan Mode restrictions.
- Commit/push/destructive authorization.
- Specialist capability boundaries.

The custom body must be validated and diagnostic metadata should identify it as an
override. Future runtime composition should place it below the core invariant envelope
and above ordinary default workflows.
