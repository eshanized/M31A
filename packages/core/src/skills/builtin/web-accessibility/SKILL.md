---
name: web-accessibility
description: Practical web accessibility for semantic markup, keyboard interaction, focus management, accessible forms, and screen-reader support aligned with WCAG. Use for new UI, interactive widgets, dialogs/menus, forms, or accessibility fixes and audits.
applicability: [accessibility, frontend, design]
---

# Web Accessibility

## Scope

Target WCAG 2.2 AA unless the project states otherwise. Accessibility is a
correctness requirement, not a polish pass: build it into components as they
are written.

## Core guidance

1. **Semantics before ARIA.** Landmarks, headings hierarchy, lists, tables
   with scope/headers, `button` for actions, `a` for navigation. If it
   clicks, it must be focusable, operable with Enter/Space, and have an
   accessible name.
2. **Keyboard model.** Every interactive element reachable and operable by
   keyboard alone, in a logical order matching the visual order. Roving
   tabindex/arrow-key patterns for toolbars, tabs, menus, and grids;
   `Home`/`End`/`Escape` per APG patterns.
3. **Focus management.** Visible `:focus-visible` indicators (never
   `outline: none` without replacement). Dialogs/menus trap focus while
   open and return focus to the trigger on close. Route/view changes move
   focus to the new heading or main region.
4. **Forms.** Every input has a programmatically associated `<label>`;
   instructions and errors via `aria-describedby`; invalid state via
   `aria-invalid`; errors summarized with focus moved to the summary;
   required fields not conveyed by color alone.
5. **Names and roles.** Icon-only controls get `aria-label` (or visually
   hidden text). Status changes (`aria-live`) announce results without
   stealing focus. Canvas/SVG-only content gets text alternatives.
6. **Motion and media.** Honor `prefers-reduced-motion`; never autoplay
   motion/audio without controls; flashing content limits respected.
7. **Contrast.** Text 4.5:1 (3:1 for large text), UI component boundaries and
   focus indicators 3:1. Test token pairs in every theme (light/dark).

## Custom widgets

Follow the WAI-ARIA Authoring Practices pattern for the widget type
(dialog, combobox, tabs, switch, tooltip) — including expected keys —
instead of inventing roles. Prefer native elements (`<button>`,
`<details>`, `<input type=...>`) wherever they suffice.

## Pitfalls

- `div onClick` controls; mouse-only hover reveals.
- Positive `tabindex` values (use 0/-1 only).
- Placeholder text as the only label; color-only error indication.
- `aria-hidden` on focusable descendants.

## Verification

- Full keyboard-only pass: tab order, focus visibility, Escape closes
  overlays, focus returns correctly.
- Screen-reader spot check (NVDA/VoiceOver/browser accessibility tree):
  names, roles, values, and error announcements are sane.
- Run project a11y lint (`eslint-plugin-jsx-a11y`, axe) where configured.
