---
name: react-patterns
description: React component patterns, hooks discipline, rendering behavior, and state placement for React codebases. Use when writing or reviewing React components, hooks, context, forms, or performance-sensitive rendering. Not for server-component-specific Next.js architecture (use the nextjs skill there).
applicability: [react, frontend]
---

# React Patterns

## Scope

Client-side React (Vite/CRA/framework-agnostic React). For Next.js App
Router server/client boundaries, use the `nextjs` skill instead — effects
and data-fetching rules differ there.

## Core guidance

1. **State placement.** Local state lives in the component that uses it.
   Lift only when siblings must share. Context is for low-frequency values
   (theme, auth, locale); high-frequency data in context re-renders every
   consumer — use the project's store/server-cache instead.
2. **Effects are for synchronization, not derivation.** Do not copy props or
   other state into effects. Derive during render; reset with `key` or by
   restructuring. Every effect needs a cleanup story (listeners,
   subscriptions, abort controllers).
3. **Data fetching.** Use the project's data layer (React Query/SWR/router
   loaders) when present. Hand-rolled fetch-in-effect needs cancellation,
   stale-response protection, and loading/error states — prefer not to.
4. **Performance, measured.** Memoize only after profiling shows render cost
   matters: stable callback/object identities for memoized children, split
   components so state changes re-render less work. `React.memo` without a
   stable props story is decoration.
5. **Forms.** Controlled components with field-level errors; validate on
   blur/submit, revalidate on change after first error. Keep submit logic
   out of render paths.
6. **Lists and keys.** Stable, identity-based keys from data ids — never
   array indexes for reorderable/filterable lists.
7. **Composition.** Prefer children/slots over boolean-prop explosion.
   Compound components and render props only where the project already uses
   them.

## Project evidence checks

- Check React version in `package.json` before using new APIs, and whether
  the project uses React Compiler, strict/concurrent features, or a specific
  hooks lint rule set.
- Match the project's existing data-fetching and state libraries instead of
  introducing a second one.

## Pitfalls

- Effects that set state from props causing render cascades.
- Storing derived data (filtered lists, totals) in state.
- Inline object/function props defeating memoization in hot lists.
- `dangerouslySetInnerHTML` without sanitization.

## Verification

- Run the project's lint (including hooks rules) and typecheck.
- Exercise the component under rapid prop/state changes for stale closures
  and double-effect (StrictMode) issues.
