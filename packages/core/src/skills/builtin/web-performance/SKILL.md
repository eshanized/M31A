---
name: web-performance
description: Web performance work on loading and rendering, Core Web Vitals (LCP, INP, CLS), image/font optimization, caching, and bundle size. Use for slow pages, layout shift, heavy bundles, image/asset optimization, or performance budgets and audits.
applicability: [performance, frontend, next, react]
---

# Web Performance

## Scope

Measure before optimizing. Every change below should be tied to a metric
(LCP/INP/CLS, bundle size, TTFB) observed on the project's real pages, not
theoretical improvements.

## Core guidance

1. **LCP first.** Identify the largest contentful element (usually hero
   image or heading). It must not wait on JS: SSR/prerender it, preload when
   justified, and never lazy-load the LCP image. Serve responsive,
   appropriately-sized, modern-format images (`next/image`, `astro:assets`,
   or `srcset`/`sizes`).
2. **Fonts without shift.** Self-host or `next/font`-style loading with
   `font-display: swap` and metric-matched fallbacks (`size-adjust`) to
   minimize CLS; preload only critical weights.
3. **CLS budget.** Reserve space for images, embeds, banners, and async
   content (`aspect-ratio`, min-heights, skeleton dimensions). Injecting
   content above existing content is a defect.
4. **INP and main-thread work.** Break long tasks (>50ms); defer non-critical
   JS; virtualize long lists; debounce/throttle scroll and input handlers.
   Interaction latency beats load metrics for app-like pages.
5. **JS bundle discipline.** Code-split by route/feature (framework lazy
   loading), audit heavy dependencies before adding them, tree-shake by
   importing from ESM entry points. Check the built output; a new charting
   or date library can cost more than the feature.
6. **Caching.** Static assets get far-future `Cache-Control` with hashed
   filenames; HTML/documents get revalidation strategies matched to update
   frequency. Framework data caches (Next fetch/cache tags) must be
   invalidated precisely, not disabled globally.
7. **Third parties last.** Analytics/chat widgets load after idle or on
   interaction, with preconnect only where proven. Every third-party script
   is a budget negotiation.

## Project evidence checks

- Identify the framework's built-in image/font/routing optimizations and
  use them before hand-rolled loaders.
- Find existing budgets/tooling (Lighthouse CI, bundle analyzers) and follow
  their thresholds instead of inventing new ones.

## Pitfalls

- Optimizing images that are not the LCP; lazy-loading above-the-fold media.
- `loading="lazy"` on hero images; un-sized `width/height`-less media.
- Disabling caches to hide staleness bugs; global `force-dynamic` fixes.
- Micro-optimizing components while shipping a 500 KB unused dependency.

## Verification

- Before/after Lighthouse (or WebPageTest) on the affected page templates:
  report LCP/INP-proxy/CLS deltas, not just scores.
- Confirm bundle diff for dependency changes; check for layout shift with
  throttled CPU/network emulation.
