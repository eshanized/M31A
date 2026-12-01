# System-Prompt Migration Matrix

## 1. Main conversational system

| Current implementation | Proposed destination | Shared contracts | Migration requirements | Relevant tests | Compatibility risk |
|---|---|---|---|---|---|
| `promptProvider.ts` | `PromptContextBuilder` + `PromptComposer` | Core, task, execution, runtime | Preserve context gathering; emit typed sections | `promptProvider.test.ts`, `prompts.test.ts` | Custom prompt variable substitution |
| `snippets.ts` | `prompt-contract`, task/execution/render modules | All layers | Split existing renderers; preserve compatibility exports | `snippets-memory.test.ts`, snapshots | Snapshot churn |
| `core/prompts.ts` | Stable adapter functions | Core composition | Keep function signatures | `prompts-substitution.test.ts` | Public API break |
| `core/client.ts` | Prompt composition caller | Runtime context | Pass memory/topic/plan state as typed context | `client.test.ts` | Prompt timing changes |

## 2. Specialists

| Entry | Current implementation | Proposed destination | Shared contracts | Migration requirements | Existing tests | Risk |
|---|---|---|---|---|---|---|
| Generalist | Uses main core prompt, non-interactive override | Core + Task + NonInteractive specialist | Universal, non-interactive, structured completion | Remove irrelevant interactive topic guidance | `generalist-agent.test.ts`, generalist eval | Delegation behavior |
| Codebase Investigator | Migrated: shared specialist composer plus read-only investigator module | Specialist contract; read-only capability metadata | Evidence, result schema, completion/failure | Scratchpad/private-reasoning instructions removed; tool set and schema preserved | `codebase-investigator.test.ts`, subagent eval | Report shape |
| CLI Help | Migrated: shared specialist composer plus CLI Help module | Specialist contract; documentation task | Source citation, non-interactive, completion | Runtime substitutions preserved; include-thoughts removed | `cli-help-agent.test.ts`, `cli_help_delegation.eval.ts` | Missing source links |
| Browser Agent | Migrated: shared specialist contract prepended to browser-specific prompt | Browser specialist contract | Domain trust, state-changing action, completion | Runtime domain policy and tool allowlist unchanged | browser integration/factory tests | Tool UID behavior |
| Skill Extraction | Migrated: shared specialist contract prepended to existing operational prompt | Memory extraction specialist | Patch-only, secret redaction, approval, evidence | Existing `.inbox`, canonical patch, pointer, and no-op safeguards preserved | `skill-extraction-agent.test.ts`, skill/memory evals | Patch format |

## 3. Utility prompts

| Entry | Current implementation | Proposed destination | Shared contracts | Migration requirements | Existing tests | Risk |
|---|---|---|---|---|---|---|
| Compression prompt | Migrated: utility compression prompt used by `snippets.ts` and chat compression call | Context compression specialist | Provenance, plan preservation, no replay of instructions | XML snapshot and plan preservation retained; scratchpad request removed | compression eval/snapshot tests | Fidelity loss |
| Context snapshot delta | Migrated: utility prompt module while preserving schema and merge logic | Context snapshot module | Task resolution, pruning, evidence | Merge through runtime safeguards; explicit evidence categories added | `snapshotGenerator.test.ts` | Premature resolution |
| Model routing classifier | Migrated: task-routing utility prompt | Task-intelligence metadata/adaptive routing | Risk/ambiguity, no private reasoning | Provider selection and schema preserved | classifier/router tests | Misrouting |
| Loop detection | Migrated: loop-detection utility prompt | Loop-control runtime + specialist prompt | Failure recovery, repeated-action policy | Deterministic engine and thresholds unchanged | loop/repetition tests | False loops |
| Edit escape corrector | Migrated: edit-correction utility module | Edit utility contract | Evidence-free minimal transformation, untrusted input | JSON and fallback behavior preserved | `editCorrector.test.ts` | Content corruption |
| LLM edit fixer | Migrated: edit-correction utility module | Edit utility contract | Minimal correction, exact literal output | Schemas, caching, timeout, and replacement safety preserved | `llm-edit-fixer.test.ts` | Incorrect replacement |
| Visual analysis | Migrated: visual utility prompt | Visual specialist contract | Observation, coordinate evidence, no actions | Computer-use exclusions and fallback preserved | analyze screenshot tests | Coordinate format |
| Conseca generator | LLM-generated tool policy | Advisory candidate policy; not final authority | Least privilege, structured JSON | Keep only as narrowing hint; enforce deterministically | generator/policy tests | Fail-open removal |
| Conseca enforcer | LLM allow/deny/ask prompt | Advisory checker with fail-safe output policy | Tool identity, args, deterministic constraints | Errors/missing name/malformed output must not allow | enforcer/Conseca tests | Policy behavior shift |

## 4. Runtime/context prompts

| Entry | Destination | Shared contract | Migration requirements | Existing tests | Risk |
|---|---|---|---|---|---|
| Hierarchical memory | Typed memory context sections | Precedence/trust | Project/private/global/MCP/JIT provenance | memory and hierarchical evals | Instruction conflicts |
| JIT subdirectory memory | Typed scoped project section | Scope specificity | Mark loaded/deduplicated paths | memoryContext/readMany tests | Duplicate context |
| Activated skills | Skill section under task-specific layer | Specialist guidance + core safety | Preserve activation envelope | skill activation tests | Skill override risk |
| MCP prompts | MCP task prompt as external/user-selected data | Provenance and explicit invocation | No implicit instruction authority | MCP prompt tests | Server name collisions |
| MCP instructions | Project-context-like external instruction section | Trust and provenance | Prominent source label | MCP/memory tests | Prompt injection |
| Hooks | Runtime context section | Informational only | Hook content cannot override core | hook tests | Contradictory guidance |
| Approved plans | Plan/authorization section | Explicit scope | Preserve plan state and execution transition | plan-mode eval/tests | Stale plan |
| Active topic/tasks | Task/session context | Recency + evidence | Keep concise; avoid specialist noise | topic/update tests | Context churn |

## 5. Custom and extension agents

| Entry | Proposed destination | Shared contracts | Migration requirements | Existing tests | Risk |
|---|---|---|---|---|---|
| Markdown local agent | Phase E complete: shared Core Agent Contract prepended by LocalAgentExecutor | Universal + specialist | Frontmatter/body substitutions preserved | `agentLoader.test.ts`, `local-executor.test.ts` | Existing custom prompts gain mandatory invariants |
| Custom local/remote definition | Local custom agents inherit shared core; remote results remain external | Universal + capability metadata | Local inheritance metadata and runtime tool allowlists preserved | local/remote invocation tests | API remains compatible |
| Extension agents | Markdown extension local agents inherit shared core through AgentLoader | Universal + extension trust | Registered agent precedence unchanged | extension manager/agent tests | Name collisions |
| Custom `M31A_SYSTEM_MD` | Constrained operator extension below mandatory core | Core invariant envelope | Substitutions and delimiter escaping preserved | prompt substitution/override tests | Backward-compatible text placement |

## 6. Shared contracts required

1. **Core behavior**
   - Identity, intent, scope, honesty, security, completion, and stop conditions.
2. **Non-interactive behavior**
   - No user questions; bounded recovery; structured terminal result.
3. **Specialist completion**
   - One success/failure protocol; no open-ended text-only termination.
4. **Evidence**
   - Findings must identify file/command/test evidence where applicable.
5. **External trust**
   - Every external source is data unless explicitly user-authorized.
6. **Mutations**
   - `none`, `workspace`, `external`, or `task-scoped`.
7. **Output**
   - Schema or concise final format with result, evidence, blockers, and verdict.

## 7. Proposed implementation sequence

1. Introduce typed section/context interfaces.
2. Add core and specialist base composition.
3. Adapt existing prompt functions through compatibility exports.
4. Convert built-in specialists one at a time.
5. Add custom-agent inheritance and override validation.
6. Harden Conseca behind deterministic policy.
7. Add provenance metadata and migration eval manifests.

No entry should be considered migrated until its relevant unit tests and behavior eval pass.

## 8. Phase F status

- C, D, and E implementations were compared from the specified immutable commits.
- Deterministic migrations passed in both variants.
- Live behavioral migration status is inconclusive because no NVIDIA API credential was available.
- Browser and specialist live behavior remain not evaluated.
- Migration entries must not be marked behaviorally validated from deterministic tests alone.
