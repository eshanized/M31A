---
name: testing-quality
description: Test strategy and quality across unit, integration, and end-to-end layers with Vitest, Jest, pytest, and Testing Library, including debugging flaky or failing tests and reviewing test quality. Use when adding tests, fixing failures, or assessing coverage of a change.
applicability: [testing, debugging, vitest, pytest]
---

# Testing Quality

## Scope

Cross-stack test discipline. Pair with `browser-testing` for real-browser
flows and the framework skill for idiomatic local patterns. The goal is
behavior-verifying tests that fail for the right reasons — not coverage
numbers.

## Layer selection

1. **Unit tests** for pure logic, parsers, validators, and state machines —
   fast, deterministic, no I/O. If it needs a database or network, it is
   not a unit test.
2. **Integration tests** for module boundaries: HTTP handlers against a test
   DB, queue producers/consumers, filesystem effects in temp dirs. Use the
   project's fixtures; transactions rolled back or isolated schemas/DBs.
3. **End-to-end tests** (browser/mobile) only for critical user journeys —
   they are the slowest and flakiest layer; keep the set small and owned.
4. **Reproduce first.** For bug fixes, write the failing test before the fix;
   a fix without a regression test is unfinished.

## Writing quality tests

1. **Assert behavior, not implementation.** Query by role/label/text
   (Testing Library), assert visible outcomes and contract shapes. Mocking
   internals so tests pass while behavior breaks is worse than no mock.
2. **One behavior per test, descriptive names** that read as specifications
   ("rejects expired tokens with 401"). Arrange/act/assert visibly.
3. **Determinism.** No sleeps, no wall-clock or random dependence (inject
   clocks/ids), no order dependence between tests, no shared mutable state.
4. **Fakes over mocks at boundaries.** Prefer in-memory fakes/test
   containers for datastores; reserve mocks for external services, and
   assert the interaction contract at the boundary.
5. **Edge and error paths first-class:** empty inputs, boundary values,
   unauthenticated/forbidden, upstream failure. Happy-path-only suites are
   decoration.

## Debugging failures and flakes

1. Reproduce locally with the same invocation CI uses; read the first
   failure, not the cascade. Bisect by disabling: new test → related suite →
   full suite.
2. Flaky = bug in test or product. Quarantine with a linked issue and owner
   rather than retry-until-green; retries mask real races. Check for shared
   state, timing assumptions, and network dependence before blaming product.
3. Snapshot/property tests only where output shape is the contract;
   update snapshots deliberately with the diff reviewed.

## Pitfalls

- Testing getters/constants; asserting mock call counts instead of outcomes.
- `sleep(100)` waits, date-dependent fixtures, order-coupled tests.
- Coverage-chasing tests generated to raise a number without assertions.
- Skipping failing tests (`it.skip`) as a fix.

## Verification

- Run the new/changed tests plus the surrounding suite; report real counts.
- Mutation sanity: temporarily break the behavior mentally (or actually)
  and confirm the test would fail.
