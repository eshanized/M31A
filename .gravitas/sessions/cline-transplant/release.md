# Release status — v0.2.0 re-release

- Commits pushed to `origin/master`: `1ca7b7c8` (11 features + CI fixes),
  `5cff0386` (format/script tests), `1ae5e5f7` (links + clean build), `8e390fac`
  (npm tarball path).
- CI: run `46298046765` on `1ae5e5f7` → success (all required jobs). Links
  workflow `46298046880` → success.
- Tag `v0.2.0` force-moved to `1ae5e5f7` and re-pushed; remote tag object
  `46703741`.
- Release run `46302012019` (tag push): build/tests/bundle/artifacts passed;
  Docker Sandbox published successfully; npm publish failed because
  `npm publish release-assets/...` was parsed as a GitHub spec. Fixed workflow
  in `8e390fac`.
- Release run `46304427344` (workflow_dispatch, dry_run=false):
  build/tests/bundle/artifacts passed; Docker Sandbox published successfully;
  npm publish failed with E403 — token requires a granular access token with
  bypass-2FA enabled. GitHub Release/asset steps did not run because they follow
  npm publish.
- `NPM_TOKEN` secret metadata still shows `updated_at` 2026-11-28; user selected
  "Update NPM_TOKEN secret" and must replace the secret before rerunning.
- Local npm credential is also restricted (E403 on `npm profile get`); no usable
  local token.

Next action after secret update:
`gh workflow run release.yml --ref master -f version=0.2.0 -f npm_channel=latest -f dry_run=false -f skip_tests=false`,
then watch and verify `npm view m31a@0.2.0` and
`gh release view v0.2.0 --json assets`.
