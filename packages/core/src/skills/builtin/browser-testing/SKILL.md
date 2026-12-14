---
name: browser-testing
description: Browser-based verification of web apps using the project's Playwright or Cypress setup (or a dev server plus manual matrix) to exercise key flows, responsive layouts, and console/runtime errors. Use to test UI changes, flows like checkout/signup, or reproduce browser-only bugs.
applicability: [testing, playwright, cypress, vitest, frontend]
---

# Browser Testing

## Scope

End-to-end verification in a real browser. Prefer the project's existing
Playwright/Cypress configuration and fixtures; otherwise use the framework
dev server and a scripted browser run. Unit tests do not substitute for
this when the change is about rendering, routing, hydration, or layout.

## Core guidance

1. **Start from the project's harness.** Use its configured `webServer`,
   base URL, storage/auth fixtures, and viewport projects. Do not invent a
   parallel runner or hardcode ports that collide with the dev server.
2. **Exercise real flows.** At minimum: the changed flow end-to-end
   (navigate → interact → assert visible outcome), one error/empty state,
   and direct-link/refresh on routed views. Assert user-visible text and
   state, not internal implementation details.
3. **Responsive checks.** Run key views at mobile (~360px), tablet, and
   desktop widths; assert no horizontal overflow and that nav/key controls
   remain reachable. Screenshot diffs only where the project already uses
   them, with baselines committed deliberately.
4. **Console and network hygiene.** Fail the run on uncaught page errors and
   hydration mismatches. Check failed/dead requests (4xx/5xx) triggered by
   the flow; distinguish expected API errors (asserted) from noise.
5. **Deterministic data.** Seed via fixtures/API interceptors the project
   already has; never depend on live external services or shared mutable
   accounts. Authenticate through the harness's storage-state/fixture
   mechanism, not by clicking through login in every test.
6. **Selectors.** Use role/label/text-based locators (Playwright `getByRole`,
   `getByLabel`) that mirror accessibility semantics — brittle CSS-index
   selectors are a smell and an accessibility risk.
7. **Traces on failure.** Keep Playwright traces/videos or Cypress videos on
   failure in CI output; reproduce locally with the same invocation the
   project documents before changing test code.

## Pitfalls

- `waitForTimeout`/fixed sleeps instead of waiting on visible state or
  network completion.
- Testing against a stale production build while the change is in dev, or
  vice versa — know which artifact the harness serves.
- Screenshot-only assertions that pass while flows are broken.
- Leaving session/storage state leaking between tests.

## Verification

- Run the project's browser suite for touched areas (and the full suite in
  CI); report pass/fail counts and any console errors observed.
- Manually sanity-check one mobile-viewport flow when no automated mobile
  project exists, and say so in the summary.
