---
name: frontend-design
description: Design and implement polished, production-quality web interfaces with clear visual hierarchy, layout, typography, spacing, and responsive behavior. Use for landing pages, app screens, navigation, forms, dashboards, and any user-facing UI work.
applicability: [frontend, design, accessibility]
---

# Frontend Design

## Scope

Use when creating or substantially restyling user-facing web UI. Keep changes
consistent with the project's existing design system; invent new visual
language only when the project has none.

## Core guidance

1. **Structure first, decoration last.** Establish layout, hierarchy, and
   content order before color or motion. One clear primary action per view;
   secondary actions visually subordinate.
2. **Type as the design system.** Use the project's type scale and weights
   (Tailwind config, CSS variables, theme tokens) instead of ad-hoc font
   sizes. Limit line length for reading surfaces (~65-75ch).
3. **Spacing rhythm.** Space with the project's spacing scale (multiples of
   4px in Tailwind terms). Group related elements tightly, separate groups
   generously; never fake alignment with stray margins.
4. **Responsive by design.** Layouts must work at mobile widths first: stack
   before you split. Test nav collapse, tables, and toolbars at ~360px.
   Avoid horizontal scroll at every breakpoint.
5. **States are part of the design.** Every interactive element needs hover,
   focus-visible, active, disabled, and loading states. Forms need inline
   validation, error summaries, and preserved input on failure.
6. **Consistency over novelty.** Reuse existing components, tokens, and
   utilities. A new one-off style needs justification; three similar pages
   mean extract a shared component.
7. **Motion with restraint.** Use transitions only to explain spatial change
   (expand, navigate, confirm). Respect `prefers-reduced-motion`.

## Project evidence checks

- Read the project's styling setup first (Tailwind config, CSS variables,
  component library) and extend its tokens instead of parallel values.
- Check existing pages for density, corner radius, and shadow conventions;
  match them unless the task is explicitly a redesign.

## Pitfalls

- Purple gradients, glow effects, glassmorphism, and oversized hero type by
  default — these read as template filler, not design.
- Cards nested inside cards; uniform padding everywhere regardless of
  hierarchy; centered text for body copy.
- Designing only the happy-path desktop screenshot: empty, loading, error,
  and long-content states are part of the deliverable.

## Verification

- Render the changed views at mobile and desktop widths; check for overflow,
  overlap, and focus visibility.
- Confirm no console errors and that interactive states respond.
