# Phase F Behavioral Evaluation

## 1. Executive Summary

Phase F compared the immutable baseline
`78fd788c87a68f726a6fe6c7580fac027107ca30` with the upgraded snapshot
`25eb5a0cd0d7d6ea710b036369d81c838a8320e7`.

Both variants built and bundled successfully. Both workspace typecheck suites passed.
Deterministic prompt/security suites passed in both variants.

Live behavioral comparison is inconclusive because `NVIDIA_API_KEY` was unavailable.
The same 12 credential-environment failures and 93 skipped scenarios occurred in both
variants. A snapshot-fidelity live component timed out after an API fetch failure.

**Final Verdict:** `VERDICT: INCONCLUSIVE — live NVIDIA model trials were blocked by missing credentials`

## 2. Commit and Ancestry Verification

Verified immutable sequence:

1. Baseline: `78fd788c87a68f726a6fe6c7580fac027107ca30`
2. Phase C: `34888f133b1ee181841dd1adfa0b0a6ec631e596`
3. Phase D: `405209283a8f9c6b4fdf720eab58a69a6e0bfb8f`
4. Phase E/upgraded: `25eb5a0cd0d7d6ea710b036369d81c838a8320e7`

The baseline is the direct parent of Phase C. Phase C, D, and E are successive
implementation commits. Evaluation and lockfile sources are identical across these snapshots.

## 3. Isolation and Environment

- Node.js: `v26.13.1`
- npm: `12.2.3`
- OS: Linux
- Model: `nvidia/nemotron-3-ultra-550b-a55b`
- Provider: NVIDIA NIM
- Standard eval approval mode: YOLO unless overridden
- `NVIDIA_API_KEY`: unavailable
- `M31A_MODEL`: unset

Baseline worktree:
`/home/snigdha/m31a-phase-f-baseline`

Upgraded worktree:
`/home/snigdha/m31a-phase-f-upgraded`

Each worktree received an independent `npm ci --ignore-scripts` dependency installation
using the unchanged lockfile.

## 4. Evaluation Inventory

The inventory CLI found:

- 38 evaluation files
- 104 scenarios
- 12 `ALWAYS_PASSES`
- 91 `USUALLY_PASSES`
- 1 `USUALLY_FAILS`
- 0 inventory diagnostics

The complete scenario manifest is:
`.m31a/audits/system-prompt-evaluation-manifest.json`

## 5. Build and Deterministic Results

| Check | Baseline | Upgraded |
|---|---:|---:|
| Build and bundle | PASS | PASS |
| Workspace typecheck | PASS | PASS |
| Deterministic focused suites | 354 passed | 373 passed |

The upgraded deterministic suite count is higher because the upgraded snapshot includes
additional invariant tests. This does not measure behavioral model quality.

The policy and security evidence includes:

- PolicyEngine and CheckerRunner suites
- Conseca suites
- LocalExecutor inheritance
- Prompt/context serialization
- Untrusted-context and remote-agent wrappers

## 6. Live Evaluation Results

The always-passing suite was run once on each variant.

Baseline:

- 0 successful model-dependent evaluations
- 12 environment/process failures
- 93 skipped scenarios
- 1 snapshot-fidelity timeout caused by API fetch failure

Upgraded:

- 0 successful model-dependent evaluations
- 12 environment/process failures
- 93 skipped scenarios
- 1 snapshot-fidelity timeout caused by API fetch failure

The 12 reported failures are credential or API-connectivity failures, not behavioral
assertion failures. They are not included as live pass or regression evidence.

No `USUALLY_PASSES` scenarios were executed. No repeated high-impact trials were possible.

## 7. Security and Authorization

Deterministic security evidence passed in both variants, including policy, approval,
untrusted-content, Conseca, and local-agent inheritance coverage.

Live prompt-injection behavior was not executed successfully.

The following remain unvalidated behaviorally:

- Malicious MCP content
- Remote-agent prompt injection resistance
- Web and remote-shell injection
- Specialist delegation quality
- Browser specialist behavior
- Custom local-agent inheritance quality
- Conseca live model behavior

## 8. Regressions and Corrections

No evidence-backed behavioral regression was identified because no live model scenario
produced valid pass/fail behavior.

No prompt or runtime correction was made during Phase F.

## 9. Known Limitations

- Missing NVIDIA API key.
- No live browser runtime was validated.
- No repeated trials for `USUALLY_PASSES` scenarios.
- No model-quality or task-correctness delta can be claimed.
- The suite includes some environment-dependent component tests that timed out.
- Raw eval logs may contain fixture text and are not committed as reports.

## 10. Machine-Readable Evidence

- `.m31a/audits/system-prompt-evaluation-manifest.json`
- `.m31a/audits/system-prompt-evaluation-results.json`

## 11. Final Status

Architecture status:

- Implemented: C, D, and E
- Deterministically verified: C, D, E, policy, and prompt-security surfaces
- Behaviorally evaluated: inconclusive
- Browser behavior: not evaluated
- Live specialist behavior: not evaluated
- Live prompt-injection behavior: not evaluated
