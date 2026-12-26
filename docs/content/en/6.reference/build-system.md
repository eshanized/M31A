---
title: Build system
description: How M31A compiles workspaces, bundles the CLI, builds sandbox images, and produces release artifacts.
---

M31A builds with plain Node scripts, TypeScript project references, and esbuild.
There is no separate monorepo build tool: `npm run build` drives
`scripts/build.js`, which compiles each npm workspace.

## Build commands

| Command | Effect |
| --- | --- |
| `npm run build` | Compile all workspaces via `scripts/build.js`. |
| `npm run build:packages` | Run the build script of each workspace. |
| `npm run bundle` | Generate commit info, build browser MCP assets, run `esbuild.config.js`, copy bundle assets. |
| `npm run build:all` | `npm run build` plus the sandbox image. |
| `npm run build:sandbox` | Build the container sandbox via `scripts/build_sandbox.js`. |
| `npm run build:binary` | Produce a SEA binary via `scripts/build_binary.js`. |
| `npm run generate` | Generate git commit information used by the build. |
| `npm run transparency:generate` | Generate dependency inventory, CycloneDX 1.6 SBOM, and `THIRD_PARTY_NOTICES.md`. |
| `npm run transparency:validate` | Validate the CycloneDX 1.6 SBOM against the vendored JSON Schema. |
| `npm run transparency:verify-package` | Inspect a packed npm tarball for transparency artifacts and manifest accuracy. |
| `npm run clean` | Remove generated artifacts with `scripts/clean.js`. |
| `npm run preflight` | Clean, install, format, build, lint, typecheck, and test. |

## TypeScript configuration

The root `tsconfig.json` is strict, uses `NodeNext` module resolution, targets
modern ECMAScript, and enables composite project references with the
`react-jsx` transform. Each workspace has its own `tsconfig.json`; imports must
stay within package boundaries (enforced by ESLint).

## Bundling

`esbuild.config.js` bundles `packages/cli/index.ts` into `bundle/m31a.js`, the
npm package's `bin` target, with `splitting: true` and ESM output. It also builds
the Ink worker entry point at `bundle/worker/worker-entry.js` and embeds the
WASM loader. Native modules such as `@lydell/node-pty` and `@github/keytar` are
external.

`scripts/copy_bundle_assets.js` copies Seatbelt `.sb` profiles, core policy TOMLs
into `bundle/policies/`, bundled browser MCP assets, built-in skills into
`bundle/builtin/`, and any root
`docs/` directory. `scripts/build_package.js` also copies root docs into
`packages/core/dist/docs/` when present.

`npm run bundle` first runs `npm run generate`, builds `@m31a/genai`,
`@m31a/core`, and `@m31a/devtools`, and builds the browser MCP assets for core
before invoking esbuild.

## Sandbox image

`npm run build:sandbox` builds `ghcr.io/eshanized/m31a-sandbox:2.7.0` from the
root `Dockerfile`. The container sandbox workflow is documented in
[Sandboxing](/en/guides/sandboxing).

## Single-executable applications

`npm run build:binary` cleans `dist/`, re-bundles the CLI, copies the host
ripgrep binary into `bundle/vendor/ripgrep/`, downloads (unless
`SKIP_LIGHTPANDA_DOWNLOAD=true`) and copies the SHA-256-verified host
Lightpanda binary into `bundle/vendor/lightpanda/`, stages and signs native modules
into `bundle/native_modules/`, and writes a `bundle/manifest.json` with SHA-256
hashes for every embedded file. It then produces `dist/<platform>-<arch>/m31a`
(or `m31a.exe` on Windows).

On Node 25.5 and newer it uses native `node --build-sea`; older versions use
`--experimental-sea-config` and `postject` with the standard SEA sentinel.
macOS binaries are codesigned with `APPLE_IDENTITY`, Windows binaries use
`signtool`, and Linux binaries are unsigned. `SKIP_SIGNING=true` bypasses
signing.

The launcher `sea/sea-launch.cjs` extracts assets to a per-user runtime
directory, verifies each hash, and launches `m31a.mjs`.

The release workflow builds binaries for:

- `linux-x64`
- `linux-arm64`
- `darwin-arm64` (defaults to `macos-26`, overridable via `MACOS_ARM64_RUNNER`; build and packaging run on one consolidated runner)
- `darwin-x64` (`macos-15-intel`)
- `win32-x64` (standalone `.exe`, ZIP, plus stable MSI installer and Chocolatey package)

`sea/sea-launch.cjs` is the launcher bootstrap; `sea/sea-launch.test.js` verifies
it. `SHA256SUMS` is published with each release.

## Generated files

| Path | Generator |
| --- | --- |
| `packages/cli/src/generated/` | Build-time commit information. |
| `packages/core/src/generated/` | Build-time generated sources. |
| `packages/devtools/src/_client-assets.ts` | Embedded client assets. |
| `schemas/settings.schema.json` | `npm run schema:settings`. |

Generated paths are ignored by git and removed by `npm run clean`.

## Dependency transparency and SBOM pipeline

After `npm run bundle`, run the transparency scripts to generate and verify
supply-chain artifacts (output directory defaults to `dist/transparency`, or
`M31A_TRANSPARENCY_OUT_DIR`):

```bash
npm run transparency:generate
npm run transparency:validate
npm run transparency:verify-package
```

`scripts/generate-dependency-transparency.js` reads esbuild metadata
(`bundle/esbuild-cli.meta.json`, `bundle/esbuild-worker.meta.json`, and
`bundle/esbuild-externals.json`) and writes `dependency-inventory.json`,
`sbom/cyclonedx.json` (CycloneDX 1.6), and `THIRD_PARTY_NOTICES.md`.
`scripts/validate-sbom.js` validates the SBOM against the vendored schemas
under `schemas/cyclonedx/`, and `scripts/verify-npm-package.js` verifies the
packed npm tarball.

## Quality gates

- `npm run lint:ci` runs the repository lint driver (`scripts/lint.js`).
- `node scripts/lint.js --check-github-actions-pinning` enforces 40-character
  SHAs for workflow actions.
- `npm run typecheck` checks all workspaces and test projects.
- `npm run test:ci` runs workspace tests, script tests, and SEA launch tests.

See [Testing](/en/contributing/testing) for the full test matrix.

## Next steps

See [Architecture](/en/reference/architecture) for the runtime view and
[Releases](/en/reference/releases) for published artifacts.
