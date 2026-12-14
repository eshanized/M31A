# M31A Native Packaging & Distribution Architecture

This directory houses the cross-platform native installer definitions for
**M31A**. Packaging consumes the compiled SEA binary staging output
(`dist/<target>/`) non-destructively and emits OS-native installers and archives
under `dist/installers/<target>/`.

Nothing in this layer modifies M31A's TypeScript runtime, agent loop, sandbox
enforcement, npm distribution, or Node.js Single Executable Application
(`sea/sea-launch.cjs`) behavior.

---

## 1. Audited SEA Runtime Architecture

M31A builds standalone executables via
[`scripts/build_binary.js`](../scripts/build_binary.js) on **Node.js 22** in CI
(using `--experimental-sea-config` + `postject` with sentinel fuse
`NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2`;
`--macho-segment-name NODE_SEA` on macOS). Local builds on Node `>=25.5` use
`--build-sea`.

### Embedded vs. external payload

- **Embedded inside the SEA blob (`sea/sea-launch.cjs` + `manifest.json`):**
  - Bundled entry point (`m31a.mjs`) and esbuild JS chunks (including inline
    `web-tree-sitter` & `tree-sitter-bash` WASM via `esbuild-plugin-wasm`).
  - `policies/*.toml` and `sandbox-macos-*.sb` profiles.
  - `builtin/**` skills, `examples/**` extension templates, `docs/**`, and
    `bundled/**` (`chrome-devtools-mcp.mjs`).
  - Host-platform ripgrep binary (`vendor/ripgrep/rg-<platform>-<arch>[.exe]`).
  - Host-platform Lightpanda binary
    (`vendor/lightpanda/lightpanda-<platform>-<arch>`, Linux/macOS only;
    downloaded SHA-256-verified at build time by `scripts/build_binary.js`, plus
    its AGPL-3.0 `LICENSE-lightpanda.txt`).
  - Bundled terminal font (`fonts/CascadiaMonoNF-*.ttf`, Cascadia Mono NF under
    OFL-1.1; vendored in `assets/fonts/cascadia-mono-nf/`, copied to
    `bundle/fonts/` by `scripts/copy_bundle_assets.js`, SHA-256-pinned by
    `scripts/tests/bundled-fonts.test.ts`).
  - Staged native modules: `node_modules/@lydell/*` (`node-pty`) and
    `node_modules/@github/keytar`.
- **Extracted on first run (`sea/sea-launch.cjs`):**
  - Linux / macOS: `$TMPDIR/m31a-runtime-<version>-<user>/` (`0o700` directory
    permissions).
  - Windows: `%LOCALAPPDATA%\M31A\m31a-runtime-<version>-<user>\`.
  - Every file is SHA-256 verified against `manifest.json` before reuse; a
    `sea-boot.cjs` shim bridges ESM `import()` into `m31a.mjs`.
- **Staged alongside the binary in `dist/<target>/`
  (`copyExternalBundleAssets`):**
  - `builtin/`, `bundled/`, `docs/`, `examples/`, `vendor/`, `fonts/`, and
    `worker/worker-entry.js`.
  - Fallback asset resolvers in `packages/core/src/tools/get-internal-docs.ts`,
    `packages/core/src/skills/skillManager.ts`, and
    `packages/cli/src/commands/extensions/new.ts` check
    `path.dirname(process.execPath)`, so **all native OS installers deploy the
    complete `dist/<target>/` payload** into a dedicated application directory
    rather than only copying the binary.
- **No external Node.js requirement:** All SEA executables embed Node.js 22.
  External Node.js `>=20.0.0` is only required for `npm install -g m31a`,
  `npx m31a`, and source builds.

---

## 2. Selected Tools & Pinned Versions

| Deliverable                                          | Tooling                                                                          | Pinned Version                                         | Notes                                                                                                  |
| ---------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| Debian `.deb` (`amd64`, `arm64`)                     | `nfpm`                                                                           | `v2.49.0`                                              | Verified by pinned SHA-256 (`Linux_x86_64`: `2afaa5ffb...`, `Linux_arm64`: `d4eee7183...`).            |
| RPM `.rpm` (`x86_64`, `aarch64`)                     | `nfpm`                                                                           | `v2.49.0`                                              | Shares [`packaging/linux/nfpm.yaml.tmpl`](./linux/nfpm.yaml.tmpl) with format-specific overrides.      |
| Arch `.pkg.tar.zst` (`x86_64`)                       | Native `makepkg` + `pacman`                                                      | System `makepkg` in `archlinux:base-devel`             | Built from [`packaging/arch/PKGBUILD.tmpl`](./arch/PKGBUILD.tmpl); validated with `pacman` + `namcap`. |
| **Windows x64** (`win32-x64`)                        | Portable `.exe` & `.zip`                                                         | Windows SDK `signtool` (optional Authenticode signing) | Verified standalone `m31a-vX.Y.Z-win32-x64.exe` (with embedded Ink worker & assets) + full `.zip`.     |
| macOS `.pkg` & `.dmg` (`darwin-x64`, `darwin-arm64`) | Apple `pkgbuild`, `productbuild`, `hdiutil`, `codesign`, `notarytool`, `stapler` | Xcode CLT on GitHub macOS runners                      | Component + distribution PKG installing `/usr/local/lib/m31a/` + `/usr/local/bin/m31a` symlink.        |

---

## 3. Supported Targets, Deliverables & Install Layouts

| OS / Arch                                | Release Artifacts                                                                                                            | Installed Layout                                                                                                                                                          |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Windows x64** (`win32-x64`)            | `m31a-vX.Y.Z-win32-x64.exe` _(verified standalone)_<br>`m31a-vX.Y.Z-win32-x64.zip`                                           | Self-extracting SEA binary (`%LOCALAPPDATA%\M31A\m31a-runtime-...`) or extracted `.zip` payload folder.                                                                   |
| **Windows MSI** (`win32-x64`)            | `m31a-vX.Y.Z-win32-x64.msi` (stable releases only)                                                                           | Per-machine install to `C:\Program Files\M31A` with system PATH entry and Add/Remove Programs registration; signed with the same `WINDOWS_PFX_*` secrets when configured. |
| **Windows Chocolatey** (`m31a`)          | `m31a-<version>.nupkg` pushed to chocolatey.org (`choco install m31a`)                                                       | Downloads the verified release ZIP (SHA-256 checked against `SHA256SUMS.txt`), extracts the payload to the Chocolatey tools directory, and shims `m31a` onto PATH.        |
| **macOS Intel** (`darwin-x64`)           | `m31a-vX.Y.Z-darwin-x64.pkg`<br>`m31a-vX.Y.Z-darwin-x64.dmg`<br>`m31a-vX.Y.Z-darwin-x64.tar.gz`                              | `/usr/local/lib/m31a/{m31a,...}` + symlink `/usr/local/bin/m31a` -> `/usr/local/lib/m31a/m31a`.                                                                           |
| **macOS Apple Silicon** (`darwin-arm64`) | `m31a-vX.Y.Z-darwin-arm64.pkg`<br>`m31a-vX.Y.Z-darwin-arm64.dmg`<br>`m31a-vX.Y.Z-darwin-arm64.tar.gz`                        | `/usr/local/lib/m31a/{m31a,...}` + symlink `/usr/local/bin/m31a` -> `/usr/local/lib/m31a/m31a`.                                                                           |
| **Linux x86_64** (`linux-x64`)           | `m31a_VERSION_amd64.deb`<br>`m31a-VERSION.x86_64.rpm`<br>`m31a-VERSION-x86_64.pkg.tar.zst`<br>`m31a-vX.Y.Z-linux-x64.tar.gz` | `/usr/lib/m31a/{m31a,...}` + symlink `/usr/bin/m31a` -> `/usr/lib/m31a/m31a` + license in `/usr/share/licenses/m31a/LICENSE`.                                             |
| **Linux ARM64** (`linux-arm64`)          | `m31a_VERSION_arm64.deb`<br>`m31a-VERSION.aarch64.rpm`<br>`m31a-vX.Y.Z-linux-arm64.tar.gz`                                   | `/usr/lib/m31a/{m31a,...}` + symlink `/usr/bin/m31a` -> `/usr/lib/m31a/m31a` + license in `/usr/share/licenses/m31a/LICENSE`.                                             |

_(Arch ARM64 is intentionally omitted because no verified native `aarch64` Arch
Linux runner is configured in CI.)_

---

## 4. Compatibility & Runtime Dependencies

Inspected directly against the released Node 22 SEA binary (`readelf -d`,
`objdump -T`, `ldd`, `file`) and prebuilt native modules:

- **Linux libc baseline:** Dynamically links `libc.so.6` (`GLIBC_2.28` max
  symbol version), `libstdc++.so.6`, `libgcc_s.so.1`, `libdl.so.2`, `libm.so.6`,
  `libpthread.so.0`. Compatible with **Debian 11+, Ubuntu 20.04+,
  RHEL/Rocky/Alma 8+, Fedora, and Arch Linux**.
- **Unsupported Linux environments:** **Alpine / musl** systems are
  incompatible; `.apk` packages are intentionally not generated.
- **Bundled `ripgrep`:** `rg-linux-x64` is static-pie linked; `rg-linux-arm64`,
  `rg-darwin-*`, and `rg-win32-x64.exe` are native binaries extracted cleanly
  into the SEA runtime directory.
- **Native `.node` modules:**
  - `@lydell/node-pty` (`pty.node`): requires `GLIBC_2.28` / `libutil.so.1` /
    `libstdc++` on Linux; falls back cleanly to non-PTY child processes if
    unavailable.
  - `@github/keytar` (`keytar.node`): dynamically links `libsecret-1.so.0` and
    `libglib-2.0.so.0` on Linux; falls back cleanly to M31A encrypted file
    credential storage when `libsecret` / D-Bus is absent.
- **Declared OS package dependencies:**
  - `.deb`: `Depends: libc6 (>= 2.28), libstdc++6`;
    `Recommends: git, libsecret-1-0`; `Suggests: docker.io | podman`.
  - `.rpm`: `Requires: glibc >= 2.28, libstdc++`; `Recommends: git, libsecret`;
    `Suggests: docker | podman`.
  - Arch: `depends=('glibc' 'gcc-libs')`;
    `optdepends=('git', 'libsecret', 'docker', 'podman')`.
  - **No package declares Node.js as a runtime dependency.**

---

## 5. Signing, Notarization & Known Limitations

- **macOS (`scripts/packaging/build-macos-installer.mjs`):**
  - When `APPLE_IDENTITY` (or `MACOS_APP_SIGN_IDENTITY`) and
    `MACOS_INSTALLER_IDENTITY` + Apple notary secrets (`APPLE_ID` +
    `APPLE_APP_SPECIFIC_PASSWORD` + `APPLE_TEAM_ID`, or `APPLE_API_KEY_P8` +
    `APPLE_API_KEY_ID` + `APPLE_API_ISSUER_ID`) are configured, M31A signs
    binaries with Hardened Runtime, signs the `.pkg` / `.dmg`, submits via
    `xcrun notarytool submit --wait`, and staples via `xcrun stapler staple`.
  - Partial/invalid signing configuration fails the job immediately (`fail-fast`
    rather than silently publishing an unverified build). When signing secrets
    are omitted, an explicitly unsigned build is produced and reported.
- **Windows (`scripts/packaging/build-windows-installer.mjs`):**
  - Signing happens at a single point in the `package_windows` release job. When
    `WINDOWS_PFX_BASE64` and `WINDOWS_PFX_PASSWORD` repository secrets are
    configured, the staged `m31a.exe` is signed via `signtool` (SHA-256 +
    RFC3161 timestamp), verified with `signtool verify /pa`, and repacked into
    the published `m31a-<tag>-win32-x64.zip` so both the standalone `.exe` and
    the `.exe` inside the ZIP are signed. The temporary `.pfx` is written
    outside the repo and deleted in a `finally` block. The binary build job
    (`scripts/build_binary.js`) never falls back to `signtool /a`; without a
    configured certificate it leaves its transport payload unsigned.
  - Without secrets, unsigned artifacts are produced and reported, and Windows
    shows them as "unknown publisher". To publish as a known publisher,
    provision a code-signing certificate (OV/EV from a public CA, or Azure
    Trusted Signing), base64-encode the `.pfx`, and store it as the
    `WINDOWS_PFX_BASE64` / `WINDOWS_PFX_PASSWORD` repository secrets; the
    release test step then requires valid Authenticode signatures
    (`-ExpectSigned`) on both artifacts. SmartScreen reputation still applies to
    newly signed OV certificates until download volume builds trust; EV and
    Azure Trusted Signing identities are trusted immediately.
- **Chocolatey (`packaging/chocolatey/`):** the `package_chocolatey` release job
  stamps the template with the release version, ZIP download URL, and SHA-256
  from `SHA256SUMS.txt` (`scripts/packaging/build-chocolatey-package.ps1`),
  packs it with `choco pack`, and pushes to chocolatey.org when the
  `CHOCOLATEY_API_KEY` secret is configured (best-effort otherwise; the `.nupkg`
  is always uploaded as a workflow artifact). Stable releases only.
- **Linux packages:** Verified via release-wide `SHA256SUMS.txt`. Per-repo
  APT/DNF GPG signing (`dpkg-sig` / `rpmsign`) is not configured until an
  official hosted APT/RPM repo keypair is provisioned.
- **Terminal font:** Linux `.deb`/`.rpm` install Cascadia Mono NF to
  `/usr/share/fonts/truetype/m31a/` and Arch to `/usr/share/fonts/TTF/m31a/`
  (previous-release payloads without `fonts/` rebuild without the entry — see
  `renderNfpmConfig` in `scripts/packaging/metadata.mjs`). macOS payloads ship
  `fonts/` under `/usr/local/lib/m31a/fonts/` for manual installation. On
  Windows the first interactive run auto-installs the embedded fonts per-user
  (`%LOCALAPPDATA%\Microsoft\Windows\Fonts` + `HKCU` registration, opt out with
  `M31A_NO_FONT_INSTALL=1`) and prints the Windows Terminal `font.face` snippet;
  M31A never edits `settings.json`. Users must select `Cascadia Mono NF` in
  their terminal profile and restart the terminal for the glyphs to appear.

---

## 6. Automated & Real Installer Verification Strategy

1. **Unit tests (`scripts/tests/packaging.test.ts`):** Validates version
   normalization (`~` pre-release precedence vs final releases for
   `deb`/`rpm`/`arch`), architecture mapping, payload checks, previous-release
   selection, and deterministic filenames across all targets.
2. **Real container/runner install suites:**
   - **Debian (`.deb`):** `dpkg -I`, `dpkg -c`, `apt-get install -y`,
     `m31a --version`, `m31a --help` from `/tmp`, version upgrade,
     `apt-get remove --purge`, verify zero leftover files and `~/.m31a`
     preserved.
   - **RPM (`.rpm`):** `rpm -qip`, `rpm -qlp`, `dnf install -y`,
     `m31a --version`, `m31a --help` from `/tmp`, upgrade, `dnf remove -y`,
     cleanup verification.
   - **Arch (`.pkg.tar.zst`):** Build via `makepkg`, `namcap`,
     `pacman -U --noconfirm`, `m31a --version`, `m31a --help`, upgrade,
     `pacman -Rns --noconfirm`, cleanup verification.
   - **Windows (`.exe` + `.zip`):** Verify solo `m31a.exe` in a path with spaces
     (CLI `--version`, `--help`, Ink worker IPC, extracted SEA runtime assets +
     self-healing recovery), test in-place upgrade from the previous release
     `.exe`, and verify extracted `.zip` execution with Node.js stripped from
     `PATH`.
   - **macOS (`.pkg` + `.dmg`):** Verify `hdiutil attach`, check `.pkg` inside
     mounted volume, `installer -pkg ... -target /`, verify `m31a --version` &
     `--help` from `/tmp`, check
     `pkgutil --pkg-info org.tonmoyinfrastructure.m31a.cli`, verify uninstall
     cleanup leaves `~/.m31a` intact.
