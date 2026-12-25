---
title: The agent loop
description: How M31A turns a prompt into a NIM request, consumes streamed events, runs tools, and persists the result.
---

The **agent loop** is the repeated cycle of "ask the model, act on its answer,
ask again." It is implemented in `@m31a/core`; the terminal UI and headless CLI
are consumers of the event stream it produces.

The main source files for this page are:

| File | Responsibility |
| --- | --- |
| `packages/core/src/prompts/promptProvider.ts` | Assembles the system prompt. |
| `packages/core/src/core/m31aChat.ts` | Owns history, retries, request construction, and recording. |
| `packages/core/src/core/turn.ts` | Converts one streamed model response into typed events. |
| `packages/core/src/core/nvidiaNimContentGenerator.ts` | Maps M31A requests to OpenAI-compatible NIM calls. |
| `packages/core/src/prompts/user-request.ts` | Authoritative user request extraction and runtime `WeakMap` part provenance. |
| `packages/core/src/services/taskExecutionController.ts` | Structured `TaskContract`, phases, write scope, research budget, and semantic watchdog. |
| `packages/core/src/services/taskShellPolicy.ts` | Capability-aware tool classification, read-only shell analysis, and verification parsing. |
| `packages/core/src/scheduler/scheduler.ts` | Validates, confirms, and runs tool calls. |
| `packages/core/src/services/chatRecordingService.ts` | Writes the durable session record. |

## 1. Prompt assembly

`Config` builds an `AgentLoopContext` containing the tool registry, policy
engine, hook system, skill manager, model config service, and services. The
system instruction is produced by `PromptProvider.getCoreSystemPrompt()` in
`packages/core/src/prompts/promptProvider.ts`.

The provider composes optional sections, each gated by runtime state:

- **Preamble and core mandates** — interactive versus headless, approval mode,
  the configured context filenames, and whether topic narration is enabled.
- **Agent contexts** — names and descriptions from the agent registry, only when
  the `invoke_agent` tool is available.
- **Agent skills** — names, descriptions, and locations from the skill manager.
  The full skill body is loaded later through `activate_skill`, not here.
- **Primary workflows versus planning workflow** — mutually exclusive based on
  whether the mode is `plan`.
- **Operational guidelines and sandbox** — shell efficiency settings and the
  detected sandbox mode.
- **Git, YOLO, task tracker, and hook context** — included when relevant.

`M31A_SYSTEM_MD` supplies an operator prompt extension: the mandatory prompt
composition above is built first, and the custom text from disk is appended as
a replaceable `<operator_prompt_extension>` (validated so it cannot instruct
the model to disable runtime or safety invariants). It does not replace the
mandatory composition. `M31A_WRITE_SYSTEM_MD` can write the assembled prompt
back to a file. Memory is rendered exactly once, during composition, as typed
`<runtime_context>` sections (the global, project, and user-project tiers keep
their distinct trust/scope metadata); when topic narration is enabled the
provider then appends the active topic. See
[Context lifecycle](/en/concepts/context-lifecycle) for where those strings come from.

The tool list is not written into the system prompt as a schema dump; it is sent
as the request's `tools` field. The prompt only names tools and workflows so the
model knows when to use them.

## 2. Request construction

`M31aChat.sendMessageStream()` in `packages/core/src/core/m31aChat.ts` serializes
requests with a `sendPromise`, so a second prompt waits for the first stream to
finish. Before sending, it:

1. Closes any unanswered model tool call or tool response left by an interrupt,
   using synthetic turns so the outbound history stays well formed.
2. Records the user message through `ChatRecordingService` (unless the input is
   itself a function response, which is recorded as a tool call instead).
3. Resolves the `ModelConfigKey` through
   `config.modelConfigService.getResolvedConfig()`, and applies model selection
   and availability rules.
4. Scrubs internal fields, coalesces consecutive roles, and strips tool-call ID
   prefixes; `ensureTerminalUserTurn()` guarantees the final outbound item is a
   user turn.

These transformations are deliberately applied only to the outbound payload:
the persistent history in `AgentChatHistory` is not rewritten. See
[Model resolution](/en/concepts/model-resolution) for how the concrete model ID is
chosen.

`BeforeModel` and `BeforeToolSelection` hooks run at this point. A hook may
change the model, config, or tool selection, force confirmation, or block the
request entirely. Thinking effort (`model.thinkingEffort`) is mapped to a
`thinkingConfig` for the main model role.

## 3. The NIM request

`NvidiaNimContentGenerator` in
`packages/core/src/core/nvidiaNimContentGenerator.ts` posts to the
OpenAI-compatible endpoint:

```text
POST {baseUrl}/chat/completions
Authorization: Bearer $NVIDIA_API_KEY
```

The default base URL is `https://integrate.api.nvidia.com/v1` and the default
model is `qwen/qwen4-35b-a3b`. The generator:

- converts M31A contents into `system`, `user`, `assistant`, and `tool` messages;
- converts M31A tool declarations into OpenAI `type: function` entries with
  `tool_choice: "auto"`;
- uses `max_tokens` (not `max_completion_tokens`) and adds
  `stream_options.include_usage` when streaming;
- maps thinking config to per-family `reasoning_effort`, `reasoning_budget`, or
  `chat_template_kwargs`, depending on the model family;
- extracts reasoning fields such as `reasoning_content` into parts marked
  `thought: true`, and replays required reasoning fields on later tool turns;
- reconstructs sparse streamed `tool_calls` deltas and emits a terminal chunk
  carrying the finish reason and usage metadata.

Custom OpenAI-compatible providers reuse this generator; see
[Custom provider](/en/tutorials/custom-provider).

## 4. Streaming and turn events

`Turn.run()` in `packages/core/src/core/turn.ts` consumes the async generator and
yields typed events to the UI or headless runner:

| Event | Meaning |
| --- | --- |
| `Content` | User-visible text from the model. |
| `Thought` | Parsed reasoning text when thoughts are included. |
| `ToolCallRequest` | The model asked for a tool; includes a normalized call ID. |
| `Citation` | Citations collected across the stream. |
| `Finished` | A finish reason and usage metadata arrived. |
| `Retry`, `Error`, `InvalidStream` | Recovery and failure paths. |
| `AgentExecutionStopped`, `AgentExecutionBlocked` | A hook halted the run. |
| `UserCancelled` | The abort signal fired. |

Function calls are looked up in the tool registry. `tool.build(args)` produces a
display title and description for the UI, and the request is queued in
`pendingToolCalls`. A call ID is normalized to the form `name__id` so history
consolidation can trace it.

When a model response is empty or thinking-only, a retry can append a one-shot
nudge message to the end of the conversation rather than editing the system
prompt, preserving prefix caching.

## 5. The tool loop

Tool calls are handed to the `Scheduler` in `packages/core/src/scheduler/`:

1. `evaluateBeforeToolHook()` fires `BeforeTool`, which can block, force
   confirmation, or modify arguments.
2. `checkPolicy()` asks the policy engine for `allow`, `deny`, or `ask_user`.
   Client-initiated calls are treated as implicitly confirmed; headless runs
   cannot satisfy `ask_user` and fail instead.
3. `resolveConfirmation()` handles interactive approval, including sandbox
   expansion requests. `updatePolicy()` turns "always allow" choices into in-memory
   and optionally persisted policy rules.
4. `ToolExecutor` runs the invocation with `AfterTool` hook processing and
   returns a `ToolResult`.
5. Results become function-response parts in the next outbound request, and
   `M31aChat.recordToolCalls()` writes full call metadata to the session record.

Read [Tool execution](/en/concepts/tool-execution) and
[Policy evaluation](/en/concepts/policy-evaluation) for the details and precedence.

## 6. Universal Clarification Protocol

Clarification uses the existing `ask_user` tool (see [Tools](/en/reference/tools)) — there is no second question tool or interaction system. One authoritative policy (`renderClarificationProtocol` in `packages/core/src/prompts/clarification.ts`) is rendered into the shared Core Agent Contract, specialist contracts, and local-subagent prompts, so every user-facing agent inherits identical rules regardless of provider or model family. Internal utility models (classifiers, summarizers, routers) never prompt the user.

The lifecycle is:

1. **Investigate first.** The agent establishes what the repository, configuration, documentation, tests, and runtime state can prove before considering a question.
2. **Decide small things.** Low-impact, reversible details follow project conventions with a briefly recorded assumption — no interruption.
3. **Ask about material decisions.** When an unresolved decision could change architecture, UX, data/API semantics, security, destructive scope, cost, compatibility, or acceptance criteria — i.e. choosing wrongly would mean meaningful rework, a broken contract, or a result the user may reject — the primary agent asks via `ask_user` *before* dependent work: batched related questions, 2–4 meaningful options with consequence/trade-off descriptions, a marked recommendation only when justified, free-form "Other" where supported, and multi-select only when options can genuinely coexist.
4. **Subagents escalate centrally — as a blocked state, not a completion.** `ask_user` is withheld from delegated agents. A subagent that hits a material decision stops the dependent work and returns a structured `M31A_CLARIFICATION_REQUEST` payload (questions, why it matters, blocked work, options/recommendation, impact, reversibility) in its normal completion result. The runtime converts that exit to the explicit `NEEDS_CLARIFICATION` termination / `needs_clarification` subagent state (a pending clarification can never surface as `GOAL`/completed, even defensively at the invocation layer) and stamps the request with a `requestId` and the delegation's `delegationId`. Local and remote invocation results surface it as structured `data.clarificationRequest` with `needsClarification: true`.
5. **Runtime handoff owns answer association.** `AgentTool` registers pending requests in a handoff registry keyed by `delegationId` + `requestId`. The primary agent asks the user once via `ask_user`, then re-invokes the same agent with `delegation_id`, `clarification_request_id`, and `clarification_answer` (the user's verbatim answer). The registry validates that triple at execution time: wrong delegation, wrong request, empty answer (dismissal is not an answer), or a different re-answer are all rejected; an answered request can never reopen, and a second clarification arrives as a new request identity. Continuation prompts are rebuilt from the registry's stored original delegation plus the verbatim Q&A, so the resumed child (legacy or session-based invocation; remote agents via their A2A context) continues the original task with prior findings in its prompt rather than relying on the parent's paraphrase. Delegated role is decided by execution context, not prompt inheritance: the local executor strips any primary-form protocol from a delegated prompt (including the Generalist's full-primary prompt) and renders exactly one specialist escalation protocol.
6. **Non-interactive / incapable models block explicitly.** Clarification is unavailable in headless runs, and `ask_user` is withheld from tool declarations only when the exact receiving model's resolved capability is explicitly `unsupported`. Capability resolution is tri-state (`supported`/`unsupported`/`unknown`) per model: the active generator's record counts only for the model it was recorded for, otherwise discovered-catalogue metadata for that model (following runtime fallback targets) is used, otherwise the state is `unknown`. Unknown is never reported as verified support — prompts say so — but the documented declaration policy keeps `ask_user` declared for unknown-capability providers (whose transports gate tool execution themselves) while withholding it only for `unsupported`; unrelated tools are never withheld by this gate, and tool-set caching is keyed on model + capability so switches and fallbacks cannot leave stale declarations. In non-interactive or unsupported execution the agent returns a `M31A_CLARIFICATION_BLOCKER` payload instead of guessing or pretending a question was asked.
7. **Answers are requirements and survive compression.** An answer is preserved verbatim in the task context (the `ask_user` result is exempt from tool-output masking, collapsing, and compression-budget truncation; both history summarizers additionally re-attach a deterministic `<clarification_state>` block with every answered Q&A and every still-pending request — request/delegation IDs included — regardless of summarizer fidelity), is never re-asked, and is never strengthened beyond what the user stated. An empty `ask_user` submission is recorded as explicitly unresolved, not as an answer. (There is no `TaskProfile` runtime state: no producer ever built one for the primary path, so the dead wiring was removed; state lives in structured agent results, the handoff registry, and history.)
8. **Remote agents are untrusted.** A remote (A2A) agent may escalate with the same versioned payload, but M31A cannot assume an independently hosted agent follows its internal prompts. Received payloads are strictly validated (protocol version, 2–4 distinct options with non-empty trade-off descriptions, well-formed questions) before any state is created; a malformed or unsupported payload is surfaced with an explicit local warning and treated as ordinary untrusted text — it creates no clarification state, grants no permission, and verifies nothing. Remote agents that do not speak the protocol simply return ordinary text; there is no claimed universal remote compatibility, and continuation on the remote side is only as strong as the agent's A2A context retention.
9. **Clarification is not authorization.** `ask_user` clarifies intent only; shell, destructive, filesystem, and external actions still go through runtime approval/policy unchanged, and no clarification answer (local or remote) bypasses them.

## 7. Task execution lifecycle and semantic watchdog

`TaskExecutionController` (`packages/core/src/services/taskExecutionController.ts`)
maintains a typed `TaskContract` per `promptId` so long-running turns stay
bounded, auditable, and aligned with the user's real request:

- **Authoritative user request provenance (`user-request.ts`).** Explicit
  caller-supplied `authoritativeUserRequest` values and runtime-only `WeakMap`
  part provenance tags (`source === 'user'`) keep attached skill instructions,
  agent notes, hook payloads, MCP resources, and referenced files strictly
  separate from user intent. Untrusted content cannot forge a `<user_request>`
  directive or override permissions.
- **Validated phases and write scope.** Each task tracks a deterministic intent
  (`answer`, `research`, `implementation`, `debugging`, `review`, `planning`,
  `automation`), transitions through validated phases (`classification`,
  `research`, `strategy`, `implementation`, `verification`, `completed`,
  `blocked`), and enforces a runtime-authoritative `authorizedWriteScope`
  (`none`, `plan-only`, or `workspace`) that the model cannot widen.
- **Adaptive research budgets and watchdog.** `evaluateProgress()` monitors
  productive versus unproductive discovery calls, repeated write failures, and
  stagnation thresholds (with active tool executions exempt from turn-stall
  checks). When a task stalls it nudges or stops the run and emits a
  `LoopDetectedEvent` with `LoopType.SEMANTIC_STALL`.
- **Capability-aware tool and verification policy (`taskShellPolicy.ts`).**
  Tools are classified as `read_only`, `tracker_state`, `workspace_mutation`,
  `external_mutation`, or `shell_execution`. Read-only shell analysis fails
  closed when side effects cannot be proven safe; verification records track
  executable, args, `cwd`, exit code, and categories (`test`, `build`,
  `typecheck`, `lint`, `check`).
- **Persistence across compression.** The serialized `<task_execution_state>`
  block is preserved deterministically across history truncation, context
  compression, and session continuation.

## 8. Persistence and continuation

`ChatRecordingService` appends metadata, messages, tool calls, thoughts, token
summaries, and patches to a JSONL session file under the project temp directory.
Subagent sessions are nested under the parent session ID. Recording scheduled
tool calls before execution means an interrupted process still leaves a durable
trace.

Assistant turns follow the same rule during streaming: the turn shell is
journaled before execution, visible text chunks are appended as batched
deltas (never thought content), and completion, cancellation, failure, and
retry supersession are recorded as lifecycle transitions. A retry preserves
the failed attempt as inspectable `superseded` history while only the
successful attempt becomes canonical model history. If the process dies
mid-stream, session initialization marks the open attempt `interrupted` and
restores its last journaled text; interrupted tools are reported with their
last execution state and are never automatically re-run.

On resume, `M31aChat` rebuilds history from the persisted record using the
canonical converter, which preserves tool calls and thoughts. Compression can
then collapse older tool output while protecting the most recent turns.

## 9. End-to-end view

```text
prompt assembly
   -> resolve model config
   -> BeforeModel / BeforeToolSelection hooks
   -> POST /chat/completions (stream)
   -> Turn.run() yields content, thoughts, tool requests
   -> Scheduler: BeforeTool -> policy -> confirmation -> execute -> AfterTool
   -> append tool responses, record tool calls
   -> next request (repeat) or final answer
   -> ChatRecordingService flushes the JSONL record
```

## Next steps

- Read [Context lifecycle](/en/concepts/context-lifecycle) for what enters the prompt.
- Read [Session storage](/en/concepts/session-storage) for the on-disk format.
- Try [Review a diff](/en/tutorials/code-review) to see the loop in practice.
