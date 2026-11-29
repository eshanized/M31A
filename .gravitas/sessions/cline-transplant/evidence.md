# Evidence ledger — Cline transplant (11 features, Ink TUI retained)

Baseline before changes:

- `npx vitest run packages/core/src/tools/apply-patch.test.ts packages/core/src/tools/edit.test.ts`
  → 2 files passed, 77 tests passed.
- Full suite at HEAD: core 6 failures, CLI 13 failures (3 core + 2 CLI
  reproduced on a pristine `git archive HEAD` export).

## Feature criteria

| Criterion                                             | Status                                  | Evidence                                                                                                                                                                                              |
| ----------------------------------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-1 fuzzy apply_patch                                | PASS                                    | Tiered `seekMatch` (exact → trailing-ws → trimmed/smart-typography → Levenshtein ≥0.66), fuzz reported. 80 tests passed (baseline 77 + 3 new).                                                        |
| AC-2 strict schema / lenient executor                 | PASS                                    | `utils/toolParamNormalization.ts` wired into `BaseDeclarativeTool.build()`; original object identity preserved when no coercion needed. 19 tests passed.                                              |
| AC-3 plan-mode command guard                          | PASS                                    | `safety/plan-mode-command-guard.ts` + checker registry + `plan.toml` safety_checker; 49 tests passed.                                                                                                 |
| AC-4 checkpoints private refs + transactional restore | PASS                                    | `gitService.ts` private checkpoint refs, pre-restore backup ref with rollback; 56 tests passed.                                                                                                       |
| AC-5 completion tool + policy                         | PASS                                    | `submit-and-exit.ts`, `useCompletionTool` config flag, client policy branch; 89 passed, 1 skipped.                                                                                                    |
| AC-6 layered retries                                  | PASS                                    | `retryErrorClassification.ts`, `retryBudgets.ts`, m31aChat integration; 181 tests passed + retry.test 54 passed.                                                                                      |
| AC-7 result cache + sidecar                           | PASS (modules; not runtime-wired)       | `toolResultCache.ts` (16 MiB LRU, session isolation) + `compactionSidecar.ts` (hash validation); 18 tests passed.                                                                                     |
| AC-8 TUI steering/queue (Ink)                         | PASS                                    | `useQueuedPrompts`, `QueuedPromptsContext`, `QueuedPrompts` Ink component, Ctrl+S/Ctrl+Enter bindings, AppContainer wiring; 20 new + 90 regression tests passed. No OpenTUI.                          |
| AC-9 durable teams                                    | PASS (wired as gated `agent_team` tool) | `agents/team/**` store/service + `team-tool.ts`; 16 team tests + 4 tool tests passed. Gated by `useAgentTeams` (default false).                                                                       |
| AC-10 multi-provider (NIM default)                    | PASS                                    | `providers/**` registry + OpenAI-compatible adapter reusing NIM generator; CLI `--provider`/env; 261 + 16 tests passed.                                                                               |
| AC-11 hub/schedules/connectors                        | PASS (CLI commands wired)               | `cli/src/hub/**`, `schedules/**`, `connectors/**`, new `hub`/`schedule`/`connect` command modules registered in CLI yargs; 19 module tests + 248 combined config/hub/schedule/connector tests passed. |

## Pre-existing failures fixed

1. `modelAvailabilityService.test.ts` — stale expectation (both spellings
   normalize to the same model); updated to expect null + two skips. 46 tests
   passed with fetch test.
2. `fetch.test.ts` — ambient `NO_PROXY` leaked into test; stubbed to '' in
   `beforeEach`.
3. `coreToolsModelSnapshots.test.ts` — stale snapshot ("Gemini model" vs current
   "M31A model"); snapshot regenerated (19 passed).
4. `atCommandProcessor.test.ts` — stale `M31a-ignored` capitalization; fixed (85
   passed).
5. `extensionRegistryClient.test.ts` (13 full-suite failures) — tests mocked
   `fetchWithTimeout` but not the DNS-based `isPrivateIp` guard; mocked it (13
   passed).

## Static checks

- `npm run typecheck --workspace @m31a/core` → clean (exit 0).
- `npm run typecheck --workspace @m31a/cli` → clean (exit 0).
- `npx eslint <all changed source/test files>` → clean (exit 0).
- Targeted changed-area suite: 27 files, 594 passed, 1 skipped.

## Known limitations (honest)

- AC-7 modules are not wired into `ToolExecutor`/`read_file`/compaction service;
  M31A's existing oversized-output file saving remains the runtime path.
- AC-11 hub has no spoke workers, sessions are in-memory, `hub start` is
  in-process; connectors include a webhook skeleton only (no Telegram/Slack
  adapters).
- AC-9 team runs use an injected `runHandler`; no automatic `invoke_agent`
  bridge is configured, and team state is not auto-resumed.
- AC-5 completion tool and AC-9 team tool are opt-in config flags (default
  false) to avoid changing default tool snapshots/behavior.
- Final full workspace suite (`npm test --workspaces --if-present`): EXIT=0 —
  CLI 479 files / 7879 passed, 4 skipped; core 417 passed + 2 skipped files /
  8339 passed, 57 skipped; no FAIL lines.
- `npm run test:sea-launch`: 1 file passed, 17 tests passed.
- `npm run typecheck` for both workspaces: exit 0. ESLint over all changed
  files: exit 0.
