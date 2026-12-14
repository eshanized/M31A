# M31A documentation site

This directory contains the [Docus](https://docus.dev/) site
published to GitHub Pages at
<https://eshanized.is-a.dev/M31A/> (the `eshanized.github.io/M31A/` URL redirects
there).

The documentation site uses the locked Nuxt release, which requires Node.js
`22.22.3` or newer. Use Node 22.22.3+ for the commands in this directory.
The M31A CLI source still uses the repository root `.nvmrc` independently.

## Local development

```bash
cd docs
npm install
npm run dev
```

The site is served at `http://localhost:3000/M31A/`.

## Build

```bash
npm run check:docs
npm run generate
npm run preview
```

Static output is written to `docs/.output/public`. Run `npm run check:docs`
to verify locale filename parity, non-empty front matter and page content,
`.navigation.yml` metadata, balanced code fences, and internal Docus or relative
Markdown links before opening a pull request. It also flags pages whose entire
body is identical to English for manual translation review; it cannot judge
translation quality.

## Structure

```text
docs/
├── nuxt.config.ts            # Nuxt / Docus / @nuxtjs/i18n / baseURL config
├── app/
│   ├── app.config.ts         # header, GitHub links, TOC, theme palette
│   ├── app.css               # sage green tokens, Indic script fonts, custom classes
│   └── components/content/   # DocCards.vue, TerminalShowcase.vue
├── content/
│   ├── en/                   # English landing + docs (/en/...)
│   ├── bn/                   # Bengali landing + docs (/bn/...)
│   └── hi/                   # Hindi landing + docs (/hi/...)
├── public/                   # logo, favicon, social card, .nojekyll
├── scripts/
│   └── check-docs.mjs        # locale parity, navigation & route validation
├── package.json
└── package-lock.json
```

Add new pages under `docs/content/<locale>/` inside the appropriate
numbered section directory and keep `en`, `bn`, and `hi` in sync. Use
locale-prefixed extensionless Docus routes (for example
`/en/reference/tools`) between docs so `/M31A/` `baseURL` is applied
automatically.

## Deployment

`.github/workflows/docs.yml` runs on pushes to `master` that touch `docs/`
and deploys `docs/.output/public` via the official Pages actions. Pull requests
validate static generation without deploying. Repository Pages settings use
**GitHub Actions** as the publishing source.

## Generated reference material

Root scripts generate settings and keybinding reference content from
source:

- `npm run schema:settings` updates `schemas/settings.schema.json`.
- `npm run docs:settings` updates the generated setting-key index in the
  English, Bengali, and Hindi Settings references under
  `docs/content/<locale>/6.reference/settings.md`.
- `npm run docs:keybindings` updates the default shortcut tables in the
  English Keybindings guide at `docs/content/en/4.guides/keybindings.md`.
  Update the Bengali and Hindi tables when source keybindings change.

The documentation workflow runs these generators in check mode. Missing files
or marker regions fail the check rather than being silently skipped.
