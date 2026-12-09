# Vendored Lightpanda binary (build-time download)

This directory holds the host Lightpanda browser binary bundled into
SEA/installer builds for the `web_fetch` rendering backend, mirroring how
ripgrep is vendored under `../ripgrep/`.

Unlike ripgrep, Lightpanda binaries are **not checked into git** (each is 75–95
MB). They are downloaded on demand and gitignored:

```console
npm run download:lightpanda              # all targets (linux/darwin x64/arm64)
npm run download:lightpanda -- --host-only
```

`scripts/download-lightpanda-binaries.mjs` pins upstream release **1.0.7** from
[lightpanda-io/browser](https://github.com/lightpanda-io/browser/releases/tag/1.0.7)
and verifies every download against the release SHA-256 digests before use.
`scripts/build_binary.js` ensures the host binary is present (unless
`SKIP_LIGHTPANDA_DOWNLOAD=true`) and embeds it as
`vendor/lightpanda/lightpanda-<platform>-<arch>` in the SEA bundle.

Runtime resolution (`lightpanda-renderer.ts`): for the default bare executable
name `lightpanda`, a bundled binary in this directory (or the SEA
`vendor/lightpanda/` equivalent) is preferred over `PATH`; an explicit
configured path is always honored as-is. Builds without a bundled binary
(npm/source installs, Windows) fall back to a PATH-installed `lightpanda` or
report it missing — Windows has no native Lightpanda binary (WSL2 only).

## License

Lightpanda is third-party software licensed under **AGPL-3.0**; see
[LICENSE-lightpanda.txt](./LICENSE-lightpanda.txt) (verbatim upstream text,
shipped alongside the binary in distributions). It runs as a separate subprocess
invoked over its CLI. Corresponding source is available from the upstream
repository at the pinned release tag:
<https://github.com/lightpanda-io/browser/tree/1.0.7>.

## Upgrading

Bump `LIGHTPANDA_VERSION` and the pinned `sha256` digests in
`scripts/download-lightpanda-binaries.mjs` (from the new release's asset
digests), re-run the download script, refresh `LICENSE-lightpanda.txt` from the
new tag, and re-run the Lightpanda smoke tests.
