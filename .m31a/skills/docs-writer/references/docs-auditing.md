# Procedural guide: auditing the documentation set

Use this procedure to check public documentation for technical accuracy,
coverage, localization, and consistency with the current M31A source.

## Phase 1: Map the published documentation

1. Enumerate Markdown files under `docs/content/en/`.
2. For every English page, verify that the same relative path exists under
   `docs/content/bn/` and `docs/content/hi/`.
3. Read each locale's `.navigation.yml` files to understand section names and
   navigation icons. Do not use `docs/sidebar.json` to enumerate the website:
   that file is generated separately when English docs are copied into the
   bundled runtime documentation.
4. Read `docs/README.md` and
   `docs/content/en/7.contributing/documentation.md` for the current site,
   build, and publishing conventions.

Record the audited branch and commit SHA in the report so findings can be
reproduced.

## Phase 2: Audit each page

For every English page and its Bengali and Hindi counterparts:

- Confirm front matter contains a meaningful `title` and `description`.
- Confirm the page explains the user outcome before detailed steps.
- Check heading hierarchy, sentence-case headings, readable paragraphs, and
  descriptive links.
- Verify that procedures use the current command names, flags, settings,
  environment variables, file paths, and version requirements.
- Check every code example against the current implementation. Do not treat a
  changelog entry or an old documentation page as proof that a feature still
  behaves that way.
- Compare translations with the English source. Preserve command names,
  identifiers, file paths, API field names, and code examples exactly, but
  translate the surrounding explanation and troubleshooting guidance.
- Check that internal links point to the correct locale-prefixed Docus route.
- Identify missing or outdated screenshots, diagrams, and examples where they
  materially affect a task.

The automated locale check verifies that translated files exist and contain
content. It cannot judge translation quality or whether a technical explanation
is semantically accurate; review those manually.

## Phase 3: Audit the implementation for undocumented features

Review current source files rather than inferring behavior from issue titles or
workflow names. At minimum, inspect:

- `packages/cli/src/commands/` for user-facing commands and subcommands.
- `packages/cli/src/config/settingsSchema.ts` for setting names, defaults,
  descriptions, options, and restart requirements.
- `packages/cli/src/ui/` for dialogs, sidebar items, keyboard shortcuts, and
  visible status information.
- `packages/core/src/tools/` for built-in tool names, parameters, permissions,
  and execution behavior.
- `packages/core/src/providers/` for provider IDs, authentication, model
  discovery, and provider-specific limitations.
- `packages/core/src/sandbox/`, `packages/cli/src/remote/`,
  `packages/cli/src/connectors/`, and `packages/core/src/mcp/` when those
  subsystems change.
- `scripts/`, `packaging/`, and `.github/workflows/` for installation,
  packaging, release, and documentation-build behavior.

Review recent entries in `CHANGELOG.md` and compare them with the current
source and all relevant public pages. A feature is not adequately documented
merely because its implementation is mentioned in the changelog.

For each customer-facing gap, record:

1. The exact source file and symbol or behavior that proves the feature exists.
2. The public page that should document it, or the new page that is needed.
3. The missing user information: setup, requirements, defaults, limitations,
   security boundaries, examples, or troubleshooting.
4. The English, Bengali, and Hindi pages that need to change.

## Phase 4: Validate the documentation set

Run the documentation checks from the repository root and documentation folder:

```bash
npm ci --ignore-scripts
npm run schema:settings -- --check
npm run docs:settings -- --check
npm run docs:keybindings -- --check
cd docs
npm ci
npm run check:docs
npm run generate
```

Review generated output and inspect the static site before submitting. A
successful Markdown check does not prove that a command example works or that a
translation is accurate.

## Phase 5: Report and fix findings

Create an audit report with:

- Audited commit and date.
- Findings grouped by severity.
- Exact paths and source evidence.
- User impact and a concrete correction.
- Required locale updates.
- Validation commands and their actual results.

Fix related pages together. Add a new page only when the existing information
architecture has no suitable home. Update generated references through their
source generators; do not edit generated regions by hand. If a generated
reference changes, update the translated pages and verify that all locale paths
remain in parity.
