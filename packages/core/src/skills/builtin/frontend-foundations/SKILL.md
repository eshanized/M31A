---
name: frontend-foundations
description: Build maintainable frontend architecture with semantic HTML, clear component boundaries, sane state management, accessible forms, and routing that matches the project framework. Use for new pages, refactors, state/routing changes, and component structure work.
applicability: [frontend, typescript, javascript]
---

# Frontend Foundations

## Scope

Framework-neutral frontend engineering discipline. Pair with the
framework-specific skill (React, Next.js, Vue, Svelte, Angular, Astro) for
framework idioms; this skill governs the decisions that stay constant across
frameworks.

## Core guidance

1. **Semantic HTML first.** Landmarks (`header`, `nav`, `main`, `footer`),
   one `h1` per view, lists for repeated items, buttons for actions and
   links for navigation. Reach for ARIA only where native semantics run out.
2. **Component boundaries by responsibility.** A component renders one thing
   and owns one kind of state. Elevate state to the nearest common ancestor
   that needs it; pass data down, events up. Avoid god components that fetch,
   format, validate, and render.
3. **State taxonomy.** Server state belongs to the data layer (framework
   fetching/cache or API client), not duplicated into local component state.
   URL state (filters, pagination, tabs) belongs in the URL when it should
   survive sharing/back. Form state stays local to the form. Global client
   state is for genuinely cross-cutting concerns (auth, theme) only.
4. **Forms.** Controlled validation with messages tied to fields
   (`aria-describedby`, `aria-invalid`), submit-once semantics, server errors
   mapped back to fields, and focus moved to the error summary on failure.
5. **Routing.** Prefer the framework router's data APIs over fetching in
   effects on mount. Keep route loaders/actions (or equivalents) as the
   single place that reads route params and validates them.
6. **Data boundaries.** Validate at the boundary (API responses, URL params,
   form input) with the project's schema tool (e.g. Zod) when one exists;
   never trust shapes from the network.
7. **Files and naming.** One component per file where the project does so;
   colocate tests and styles per project convention. Prefer named exports
   unless the framework config requires otherwise.

## Pitfalls

- `useEffect`-driven fetching duplicating what the router/cache already does.
- Prop-drilling through three layers instead of composing children or using
  the project's context/store pattern.
- Divs with click handlers instead of buttons; `span` styled as headings.
- Duplicating server data into a client store and hand-rolling cache
  invalidation.

## Verification

- Keyboard-only pass through new interactive elements.
- Reload and direct-link to routed views; confirm data loads from the route
  layer, not from a previous component's leftover state.
