---
title: Installation
description: Install M31A from npm, GitHub Releases, standalone binaries, or source.
---

M31A requires **Node.js `>=20.0.0`**. Check your version with `node --version`;
the repository pins Node `20` in `.nvmrc`.

## Run without installing

```bash
npx m31a
```

This downloads the latest published package into the npm cache and launches the
interactive terminal UI. Add `--yes` to the `npx` invocation if you want to skip
the one-time install prompt in automation.

## Install globally

```bash
npm install -g m31a
m31a --version
```

The `m31a` executable is provided by the bundled entry point `bundle/m31a.js`.
The published npm package contains only `bundle/`, `README.md`, and `LICENSE`.

## GitHub Releases

[GitHub Releases](https://github.com/eshanized/M31A/releases) publishes:

- versioned source tarballs,
- standalone bundle archives,
- cross-platform **single-executable application (SEA)** binaries for
  `linux-x64`, `linux-arm64`, `darwin-arm64`, `darwin-x64`, and `win32-x64`,
  plus a `SHA256SUMS` file.

Download the asset for your platform, verify the checksum, then place the
binary on your `PATH`. For example, on Linux:

```bash
sha256sum -c SHA256SUMS --ignore-missing
chmod +x m31a-linux-x64
sudo mv m31a-linux-x64 /usr/local/bin/m31a
```

## Build from source

Use this path when you want to modify M31A or run the latest `master` code.

```bash
git clone https://github.com/eshanized/M31A.git
cd M31A
npm install
npm run build
npm start
```

`npm run build` compiles every workspace. `npm start` runs `scripts/start.js` in
development mode. To produce the bundled CLI entry point used by the npm
package, run `npm run bundle`.

### Optional sandbox image

If you plan to use container-based sandboxing, build the sandbox image too:

```bash
npm run build:all
```

The image tag is `ghcr.io/eshanized/m31a-sandbox:0.2.2`. Default builds
(`npm run build`) do not rebuild it.

## Verify the installation

```bash
m31a --version
m31a --help
m31a --list-models
```

`--list-models` requires valid authentication; see
[Authentication](./authentication.md).

## Shell completion and aliases

The CLI is built with yargs and supports its standard option parsing. A common
convenience alias when running from source is:

```bash
alias m31a="node /path/to/M31A/packages/cli"
```

## Troubleshooting installation

- **`node: bad option` or syntax errors** — upgrade to Node.js 20 or newer.
- **Permission errors during global install** — use a Node version manager such
  as [nvm](https://github.com/nvm-sh/nvm) instead of `sudo`.
- **Missing optional native modules** — `node-pty` and `@github/keytar` are
  optional dependencies. M31A falls back to non-PTY shell execution and file
  storage when they are unavailable.
- **Workspace trust warning on first run** — expected behavior. See
  [Sandboxing](../guides/sandboxing.md).

## Optional Lightpanda backend for WebFetch

M31A does not bundle or automatically download Lightpanda. To enable
JavaScript-rendered HTML extraction in `web_fetch`, install Lightpanda
separately from the
[official Lightpanda installation instructions](https://github.com/lightpanda-io/browser#install)
and make sure `lightpanda` is on your `PATH` (or set
`web.lightpanda.executable` in `settings.json`).

- **Supported platforms:** Linux (`x86_64`, `aarch64` with glibc; musl/Alpine
  and older glibc systems are not compatible with prebuilt Linux binaries) and
  macOS (`x86_64`, `aarch64`).
- **Windows:** Lightpanda provides no native Windows binary; run M31A inside
  WSL2 to use Lightpanda, or set `web.renderer` to `"http"`.
- **When omitted:** In the default `web.renderer: "auto"` mode, M31A continues
  working over HTTP when Lightpanda is not installed.
- **Licensing:** Lightpanda is independent third-party software licensed under
  [AGPL-3.0](https://github.com/lightpanda-io/browser/blob/main/LICENSE).

## Next steps

Continue with [Authentication](./authentication.md), then the
[quickstart](./quickstart.md).
