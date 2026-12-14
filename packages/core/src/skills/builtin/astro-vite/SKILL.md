---
name: astro-vite
description: Astro content/islands architecture and Vite build-tool workflows, including integrations, content collections, hydration directives, and Vite config/plugins. Use for Astro sites/pages or Vite configuration, dev-server, and build issues.
applicability: [astro, vite, frontend]
---

# Astro and Vite

## Scope

Astro 4/5 sites (`.astro` components, islands) and Vite-based apps
(plain, Vue/React/Svelte templates). Vite is a build tool, not a framework:
pair Vite workflow guidance with the framework skill for component rules.

## Astro core guidance

1. **Server-first by default.** `.astro` files and server-rendered pages are
   zero-JS until an island ships. Reach for a framework component only
   where interactivity is required, and hydrate with the narrowest directive
   that works (`client:load` > `client:idle` > `client:visible` >
   `client:media` in cost order — prefer the lazier ones that still meet UX).
2. **Islands are leaves.** Keep interactive islands small and self-contained;
   pass serializable props only. Static/shared structure stays in `.astro`
   components and layouts.
3. **Content collections.** Define schemas in `src/content/config.ts` (or
   `content.config.ts` on newer majors), validate frontmatter, and query via
   the collection APIs instead of ad-hoc file reads.
4. **Routing and endpoints.** File-based pages; `src/pages/*.ts` endpoints
   for APIs/feeds with explicit content types. Know the project's output
   mode (`static` vs `server` adapter) before using server-only APIs.
5. **Images.** Use `astro:assets` (`<Image>`/`<Picture>`) with dimensions
   for local/content images so layout shift and formats are handled.

## Vite core guidance

1. **Config is code — keep it declarative.** Plugins for transforms/assets;
   avoid shelling out or executing project scripts from config. Use
   `mode`/env handling (`import.meta.env`, `.env` files) without committing
   secrets.
2. **Dev/build parity.** Check `build.rollupOptions`, aliases, and proxy
   settings before changing them; dev-only settings (HMR, `/api` proxy)
   must not silently change production behavior.
3. **Dependencies.** Prefer `optimizeDeps`/lockfile-managed deps over
   vendoring; CJS interop issues belong in config (`commonjsOptions`) with
   a comment explaining why.

## Project evidence checks

- Read `astro.config.*`/`vite.config.*` and detected versions; Astro major
  changes content-collection APIs significantly.
- Match the project's integration set (sitemap, MDX, framework integrations)
  rather than hand-rolling equivalents.

## Pitfalls

- Hydrating large trees (`client:load` on whole pages) shipping framework
  JS everywhere.
- Server-only env vars referenced in client islands.
- Vite `define`/proxy tricks that break typecheck or SSR builds.

## Verification

- Run the production build (`astro build` / `vite build`) and preview it;
  check island hydration in the browser console.
- Confirm images have dimensions and no layout shift on content pages.
