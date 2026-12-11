---
title: Engineering Workspace workflow
description: Initialize .m31a/.space/, run discovery and consistency checks, review plans, verify changes with fingerprints, and record human acceptance.
---

This tutorial walks through a complete **M31A Engineering Workspace** lifecycle
in a Git repository: initializing `.m31a/.space/`, running consistency and
staleness checks, validating changes with deterministic fingerprints, and
recording human acceptance.

## Prerequisites

- M31A `0.2.5` installed and authenticated (see
  [Installation](/en/getting-started/installation) and
  [Authentication](/en/getting-started/authentication)).
- A Git repository with a passing test or lint command.

## Step 1: Discover repository signals

Before writing any workspace documents, inspect what M31A detects directly from
your repository manifests, languages, frameworks, and test scripts:

```bash
m31a space discover --depth standard
```

Use `--depth lightweight` for quick checks or `--depth comprehensive` on large
monorepos. Add `--json` when scripting.

## Step 2: Initialize `.m31a/.space/`

Create the version-controllable `.m31a/.space/` structure safely while
preserving any existing `.m31a/` configuration (`settings.json`, `commands/`,
`skills/`, `policies/`):

```bash
m31a space init --depth standard --goal "Harden API error handling and tests"
```

Check the generated layout and summary:

```bash
m31a space status
```

Inside an interactive session, you can also run `/space` to open the 4-tab
**Engineering Workspace** dialog (`Overview`, `Specs & ADRs`,
`Delivery & Tasks`, `Quality & Acceptance`).

## Step 3: Check consistency across specs

Verify that links, requirements, TRD mappings, architecture file references, and
Work Packages agree:

```bash
m31a space consistency
```

Any broken path or unmapped requirement is reported with its severity and
affected documents.

## Step 4: Review a plan independently

If you have drafted a Markdown implementation plan (for example
`.m31a/tmp/plan.md`), run bounded independent review against your workspace
specifications:

```bash
m31a space plan-review .m31a/tmp/plan.md
```

When `.m31a/.space/` is initialized in an interactive session, exiting Plan Mode
with `exit_plan_mode` runs this review automatically.

## Step 5: Run fingerprinted verification

Execute a real verification command and attach its cryptographic fingerprint to
the runtime store:

```bash
m31a space verify --name unit-tests -- npm test
```

If you later edit a source or test file covered by the fingerprint, M31A marks
the previous verification record as stale:

```bash
m31a space stale
```

Stale validations must be re-run before a task or milestone can be treated as
verified.

## Step 6: Record explicit human acceptance

Once checks pass and you have reviewed the diff, record a human acceptance
decision:

```bash
m31a space accept milestone MS-1 accepted \
  --reviewer "alice" \
  --rationale "All unit tests pass after final edits and spec links match."
```

If criteria remain unmet, record `changes_requested` or `partially_accepted`
with `--unmet` flags — M31A automatically creates gap-closure Work Packages so
nothing falls through the cracks.

## Next steps

- Read the [Engineering Workspace guide](/en/guides/engineering-workspace) for
  all `space_query`, `space_manage`, and `space_validate` actions.
- Read [Engineering lifecycle](/en/concepts/engineering-lifecycle) for the
  underlying architecture and state machine.
