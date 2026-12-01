# Phase E Runtime Trust and Security Implementation

## Status

Phase E implementation is complete for the verified runtime surfaces in scope.
No Conseca policy can expand deterministic authorization.

## Pre-Implementation Findings

Verified:

- Specialist prompt builders did not independently include the rendered Core Agent Contract.
- `LocalAgentExecutor` appended runtime context but had no shared inheritance boundary.
- `PromptContextSection` and `composePrimaryPrompt()` existed, but production core composition
  did not supply typed context sections.
- Conseca had ALLOW fallbacks for missing infrastructure, missing context, missing policy,
  malformed enforcer JSON, and enforcer exceptions.
- Remote A2A agent results were injected as plain text.
- Custom prompt text could escape its prompt envelope through closing tags.
- External shell, MCP, web fetch/search, and MCP resource paths were mostly wrapped, while
  remote A2A results were not.

## Runtime Prompt Data Flow

```text
AgentLoopContext
  -> PromptProvider memory/tool/approval/sandbox gathering
  -> Typed PromptContextSection generation
  -> PromptComposer
  -> Mandatory Core Agent Contract
  -> Runtime precedence and execution sections
  -> Hierarchical/skill/plan context
  -> External wrappers in tool history
  -> LocalExecutor or M31aChat
```

For local specialists:

```text
LocalAgentDefinition.promptInheritance
  -> shared-core: prepend exactly one Core Agent Contract
  -> full-primary: use getCoreSystemPrompt() without duplication
  -> custom/Markdown: shared-core default
```

Remote agent outputs are wrapped as `remote_agent` untrusted content and do not acquire
parent-agent authority.

## Specialist Inheritance

`PromptInheritance` was added to local agent definitions:

- `shared-core`
- `full-primary`

The default is `shared-core`. Built-ins and Markdown local agents explicitly use or inherit
it. Generalist explicitly uses `full-primary`, preserving its complete primary prompt.

The LocalAgentExecutor prepends the rendered Core Agent Contract once before specialist
instructions. It does not prepend it to full-primary agents.

## Typed Context and Serialization

`PromptProvider` now builds typed context sections for:

- Project/subdirectory memory
- Private project memory
- Extension memory
- Global personal memory

The context renderer escapes:

- Attribute identifiers
- Trust/source/scope attributes
- Runtime-context closing markers
- Nested runtime-context opening markers

This improves prompt-envelope integrity but remains advisory; deterministic policy remains
the authorization boundary.

## External Content

Verified and retained:

- MCP tool/resources/prompts are wrapped in untrusted context.
- Shell output is wrapped and remote shell output retains `shell_remote` provenance.
- Web fetch/search output is wrapped.
- Browser state flows through browser/MCP tool content and is untrusted.
- Remote A2A success, cancellation, and error output is now wrapped with `remote_agent`
  provenance.

`wrapUntrusted()` now escapes nested opening tags as well as closing tags.

## Custom Prompt and Agent Safety

`M31A_SYSTEM_MD` remains a constrained operator extension. The implementation now:

- Preserves mandatory prompt composition.
- Escapes closing/forging custom envelope delimiters.
- Rejects empty prompts and unresolved unknown substitutions.
- Rejects explicit keyword attempts to disable runtime/sandbox/authorization behavior.

Actual permissions remain enforced by runtime policy, not by prompt validation.

Markdown and extension local agents receive shared-core inheritance by default through
AgentLoader and LocalAgentExecutor.

## Conseca Decision Model

Conseca is now advisory and monotonic:

- Disabled: deterministic policy continues normally.
- Explicit DENY: DENY.
- Explicit ASK_USER: ASK_USER.
- Explicit ALLOW: can be an ALLOW assessment but cannot expand deterministic permissions.
- Missing tool/policy/context: ASK_USER.
- Missing infrastructure, malformed/empty response, enforcer exception, or timeout: ASK_USER.
- Non-interactive PolicyEngine converts ASK_USER to DENY.

The PolicyEngine and CheckerRunner remain final authorization authorities.

Cache identity now includes both user prompt and trusted tool-context data. State is cleared
on configuration context changes.

Conseca telemetry uses prompt hashes and sanitized tool arguments for policy verdict data.

## Deterministic Guarantees

No prompt or specialist contract can expand:

- Tool visibility
- Filesystem/workspace scope
- Approval mode
- Sandbox boundaries
- Commit or push authorization
- Destructive-action authorization

The existing PolicyEngine retains its DENY/ASK/ALLOW semantics.

## Files Changed

Major implementation files:

- `packages/core/src/agents/types.ts`
- `packages/core/src/agents/local-executor.ts`
- `packages/core/src/agents/agentLoader.ts`
- Built-in local agent definitions
- `packages/core/src/prompts/prompt-context.ts`
- `packages/core/src/prompts/promptProvider.ts`
- `packages/core/src/prompts/prompt-validation.ts`
- `packages/core/src/utils/textUtils.ts`
- Remote A2A invocation/protocol
- Conseca checker, generator, and enforcer
- Conseca and prompt tests

## Verification

Executed successfully:

```text
Prompt, text, Conseca, and LocalExecutor suites:
160 tests passed

PolicyEngine, CheckerRunner, and Conseca suites:
194 tests passed

Provider, core prompt, registry, loader, and Generalist suites:
204 passed, 1 skipped

External MCP/web/shell/untrusted-context suites:
273 passed, 1 skipped

Remote A2A and Conseca suites:
69 passed

npm run typecheck -w @m31a/core
passed

npx eslint <all changed Phase E files>
passed
```

The provider/registry run had a pre-existing MaxListeners warning but no test failure after
intentional thought-exposure expectations were updated.

## Known Limitations

- Typed runtime context is integrated for hierarchical memory, but not yet every Hook/MCP/
  approved-plan source through a universal typed context builder.
- Conseca natural-language constraints remain advisory; this phase does not introduce a
  second deterministic policy language.
- Prompt wrapping is a prompt-injection boundary cue, not a security authorization mechanism.
- No behavioral LLM evaluation was executed.

## Deferred Phase F Work

Phase F must run reproducible baseline-versus-upgraded evaluations for security, prompt
injection, specialists, context compression, approval modes, and tool efficiency.
