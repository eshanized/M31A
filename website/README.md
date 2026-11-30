# M31A documentation site

This directory contains the [Docusaurus 3](https://docusaurus.io/) site
published to GitHub Pages at
<https://eshanized.is-a.dev/M31A/> (the `eshanized.github.io/M31A/` URL redirects
there).

## Local development

```bash
cd website
npm install
npm start
```

The site is served at <http://localhost:3000/M31A/>.

## Build

```bash
npm run build
npm run serve
```

Static output is written to `website/build/`. The build fails on broken links
(`onBrokenLinks: 'throw'`), so verify locally before opening a pull request.

## Where content lives

- `docs/` — Markdown pages; register new pages in `sidebars.js`.
- `src/pages/index.js` — landing page.
- `src/css/custom.css` — theme derived from the M31A violet logo.
- `static/` — logo, favicon, social card, and `.nojekyll`.

## Deployment

`.github/workflows/docs.yml` builds on pushes to `master` that touch `website/`
and deploys via the official Pages actions. Pull requests validate the build
without deploying. Repository Pages settings must use **GitHub Actions** as the
publishing source.

## Generated reference material

Root scripts generate settings and keybinding reference content from source:
`npm run schema:settings`, `npm run docs:settings`, and
`npm run docs:keybindings`. Those scripts target the repository's legacy root
`docs/` paths, so keep this site's reference pages in sync manually when source
defaults change.
