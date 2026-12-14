---
title: Documentation contributions
description: How to maintain the M31A Docus documentation site and generated reference material.
---

Documentation is part of the product. If a change alters a user-facing flag,
command, setting, or behavior, update these docs in the same pull request.

## The documentation site

The published site is a **Docus** (Nuxt 4 + Nuxt Content) project in `docs/`. The locked Nuxt dependencies require Node.js `22.22.3` or newer; this is separate from the root CLI `.nvmrc`.

```text
docs/
├── nuxt.config.ts            # Nuxt / Docus / i18n / baseURL config
├── app/
│   ├── app.config.ts         # Header, GitHub links, TOC, theme colors
│   ├── app.css               # Design tokens, Indic fonts, landing styles
│   └── components/content/   # DocCards.vue, TerminalShowcase.vue
├── content/
│   ├── en/                   # English landing + localized documentation
│   ├── bn/                   # Bengali landing + localized documentation
│   └── hi/                   # Hindi landing + localized documentation
├── public/                   # Logo, favicon, social card, .nojekyll
├── scripts/
│   └── check-docs.mjs        # Locale parity, frontmatter, and route checks
├── package.json
└── package-lock.json
```

Preview locally:

```bash
cd docs
npm install
npm run dev
```

Build the static site:

```bash
npm run check:docs
npm run generate   # docs/.output/public
npm run preview
```

`npm run check:docs` validates locale filename parity across English (`en`), Bengali (`bn`), and Hindi (`hi`), non-empty front matter and page content, `.navigation.yml` metadata, balanced code fences, and internal Docus or relative Markdown links. It also flags a translated page whose entire body is identical to English for manual review; it cannot assess translation quality.

## Adding or editing a page

1. Create or edit a Markdown file under `docs/content/en/` (and matching translations under `docs/content/bn/` and `docs/content/hi/`).
2. Add front matter with `title` and `description`.
3. Organize pages into numbered section folders with `.navigation.yml` (`title` and `icon`).
4. Use locale-prefixed Docus links without file extensions (for example `/en/reference/tools` or `/en/reference/cli#m31a-remote`).
5. Keep headings in sentence case, write in second person, and include working examples.

The visual system lives in `app/app.css` and `app/app.config.ts`. Reusable MDC Vue components live in `app/components/content/`. Use `:doc-cards` on documentation map pages and `:terminal-showcase` on home pages.

## Deployment

`.github/workflows/docs.yml` builds on pushes to `master` that touch `docs/` and deploys `docs/.output/public` through `actions/upload-pages-artifact` and `actions/deploy-pages`. Pull requests validate the static generation without deploying.

The site is published at `https://eshanized.is-a.dev/M31A/` (the `eshanized.github.io/M31A/` URL redirects there). Repository Pages settings use **GitHub Actions** as the publishing source. Workflow actions are pinned to commit SHAs by repository policy.

## Generated documentation

The repository root contains scripts that generate reference material from source of truth:

| Command | Output |
| --- | --- |
| `npm run schema:settings` | `schemas/settings.schema.json` |
| `npm run docs:settings` | Generated setting-key index in `docs/content/en/6.reference/settings.md`, `docs/content/bn/6.reference/settings.md`, and `docs/content/hi/6.reference/settings.md` |
| `npm run docs:keybindings` | Generated default shortcut tables in `docs/content/en/4.guides/keybindings.md`; update Bengali and Hindi tables alongside source changes |

The generators write only between required marker comments. Missing target files or markers are errors rather than silent skips. Use `--check` to detect stale content. The settings index is regenerated in all three locales; the English shortcut tables are generated from source, so update the Bengali and Hindi tables whenever source keybindings change.

## Root documentation files

The repository root keeps `README.md`, `CONTRIBUTING.md`, `ROADMAP.md`, `SECURITY.md`, and `M31A.md`. Keep those in sync when product behavior changes.

## Style guide

- Use sentence case for headings and present tense.
- Address the reader as "you".
- Keep paragraphs short and lead with the outcome (BLUF).
- Tag code fences with a language (`bash`, `json`, `text`).
- Use Docus callouts (`::note`, `::tip`, `::warning`) sparingly.
- Test every command example before committing.

## Before you submit

```bash
cd docs && npm run check:docs && npm run generate
cd .. && npm run preflight
```

## Next steps

See [Development](/en/contributing/development) and [Testing](/en/contributing/testing).
