---
title: Installation
description: Install M31A from npm, GitHub Releases, standalone binaries, or source.
---

- **Native OS installers & SEA binaries**: No preinstalled Node.js required.
  On Linux, GNU `glibc >= 2.28` is required (Debian 11+, Ubuntu 20.04+,
  RHEL/Rocky 9+, Arch Linux; Alpine/musl is not supported).
- **npm / `npx` / source installs**: **Node.js `>=20.0.0`**. Check your version
  with `node --version`; the repository pins Node `20` in `.nvmrc`.

## Run without installing

```bash
npx m31a
```

This downloads the latest published package into the npm cache and launches the
interactive terminal UI. Add `--yes` to the `npx` invocation if you want to skip
the one-time install prompt in automation.

## Install globally via npm

```bash
npm install -g m31a
m31a --version
```

The `m31a` executable is provided by the bundled entry point `bundle/m31a.js`.
The published npm package contains only `bundle/`, `README.md`, and `LICENSE`.

## Native installers & GitHub Releases

[GitHub Releases](https://github.com/eshanized/M31A/releases) publishes
OS-native installers, Node.js Single Executable Application (SEA) archives, and
`SHA256SUMS.txt` (no preinstalled Node.js runtime required):

| Platform | Native Installers | Standalone Archive |
| --- | --- | --- |
| Windows x64 | `m31a-vX.Y.Z-win32-x64.msi`, portable `.exe` (when solo execution is verified) | `m31a-vX.Y.Z-win32-x64.zip` |
| macOS Apple Silicon | `m31a-vX.Y.Z-darwin-arm64.pkg`, `m31a-vX.Y.Z-darwin-arm64.dmg` | `m31a-vX.Y.Z-darwin-arm64.tar.gz` |
| macOS Intel x64 | `m31a-vX.Y.Z-darwin-x64.pkg`, `m31a-vX.Y.Z-darwin-x64.dmg` | `m31a-vX.Y.Z-darwin-x64.tar.gz` |
| Linux x86_64 | `m31a_<ver>_amd64.deb`, `m31a-<ver>.x86_64.rpm`, `m31a-<ver>-x86_64.pkg.tar.zst` | `m31a-vX.Y.Z-linux-x64.tar.gz` |
| Linux ARM64 | `m31a_<ver>_arm64.deb`, `m31a-<ver>.aarch64.rpm` | `m31a-vX.Y.Z-linux-arm64.tar.gz` |

### Verify checksums

Download the installer along with `SHA256SUMS.txt`:

```bash
# Linux
sha256sum -c SHA256SUMS.txt --ignore-missing

# macOS
shasum -a 256 -c SHA256SUMS.txt --ignore-missing
```

```powershell
# Windows (PowerShell)
Get-FileHash .\m31a-vX.Y.Z-win32-x64.msi -Algorithm SHA256
```

### Install, upgrade, and uninstall

**Debian / Ubuntu (`.deb`)**

```bash
sudo apt install ./m31a_0.2.4_amd64.deb
m31a --version
sudo apt remove m31a
```

**Fedora / RHEL / Rocky Linux (`.rpm`)**

```bash
sudo dnf install ./m31a-0.2.4.x86_64.rpm
m31a --version
sudo dnf remove m31a
```

**Arch Linux (`.pkg.tar.zst`)**

```bash
sudo pacman -U ./m31a-0.2.4-x86_64.pkg.tar.zst
m31a --version
sudo pacman -Rns m31a
```

**macOS (`.pkg` / `.dmg`)**

Run the `.pkg` installer interactively or from Terminal (installs under
`/usr/local/lib/m31a` and links `/usr/local/bin/m31a`), or mount the `.dmg` and
open `M31A-v0.2.4-darwin-<arch>.pkg`:

```bash
sudo installer -pkg m31a-v0.2.4-darwin-arm64.pkg -target /
m31a --version
```

**Windows (`.msi`)**

Run `m31a-v0.2.4-win32-x64.msi` interactively or quietly from an elevated shell
(installs under `C:\Program Files\M31A` and updates the system `PATH`; open a
new terminal session to pick up `PATH`):

```powershell
msiexec /i m31a-v0.2.4-win32-x64.msi /qn
m31a --version
msiexec /x m31a-v0.2.4-win32-x64.msi /qn
```

Release workflows automatically sign Windows binaries/MSIs and sign + notarize
macOS binaries/PKGs/DMGs when repository signing secrets are configured. When
installing an unsigned build, follow your OS Gatekeeper or SmartScreen approval
prompt after verifying `SHA256SUMS.txt`.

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

The image tag is `ghcr.io/eshanized/m31a-sandbox:0.2.4`. Default builds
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
