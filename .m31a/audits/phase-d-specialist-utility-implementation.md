# Phase D Specialist and Utility Prompt Implementation

## Status

Phase D is complete for the named built-in specialists and production utility prompts.
It does not migrate Conseca or authorization/sandbox engines.

## Specialist Inventory

### Migrated

1. Codebase Investigator
   - Added shared specialist contract composition.
   - Removed exposed scratchpad instructions and private-reasoning requirements.
   - Preserved read-only tools, input/output schemas, platform list guidance, and completion protocol.
   - Removed `includeThoughts` from the investigator model configuration.

2. CLI Help
   - Added shared specialist contract composition.
   - Preserved `${cliVersion}`, `${activeModel}`, `${today}`, `${question}`, documentation tool, output schema, and sources formatting.
   - Removed `includeThoughts`.

3. Browser Agent
   - Added a shared browser specialist contract in front of browser-specific capability guidance.
   - Preserved allowed domains, terminal failures, UID handling, overlays, visual integration, sequential state changes, and complete_task behavior.
   - Vision-disabled prompts do not mention the analyze_screenshot tool.

4. Skill Extraction
   - Added shared specialist contract composition before the existing operational safeguards.
   - Preserved canonical inbox patches, target restrictions, MEMORY.md indexing, absolute pointers,
     no-op default, recurrence gates, and existing tool/output behavior.

5. Generalist
   - Verified it still uses `getCoreSystemPrompt(..., false, false)`.
   - No second specialist contract or divergent prompt was introduced.

## Utility Inventory

Migrated:

- Conversation compression XML prompt.
- Context snapshot JSON delta prompt.
- Node distillation prompt.
- Model routing classifier prompt.
- Loop-detection model prompt.
- String escaping corrector prompt.
- Search/replace edit fixer prompt.
- Browser visual-analysis prompt.
- Next-speaker checker prompt.
- Tool-output summarizer prompt.
- Session summary prompt.

All utility prompts remain purpose-specific and retain their existing schemas/call sites.

## Shared Composition

Added:

- `packages/core/src/prompts/specialist-contract.ts`
  - Shared mandatory requirements.
  - Specialist metadata and output/failure composition.
- `packages/core/src/prompts/specialists/`
  - Codebase Investigator.
  - CLI Help.
  - Browser.
  - Skill Extraction.
- `packages/core/src/prompts/utilities/`
  - Context maintenance.
  - Task routing.
  - Loop detection.
  - Edit correction.
  - Visual analysis.
  - Conversation utilities.

The LocalAgentExecutor already owns skills, memory, environment context, Plan Mode, non-interactive
rules, and complete_task requirements. Its ordering and mechanism remain unchanged.

## Files Changed

Production changes include:

- Specialist agents: codebase investigator, CLI Help, Browser definition, visual analysis,
  skill extraction.
- Context: compression request, snapshot delta, node distillation.
- Routing: classifier.
- Loop detection.
- Edit utilities.
- Next-speaker, tool summarizer, session summary.
- Shared prompt modules and invariant tests.

The snapshot file was not production-migrated as a new prompt; it was not necessary.

## Security Boundaries Preserved

No changes were made to:

- Conseca.
- PolicyEngine.
- Approval modes.
- Sandboxes.
- Filesystem authorization.
- Browser domain enforcement.
- Agent registry precedence.
- Tool permission enforcement.
- Commit or push authorization.

Browser allowed-domain behavior and tool allowlists remain unchanged.

## Behavioral Improvements

- Specialist results are evidence-oriented and explicitly exclude private reasoning disclosure.
- External and transcript content remains untrusted data.
- Investigator no longer has an exposed scratchpad or completion requirement based on private question lists.
- Routing distinguishes scope, ambiguity, risk, and operational complexity without step-by-step reasoning requests.
- Utility prompts explicitly preserve fallback and exact-output responsibilities.

## Verification

Executed:

```text
npx vitest run --coverage.enabled false <16 affected specialist/utility test files>
245 tests passed

npm run typecheck -w @m31a/core
passed

npx eslint <all changed Phase D files>
passed
```

The complete affected test set included specialist, browser, compression, snapshot, node
distillation, routing, loop, edit, and next-speaker suites.

No baseline-versus-upgraded behavioral LLM evaluation was executed. The test results validate
construction, schemas, fallback behavior, and invariants; they do not claim model-quality improvement.

## Known Limitations

- Custom Markdown and extension agents do not yet inherit an explicit shared specialist contract.
  This remains a Phase D deferred/custom-agent boundary by design; indiscriminate global inheritance was avoided.
- Conseca utility prompts remain outside this phase.
- Browser and specialist behavioral quality still require Phase F evaluation evidence.

## Deferred Work

Phase E should verify runtime prompt injection, provenance, custom overrides, and enforcement.
Phase F should execute reproducible baseline-versus-upgraded specialist and utility evaluations.
