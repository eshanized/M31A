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

## Structure

```text
website/
├── docs/                     # Markdown documentation
│   ├── index.md              # /docs/ landing page with card grid
│   ├── concepts/             # Architecture and behavior deep dives
│   ├── tutorials/            # Hands-on, task-oriented walkthroughs
│   ├── getting-started/
│   ├── guides/
│   ├── reference/
│   └── contributing/
├── src/
│   ├── components/           # Icons, CopyCommand, DocCards
│   ├── css/custom.css        # Full visual theme
│   └── pages/                # Landing page and custom 404
├── static/                   # Logo, favicon, social card, .nojekyll
├── docusaurus.config.js
├── sidebars.js
└── package.json
```

Add new pages under `website/docs/` and register their `id` in `sidebars.js`.
Use relative `.md` links between docs so the GitHub Pages base URL is handled
automatically.

## Deployment

`.github/workflows/docs.yml` builds on pushes to `master` that touch `website/`
and deploys via the official Pages actions. Pull requests validate the build
without deploying. Repository Pages settings use **GitHub Actions** as the
publishing source.

## Generated reference material

Root scripts generate settings and keybinding reference content from source:
`npm run schema:settings`, `npm run docs:settings`, and
`npm run docs:keybindings`. Those scripts target the repository's legacy root
`docs/` paths, so keep this site's reference pages in sync manually when source
defaults change.
