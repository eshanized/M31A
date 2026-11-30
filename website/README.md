# M31A documentation site

This directory contains the [VitePress 1](https://vitepress.dev/) site
published to GitHub Pages at
<https://eshanized.is-a.dev/M31A/> (the `eshanized.github.io/M31A/` URL redirects
there).

## Local development

```bash
cd website
npm install
npm run dev
```

The site is served at `http://localhost:5173/M31A/`.

## Build

```bash
npm run build
npm run preview
```

Static output is written to `website/.vitepress/dist`. The build fails on dead
internal links, so verify locally before opening a pull request.

## Structure

```text
website/
├── index.md                  # landing page (layout: home)
├── docs/                     # Markdown documentation
│   ├── index.md              # /docs/ landing page
│   ├── concepts/
│   ├── tutorials/
│   ├── getting-started/
│   ├── guides/
│   ├── reference/
│   └── contributing/
├── .vitepress/
│   ├── config.mjs            # site config, nav, sidebar, local search
│   ├── theme/
│   │   ├── index.js          # default theme extension + component registration
│   │   ├── custom.css        # visual theme
│   │   └── components/       # DocCards.vue, TerminalShowcase.vue
│   └── public/               # logo, favicon, social card, .nojekyll
├── package.json
└── package-lock.json
```

Add new pages under `website/docs/` and register their route in
`themeConfig.sidebar` in `.vitepress/config.mjs`. Use relative `.md` links
between docs so the `/M31A/` base is handled automatically.

## Deployment

`.github/workflows/docs.yml` builds on pushes to `master` that touch `website/`
and deploys `.vitepress/dist` via the official Pages actions. Pull requests
validate the build without deploying. Repository Pages settings use
**GitHub Actions** as the publishing source.

## Generated reference material

Root scripts generate settings and keybinding reference content from source:
`npm run schema:settings`, `npm run docs:settings`, and
`npm run docs:keybindings`. Those scripts target the repository's legacy root
`docs/` paths, so keep this site's reference pages in sync manually when source
defaults change.
