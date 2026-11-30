---
id: documentation
title: Documentation contributions
sidebar_label: Documentation
description: How to maintain the M31A documentation site and generated reference material.
---

Documentation is part of the product. If a change alters a user-facing flag,
command, setting, or behavior, update these docs in the same pull request.

## The documentation site

The published site is a **Docusaurus 3** project in `website/`:

```text
website/
├── docs/
│   ├── index.md       # /docs/ landing page
│   ├── getting-started/
│   ├── concepts/      # behavior and architecture deep dives
│   ├── tutorials/     # hands-on walkthroughs
│   ├── guides/
│   ├── reference/
│   └── contributing/
├── src/
│   ├── components/    # Icons, CopyCommand, DocCards
│   ├── css/           # Full theme and landing-page styles
│   └── pages/         # Landing page and custom 404
├── static/img/        # Logo, favicon, social card
├── docusaurus.config.js
├── sidebars.js
└── package.json
```

The visual system lives in `src/css/custom.css`: design tokens, navbar, content
surfaces, landing-page sections, and responsive rules. Reusable React pieces
are in `src/components/`; import them into MDX pages with
`@site/src/components/<Name>` when you need cards or a copyable command.

Preview locally:

```bash
cd website
npm install
npm start          # http://localhost:3000/M31A/
```

Build and serve the static output:

```bash
npm run build      # website/build
npm run serve
```

## Adding or editing a page

1. Create or edit a Markdown file under `website/docs/`.
2. Add front matter with `id`, `title`, `sidebar_label`, and `description`.
3. Register the page in `website/sidebars.js` using its doc id.
4. Use relative `.md` links between docs so the GitHub Pages base URL is
   handled automatically.
5. Keep headings in sentence case, write in second person, and include working
   examples.

Avoid hard-coded absolute links to individual pages; prefer repository-relative
or relative documentation links.

## Deployment

`.github/workflows/docs.yml` builds the site on pushes to `master` that touch
`website/` and deploys it through `actions/upload-pages-artifact` and
`actions/deploy-pages`. Pull requests run the build job without deploying.

The site is published at
`https://eshanized.is-a.dev/M31A/` (the `eshanized.github.io/M31A/` URL redirects
there). In repository settings, choose
**GitHub Actions** as the Pages source. Workflow actions are pinned to commit
SHAs by repository policy.

## Generated documentation

The repository root contains scripts that generate reference material from
source of truth:

| Command | Output |
| --- | --- |
| `npm run schema:settings` | `schemas/settings.schema.json` |
| `npm run docs:settings` | Settings sections in `docs/reference/configuration.md` and `docs/cli/settings.md` (when those files exist) |
| `npm run docs:keybindings` | Shortcut tables in `docs/reference/keyboard-shortcuts.md` (when the file exists) |

These scripts write only between marker comments such as
`<!-- SETTINGS-AUTOGEN:START -->` and `<!-- SETTINGS-AUTOGEN:END -->`, and skip
files that are not present. Use `--check` to verify generated content is
current. When a setting or keybinding changes, update the corresponding page in
this site as well.

## Root documentation files

The repository root keeps `README.md`, `CONTRIBUTING.md`, `ROADMAP.md`,
`SECURITY.md`, and `M31A.md`. Keep those in sync when product behavior changes.

## Style guide

- Use sentence case for headings and present tense.
- Address the reader as "you".
- Keep paragraphs short and lead with the outcome (BLUF).
- Tag code fences with a language (`bash`, `json`, `text`).
- Test every command example before committing.
- Use Docusaurus admonitions (`:::note`, `:::tip`, `:::warning`) sparingly.

## Before you submit

```bash
cd website && npm run build
cd .. && npm run preflight
```

Check link correctness and confirm the site builds with `onBrokenLinks: 'throw'`.

## Next steps

See [Development](./development.md) and [Testing](./testing.md).
