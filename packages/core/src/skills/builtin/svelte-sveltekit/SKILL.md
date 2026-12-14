---
name: svelte-sveltekit
description: Svelte component patterns and SvelteKit routing, load functions, form actions, and SSR data flow. Use for Svelte components, SvelteKit routes/layouts/endpoints, stores/runes, or load-function refactoring in Svelte projects.
applicability: [svelte, sveltekit, frontend]
---

# Svelte and SvelteKit

## Scope

Svelte 5 (runes) and SvelteKit 2 conventions, with notes where Svelte 4
(store/`$:`) idioms differ. Confirm the project's Svelte major from
`package.json` before choosing reactivity primitives.

## Core guidance

1. **Reactivity matches the major.** Svelte 5: `$state` for mutable local
   values, `$derived` for computed, `$effect` only for synchronizing with
   external systems (and always with cleanup). Svelte 4: stores and `$:`
   derivations. Never mix the two models in one component.
2. **Components.** Props via `$props()` (Svelte 5) or `export let`
   (Svelte 4), typed. Children/snippets for composition. Keep components
   presentational; data arrives via props or load data.
3. **SvelteKit load functions.** `+page.server.ts`/`+layout.server.ts` for
   guaranteed-server data and secrets; `+page.ts` only for data safe on the
   client. Return plain serializable data; validate `params`/search params
   at the boundary. Use `depends()`/`invalidate()` deliberately for
   client refetching instead of manual cache flags.
4. **Mutations via form actions.** `+page.server.ts` actions with
   `fail()` for validation errors and `redirect()` on success; progressive
   enhancement stays on by default (`use:enhance` to layer client behavior).
5. **Endpoints.** `+server.ts` handlers for webhooks/public APIs: validate
   input, set status/content-type explicitly, keep secrets server-side.
6. **SSR/hydration.** Anything rendered on the server must hydrate
   identically: no `Date.now()`/random ids/`window` access during render
   without guards.

## Project evidence checks

- Read `svelte.config.js` adapters and detected config; know whether the
  app is SSR, prerendered, or SPA mode before adding server-only code.
- Match existing load/action organization (server vs universal loads).

## Pitfalls

- `$effect` used to derive state that `$derived` should compute.
- Fetching private data in universal loads, leaking it to the client.
- Manual store subscriptions without cleanup in Svelte 4 code.
- Mutating props instead of treating them as read-only inputs.

## Verification

- Run `npm run check` (`svelte-check`) and the production build.
- Exercise direct navigation, client-side navigation, and form resubmission;
  confirm `invalidate` paths refresh the right data.
