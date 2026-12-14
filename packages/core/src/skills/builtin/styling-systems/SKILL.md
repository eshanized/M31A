---
name: styling-systems
description: Styling and component-system work with Tailwind CSS (v3 and v4), CSS Modules, Sass, design tokens, shadcn/ui, Radix, and MUI. Use when adding styles, theming, component-library usage, or design-token changes in projects that use these systems.
applicability: [tailwindcss, styling, css-modules, sass, shadcn, radix, mui, frontend, design]
---

# Styling Systems

## Scope

Detection-driven: apply only the subsystem(s) the profile/repository evidences
(Tailwind config or `@import "tailwindcss"`, `*.module.css`, Sass imports,
`components.json`, `@mui/material`, `@radix-ui/*`). Never introduce a second
styling system into a project that already has one.

## Tailwind CSS

1. **v3 vs v4 differ.** v3: `tailwind.config.*` + `@tailwind base/components/utilities`.
   v4: CSS-first config (`@theme`, `@import "tailwindcss"`, `@tailwindcss/vite`).
   Check the detected config before writing theme extensions.
2. **Theme via tokens, not arbitrary values.** Extend the theme (colors,
   spacing, fonts, radii) when a value repeats; reserve arbitrary values
   (`w-[37px]`) for true one-offs.
3. **Component classes belong in components.** Repeated utility strings mean
   extract a component or a `@layer components` class per project convention —
   not longer class lists copied between files.
4. **Dark mode** follows the project's strategy (class vs media); do not add
   a second toggle mechanism.

## CSS Modules and Sass

- CSS Modules: co-located `*.module.css`, global styles only in the app entry
  stylesheet. Class-name composition via the project's helpers, no global
  leaks from module files.
- Sass: respect the project's partial/variable organization; prefer CSS
  custom properties for runtime theming over compile-time-only Sass vars.

## Component libraries (shadcn/ui, Radix, MUI)

1. **shadcn/ui is source code, not a dependency.** Components live in the
   repo (`components/ui`); edit them through the project's conventions and
   keep `components.json` aliases intact. Customize variants/tokens, avoid
   diverging copies that block upstream-style updates.
2. **Radix primitives are headless**: style them with the project's tokens;
   preserve their accessibility behavior (focus trapping, aria) untouched.
3. **MUI**: theme via `createTheme`/CssBaseline per project setup; do not mix
   MUI's styled engine with ad-hoc global overrides.
4. Whatever the library, use its composition patterns (slots/`asChild`,
   polymorphic props) instead of wrapping in extra divs.

## Design tokens

- One source of truth: Tailwind theme, CSS variables, or library theme —
  mapped deliberately, not re-declared per component.
- Semantic token names (`surface`, `on-surface`, `border-strong`) over raw
  palette references in components.

## Pitfalls

- `!important` escalation wars, global `*` resets beyond the framework's,
  z-index numbers diverging per component.
- Hardcoded hex colors in components when tokens exist.
- Mixing rounded/shadow scales from two systems in one view.

## Verification

- View changed components in light/dark modes (where supported) and at
  mobile widths; check contrast of token pairs.
- Confirm no FOUC/order regressions by loading the built CSS, not just dev.
