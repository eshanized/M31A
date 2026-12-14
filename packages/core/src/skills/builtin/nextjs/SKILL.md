---
name: nextjs
description: Next.js application architecture for App Router and Pages Router projects, including server/client component boundaries, routing, data fetching, rendering modes, and route handlers. Use for any Next.js feature, page, layout, API route, or data-layer work.
applicability: [next, react, frontend, api]
---

# Next.js

## Scope

First establish which router the project uses from the profile/repository
evidence (`app/` vs `pages/` directory). The rules below are App Router
unless marked Pages Router. Never mix routers' idioms in new code.

## App Router core guidance

1. **Server Components by default.** Files are server components unless they
   need interactivity, browser APIs, or hooks — only then add `'use client'`
   at the leaf that needs it. Push client boundaries down the tree; never
   wrap a whole page to make one button work.
2. **Data flows down from the server.** Fetch in Server Components, route
   handlers, or server actions with the project's data layer. Pass plain,
   serializable props to client components. No prop drilling of functions
   across the boundary.
3. **Routing and layouts.** `layout.tsx` owns persistent chrome; `loading.tsx`
   and `error.tsx` are required for navigable segments users will wait on.
   Use `not-found.tsx` for genuinely missing resources.
4. **Mutations via Server Actions or route handlers.** Server Actions for
   form posts colocated with the UI; route handlers for external/public APIs.
   Both must validate input (schema) and revalidate the affected paths/tags.
5. **Caching is explicit.** Know whether each fetch is static, revalidated,
   or no-store under the project's Next version semantics; do not sprinkle
   `force-dynamic` to paper over stale-data bugs — fix the cache tag/path.
6. **Images and fonts.** Use `next/image` with explicit sizes for content
   images and `next/font` for fonts; no raw `<img>` for LCP candidates.

## Pages Router differences

- Data via `getServerSideProps`/`getStaticProps` (+ISR `revalidate`) or the
  project's established client fetching; `_app` owns providers/layout.
- API routes live in `pages/api`; validate input and set cache headers
  deliberately.

## Project evidence checks

- Read `next.config.*` and the detected Next version before using new APIs;
  App Router caching semantics changed across majors (14 vs 15).
- Match the project's existing data layer (Prisma, fetch wrappers, tRPC)
  rather than introducing parallel calls in components.

## Pitfalls

- `'use client'` at page level pulling server-only code into the bundle.
- Fetching the same resource in layout, page, and component without the
  request cache/shared layer.
- Client-side `useEffect` fetching what a Server Component could render.
- Secrets or server-only env values referenced from client modules.

## Verification

- Build the app (`npm run build` or project equivalent) — server/client
  boundary errors only surface there, not in typecheck alone.
- Navigate client-side between routes; confirm loading/error states and no
  hydration mismatches in the console.
