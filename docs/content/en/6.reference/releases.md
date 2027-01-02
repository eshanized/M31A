---
title: Releases
description: Published M31A versions and links to official release notes and artifacts.
---

M31A is released through
[GitHub Releases](https://github.com/eshanized/M31A/releases). Each release
publishes source archives, bundle archives, OS-native installers (`.pkg`,
`.dmg`, `.deb`, `.rpm`, `.pkg.tar.zst`), cross-platform standalone SEA binaries
(including portable Windows `.exe`), and a `SHA256SUMS.txt` checksum file.

## Recent versions

| Version | Published | Release notes |
| --- | --- | --- |
| `v2.8.0` | 2027-01-02 | [Changelog](https://github.com/eshanized/M31A/blob/master/CHANGELOG.md) |
| `v2.7.1` | 2026-12-29 | [Notes](https://github.com/eshanized/M31A/releases/tag/v2.7.1) |
| `v2.7.0` | 2026-12-26 | [Notes](https://github.com/eshanized/M31A/releases/tag/v2.7.0) |
| `v2.6.4` | 2026-12-24 | [Notes](https://github.com/eshanized/M31A/releases/tag/v2.6.4) |
| `v2.6.3` | 2026-12-22 | [Notes](https://github.com/eshanized/M31A/releases/tag/v2.6.3) |
| `v2.6.2` | 2026-12-22 | [Notes](https://github.com/eshanized/M31A/releases/tag/v2.6.2) |
| `v2.6.1` | 2026-12-21 | [Notes](https://github.com/eshanized/M31A/releases/tag/v2.6.1) |
| `v2.6.0` | 2026-12-19 | [Notes](https://github.com/eshanized/M31A/releases/tag/v2.6.0) |
| `v2.5.1` | 2026-12-14 | [Notes](https://github.com/eshanized/M31A/releases/tag/v2.5.1) |
| `v0.2.5` | 2026-12-11 | [Notes](https://github.com/eshanized/M31A/releases/tag/v0.2.5) |
| `v0.2.4` | 2026-12-07 | [Notes](https://github.com/eshanized/M31A/releases/tag/v0.2.4) |
| `v0.2.3` | 2026-12-05 | [Notes](https://github.com/eshanized/M31A/releases/tag/v0.2.3) |
| `v0.2.2` | 2026-12-03 | [Notes](https://github.com/eshanized/M31A/releases/tag/v0.2.2) |
| `v0.2.1` | 2026-12-02 | [Notes](https://github.com/eshanized/M31A/releases/tag/v0.2.1) |
| `v0.2.0` | 2026-11-30 | [Notes](https://github.com/eshanized/M31A/releases/tag/v0.2.0) |
| `v0.1.15` | 2026-11-14 | [Notes](https://github.com/eshanized/M31A/releases/tag/v0.1.15) |
| `v0.1.14` | 2026-11-07 | [Notes](https://github.com/eshanized/M31A/releases/tag/v0.1.14) |
| `v0.1.13` | 2026-11-01 | [Notes](https://github.com/eshanized/M31A/releases/tag/v0.1.13) |
| `v0.1.12` | 2026-10-23 | [Notes](https://github.com/eshanized/M31A/releases/tag/v0.1.12) |
| `v0.1.11` | 2026-10-21 | [Notes](https://github.com/eshanized/M31A/releases/tag/v0.1.11) |
| `v0.1.10` | 2026-10-19 | [Notes](https://github.com/eshanized/M31A/releases/tag/v0.1.10) |
| `v0.1.9` | 2026-10-15 | [Notes](https://github.com/eshanized/M31A/releases/tag/v0.1.9) |
| `v0.1.8` | 2026-10-13 | [Notes](https://github.com/eshanized/M31A/releases/tag/v0.1.8) |
| `v0.1.7` | 2026-10-11 | [Notes](https://github.com/eshanized/M31A/releases/tag/v0.1.7) |

The npm package version currently documented here is `2.8.0`. Always prefer the
official release notes for the definitive change list of a given tag.

## Artifact types

- **npm package** — `m31a`, installed with `npm install -g m31a` or `npx m31a`.
- **Native OS installers & executables** — standalone portable `.exe`
  (Windows x64), `.pkg` & `.dmg` (macOS Apple Silicon & Intel), `.deb` & `.rpm`
  (Linux x86_64 & ARM64), and Arch Linux `.pkg.tar.zst` (x86_64), requiring no
  preinstalled Node.js.
- **Source tarballs** — generated from repository tags.
- **Bundle archives** — the esbuild-bundled CLI plus assets.
- **SEA archives** — standalone single-executable archives for Linux
  (`x64`/`arm64`), macOS (`arm64`/`x64`), and Windows (`x64`).
- **Sandbox image** — `ghcr.io/eshanized/m31a-sandbox:2.8.0`.

## Verifying downloads

```bash
sha256sum -c SHA256SUMS.txt --ignore-missing
sudo apt install ./m31a_2.8.0_amd64.deb
m31a --version
```

## Upgrade checklist

1. Read the linked release notes for breaking changes.
2. Check `m31a --version` after upgrading.
3. Re-run `m31a --list-models` if model routing changed.
4. Rebuild custom sandbox images with `npm run build:all` when the sandbox tag
   changes.

## Next steps

See [Installation](/en/getting-started/installation) for install methods and
[Architecture](/en/reference/architecture) for the build and release pipeline.
