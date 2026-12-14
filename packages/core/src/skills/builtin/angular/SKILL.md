---
name: angular
description: Angular component architecture with standalone components, dependency injection, routing, reactive forms, and RxJS-aware state handling. Use for Angular features, components, services, guards, or form work in Angular projects.
applicability: [angular, frontend, typescript]
---

# Angular

## Scope

Modern Angular (17+) with standalone components preferred. Match the
project's existing module/standalone mix — do not migrate architecture
wholesale as part of a feature change.

## Core guidance

1. **Standalone components and clear ownership.** Components own templates
   and presentation state; services own data access and cross-component
   state. Provide services at the narrowest correct scope (`providedIn: 'root'`
   only for app-wide singletons).
2. **Dependency injection.** Constructor injection or `inject()` per project
   convention; never `new` a service or reach for globals. Tokens for
   environment/config values instead of hardcoded constants.
3. **Reactivity.** Signals for local/component state where the project uses
   them; RxJS for streams (HTTP, events) with `async` pipe in templates so
   subscriptions are owned by Angular. Every manual `subscribe` needs an
   unsubscribe/`takeUntilDestroyed` story.
4. **Forms.** Reactive forms for complex/dynamic forms (`FormGroup`,
   validators, `ControlValueAccessor` for custom inputs); template-driven
   only for trivial cases. Surface errors via the project's shared error
   components and `aria` wiring.
5. **Routing.** Lazy-load feature routes (`loadComponent`/`loadChildren`),
   guards (`CanActivateFn`) for auth boundaries, resolvers only when data
   must exist before paint. Validate route params before use.
6. **Change detection.** Keep templates pure; avoid method calls with side
   effects in bindings. Use `OnPush` where the project's patterns support
   it and inputs are immutable.

## Project evidence checks

- Check the Angular major and whether the project uses NgModules or
  standalone APIs throughout; follow the dominant local pattern.
- Read `angular.json` builders/linters and reuse existing shared modules/
  libraries instead of adding parallel UI kits.

## Pitfalls

- Subscribing in components without cleanup (leaks and stale writes).
- Services calling other services' HTTP methods instead of owning their
  endpoint.
- Template logic growing into a second programming language.

## Verification

- Run the project's lint and `ng build` (or test build) — AOT catches
  template/type errors unit tests miss.
- Navigate feature routes directly and lazily; confirm guards and loaders
  behave on refresh.
