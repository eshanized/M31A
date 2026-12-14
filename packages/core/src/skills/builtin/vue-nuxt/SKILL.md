---
name: vue-nuxt
description: Vue 3 composition patterns and Nuxt application conventions, including reactivity, components, routing, data fetching, and SSR/hydration. Use for Vue components, Nuxt pages/layouts, composables, stores, or server routes in Vue/Nuxt projects.
applicability: [vue, nuxt, frontend]
---

# Vue and Nuxt

## Scope

Applies to Vue 3 (Composition API) and Nuxt 3/4 projects. In Nuxt, confirm
whether the code is a full Nuxt app (file-based routing, `pages/`, server
routes) or plain Vue+Vite before applying Nuxt-specific rules.

## Core guidance

1. **Composition API with `<script setup>`.** Prefer `script setup` +
   TypeScript. Use `ref` for primitives/replaceable values, `reactive` for
   grouped mutable objects; `computed` for derived values — never mirror
   derived state into a ref by hand.
2. **Props down, events up; `v-model` for true two-way contracts.** Type
   props with interfaces/`defineProps<T>()`; validate emits. Keep
   components presentational unless the project uses a store for the state
   in question.
3. **Composables own reusable logic.** Data fetching, listeners, and shared
   reactive behavior go in `useX` composables with cleanup (`onUnmounted`,
   `watch` cleanup) handled inside. Pinia stores for cross-page client
   state; server data stays in Nuxt's `useFetch`/`useAsyncData` semantics.
4. **Nuxt data fetching.** `useFetch`/`useAsyncData` with explicit `key`,
   `server`/`lazy` intent, and error handling. Pass reactive URLs as
   functions/refs so pagination and filters really refetch. In SSR, beware
   payload serialization and hydration mismatches (dates, random ids).
5. **Routing.** File-based pages with `definePageMeta` for middleware/layout;
   guard with route middleware only where navigation-wide — per-page data
   belongs in the page/composable, not global middleware.
6. **Server routes.** `server/api` handlers validate input, read config via
   `useRuntimeConfig` (never hardcode secrets, never expose server vars to
   the client namespace).

## Project evidence checks

- Check `nuxt.config.*` modules and the detected Nuxt/Vue versions before
  using new APIs; match installed UI/module conventions (Nuxt UI, Vuetify,
  Pinia, etc.) instead of adding parallel ones.
- Follow the project's existing composables/store layout.

## Pitfalls

- Destructuring `reactive` props without `toRefs` (lost reactivity).
- `watchEffect` fetching without cancellation/keys causing stale overwrites.
- `v-html` with unsanitized content.
- Client-only browser APIs leaking into SSR paths.

## Verification

- Run the project's typecheck (`vue-tsc` where configured) and build —
  SFC/SSR errors surface at build time.
- Load pages with SSR and after hydration; watch the console for hydration
  mismatches.
