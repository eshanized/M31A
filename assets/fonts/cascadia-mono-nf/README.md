# Bundled terminal font: Cascadia Mono NF

M31A's terminal UI renders Unicode symbols (block/quadrant logo, braille
spinner, geometric shapes, arrows) and may display Nerd Font icons in tool
output. Windows Terminal's default profiles use Cascadia Mono, which lacks Nerd
Font (Private Use Area) icons. To make the UI render correctly out of the box,
M31A bundles the official **Cascadia Mono NF** static fonts:

| File                            | Face                         | SHA-256                                                            |
| ------------------------------- | ---------------------------- | ------------------------------------------------------------------ |
| `CascadiaMonoNF-Regular.ttf`    | Cascadia Mono NF             | `5b3f4f3d6c1259fb42c13f0afc9747dcc82ccb80b046c06b6c04efbc8592e4a4` |
| `CascadiaMonoNF-Bold.ttf`       | Cascadia Mono NF Bold        | `aff0acfe4985a282243fef303465b5fc1b838cfce0f74f9582276ce5750153f0` |
| `CascadiaMonoNF-Italic.ttf`     | Cascadia Mono NF Italic      | `50f63053f0937e03c5388f717e7abd27de5c9d95e3a2ef7899261222b5c30f76` |
| `CascadiaMonoNF-BoldItalic.ttf` | Cascadia Mono NF Bold Italic | `8e7b311fec0898375c62cf5abe36a7fea296982a38943317fc6afc8448d2dcee` |

- **Upstream:** <https://github.com/microsoft/cascadia-code> release `v2407.24`,
  asset `CascadiaCode-2407.24.zip` (`ttf/static/CascadiaMonoNF-*.ttf`),
  extracted unmodified. The release archive SHA-256 is
  `e67a68ee3386db63facb9054bd196ea752bc6a4ebb4df35adce6733da50c8474`.
- **License:** SIL Open Font License 1.1 — see `LICENSE-OFL.txt`. OFL permits
  bundling/redistribution with any software provided the copyright notice and
  license accompany every copy.
- **Upgrade:** download the new release archive, verify its SHA-256, replace the
  four `.ttf` files, update the table above, and update the pinned digests in
  `scripts/tests/bundled-fonts.test.ts`.

## How the font is shipped

- `scripts/copy_bundle_assets.js` copies this directory to `bundle/fonts/` (npm
  package and bundle tarball).
- `scripts/build_binary.js` embeds `bundle/fonts/` into the SEA binary
  (extracted to `<runtime>/fonts/` on first run) and copies it alongside the
  binary in `dist/<target>/fonts/`.
- Linux `.deb`/`.rpm` install the fonts to `/usr/share/fonts/truetype/m31a/`;
  Arch installs to `/usr/share/fonts/TTF/m31a/`.
- On Windows, the first interactive run auto-installs the fonts per-user (no
  administrator rights) unless `M31A_NO_FONT_INSTALL=1` is set. M31A never edits
  Windows Terminal `settings.json`; it prints the
  `"font": { "face": "Cascadia Mono NF" }` snippet to paste when the font was
  just installed. Restart Windows Terminal after installing/selecting the font.

## Manual installation

- Windows (per-user, no admin): run `install-fonts.ps1` from this directory.
- Linux (per-user): run `install-fonts.sh` (installs to
  `~/.local/share/fonts/m31a/` and refreshes the font cache).
- macOS (per-user): run `install-fonts.sh` (installs to `~/Library/Fonts/`).

Color emoji codepoints are intentionally not covered by this monospaced font.
M31A uses verified Nerd Font glyphs bundled in Cascadia Mono NF by default
(`ui.iconMode: "nerd-font"`), and provides an `"ascii"` compatibility mode
(`ui.iconMode: "ascii"` or `M31A_ICON_MODE=ascii`) for terminals where a Nerd
Font is not configured.
