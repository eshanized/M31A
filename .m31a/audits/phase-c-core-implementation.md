# Phase C Core Prompt Implementation

## Status

Phase C implementation is complete for the primary conversational agent.
No specialist or utility prompt migration was performed.

## Work Completed

### Modules

- `packages/core/src/prompts/prompt-contract.ts`
  - Defines the concise universal Core Agent Contract.
- `packages/core/src/prompts/task-intelligence.ts`
  - Defines task categories and adaptive complexity/risk/verification guidance.
- `packages/core/src/prompts/execution-strategy.ts`
  - Defines answer/review, research/planning, implementation, debugging,
    automation, delegation, and verification workflows.
- `packages/core/src/prompts/prompt-context.ts`
  - Defines typed runtime context and source/trust metadata structures.
- `packages/core/src/prompts/specialist-contract.ts`
  - Provides a future specialist inheritance interface without migrating specialists.
- `packages/core/src/prompts/prompt-composer.ts`
  - Deterministically composes the primary prompt from architectural layers.
- `packages/core/src/prompts/prompt-validation.ts`
  - Validates custom prompt overrides and places them outside mandatory invariants.

### Integration

- `packages/core/src/prompts/snippets.ts`
  - `getCoreSystemPrompt()` now prepends the modular contract, task intelligence,
    execution strategy, precedence guidance, and specialist interface before the
    existing runtime-compatible legacy sections.
  - Hierarchical memory guidance now explicitly resolves subdirectory, project,
    private memory, extension/skill, and global precedence.
- `packages/core/src/prompts/promptProvider.ts`
  - Standard composition now uses the same option set for the default and custom
    prompt paths.
  - `M31A_SYSTEM_MD` custom text is inserted as an operator extension after the
    mandatory composed prompt instead of replacing the complete prompt.
  - Existing substitutions, missing-file behavior, tilde expansion, and
    `M31A_WRITE_SYSTEM_MD` behavior remain supported.
- `packages/core/src/core/prompts.test.ts`
  - Prompt snapshots were updated for the intentional five-layer prefix.
- `packages/core/src/core/prompts-substitution.test.ts`
  - Assertions now preserve legacy custom prompt patterns while still verifying
    mandatory composition.
- `packages/core/src/prompts/prompt-architecture.test.ts`
  - Adds invariant tests for all five layers, custom extension boundaries,
    unresolved substitutions, bypass attempts, and empty overrides.

## Architecture Decisions

1. Existing prompt renderers remain as compatibility components for this phase.
2. Custom prompts are constrained extensions, not replacements.
3. Task classification is prompt-guided local reasoning; no extra classifier model call
   was introduced.
4. Runtime context remains sourced from `PromptProvider`; no unrelated policy or sandbox
   engine changes were made.
5. Specialists continue to use their existing implementations. A typed interface is
   prepared for a later migration.

## Custom Prompt Compatibility

- `getCoreSystemPrompt()` remains unchanged.
- `PromptProvider` remains unchanged as a public class.
- `M31A_SYSTEM_MD` remains supported.
- `M31A_WRITE_SYSTEM_MD` remains supported.
- Custom text receives existing substitutions.
- Custom text cannot remove mandatory core/runtime sections.
- Empty prompts and unresolved unknown substitutions produce a diagnostic exception.
- Explicit prompt text attempting to disable or bypass runtime or sandbox authorization
  produces a diagnostic exception.

## Verification

Passed commands:

```text
npx vitest run src/core/prompts.test.ts
66 tests passed

npx vitest run src/prompts/planModeNonInteractive.test.ts src/prompts/promptProvider.test.ts src/prompts/snippets-memory.test.ts src/core/prompts-substitution.test.ts src/prompts/prompt-architecture.test.ts
38 tests passed

npx vitest run src/core/prompts-substitution.test.ts src/prompts/prompt-architecture.test.ts src/prompts/snippets-memory.test.ts
16 tests passed

npx eslint <changed prompt files>
passed

npm run typecheck -w @m31a/core
passed
```

Snapshot update:

- 26 core prompt snapshots were intentionally updated to include the new architecture
  prefix.

## Remaining Issues

- No behavioral LLM improvement is claimed; no baseline-versus-upgraded evaluation was run.
- Specialist prompts were not migrated.
- Conseca, policy, sandbox, and approval engines were not modified.
- The evaluation manifest remains pending Phase F execution.
- `M31A_SYSTEM_MD` unresolved-substitution diagnostics do not validate arbitrary custom
  environment placeholders beyond known substitution patterns.

## Phase D Readiness

Phase C is complete. Specialist and utility prompt migration may begin only after explicit
authorization for Phase D.
