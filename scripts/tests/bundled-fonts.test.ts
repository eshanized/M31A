import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BUNDLED_FONT_FILES,
  renderNfpmConfig,
} from '../packaging/metadata.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const FONTS_DIR = join(REPO_ROOT, 'assets', 'fonts', 'cascadia-mono-nf');

/**
 * Pinned SHA-256 digests of the vendored Cascadia Mono NF static faces
 * (microsoft/cascadia-code v2407.24, ttf/static/CascadiaMonoNF-*.ttf).
 * Bump together with the table in assets/fonts/cascadia-mono-nf/README.md
 * when upgrading the font.
 */
const PINNED_FONT_SHA256: Record<string, string> = {
  'CascadiaMonoNF-Regular.ttf':
    '5b3f4f3d6c1259fb42c13f0afc9747dcc82ccb80b046c06b6c04efbc8592e4a4',
  'CascadiaMonoNF-Bold.ttf':
    'aff0acfe4985a282243fef303465b5fc1b838cfce0f74f9582276ce5750153f0',
  'CascadiaMonoNF-Italic.ttf':
    '50f63053f0937e03c5388f717e7abd27de5c9d95e3a2ef7899261222b5c30f76',
  'CascadiaMonoNF-BoldItalic.ttf':
    '8e7b311fec0898375c62cf5abe36a7fea296982a38943317fc6afc8448d2dcee',
};

function sha256File(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

describe('bundled Cascadia Mono NF font', () => {
  it('vendors the four pinned faces unmodified', () => {
    expect([...BUNDLED_FONT_FILES].sort()).toEqual(
      Object.keys(PINNED_FONT_SHA256).sort(),
    );
    for (const [fileName, expectedSha] of Object.entries(PINNED_FONT_SHA256)) {
      const filePath = join(FONTS_DIR, fileName);
      expect(existsSync(filePath), fileName).toBe(true);
      expect(sha256File(filePath), fileName).toBe(expectedSha);
    }
  });

  it('ships the OFL license and manual install scripts', () => {
    const license = readFileSync(join(FONTS_DIR, 'LICENSE-OFL.txt'), 'utf8');
    expect(license).toContain('SIL OPEN FONT LICENSE');
    expect(license).toContain('Reserved Font Name');
    const readme = readFileSync(join(FONTS_DIR, 'README.md'), 'utf8');
    for (const sha of Object.values(PINNED_FONT_SHA256)) {
      expect(readme).toContain(sha);
    }
    expect(existsSync(join(FONTS_DIR, 'install-fonts.ps1'))).toBe(true);
    expect(existsSync(join(FONTS_DIR, 'install-fonts.sh'))).toBe(true);
  });

  it('keeps the CLI font list (bundledFont.ts) in sync with metadata', () => {
    const cliSource = readFileSync(
      join(REPO_ROOT, 'packages', 'cli', 'src', 'utils', 'bundledFont.ts'),
      'utf8',
    );
    for (const fileName of BUNDLED_FONT_FILES) {
      expect(cliSource).toContain(fileName);
    }
    expect(cliSource).toContain('M31A_NO_FONT_INSTALL');
  });

  it('copies fonts into the bundle and embeds them in the SEA binary', () => {
    const copyAssets = readFileSync(
      join(REPO_ROOT, 'scripts', 'copy_bundle_assets.js'),
      'utf8',
    );
    expect(copyAssets).toContain('assets/fonts/cascadia-mono-nf');
    expect(copyAssets).toContain("join(bundleDir, 'fonts')");

    const buildBinary = readFileSync(
      join(REPO_ROOT, 'scripts', 'build_binary.js'),
      'utf8',
    );
    expect(buildBinary).toContain("addBundleSubdirAssets('fonts', 'fonts')");
  });

  it('renders the nfpm fonts entry only for payloads that have fonts', () => {
    const template = readFileSync(
      join(REPO_ROOT, 'packaging', 'linux', 'nfpm.yaml.tmpl'),
      'utf8',
    );
    const vars = {
      NFPM_ARCH: 'amd64',
      PKG_VERSION: '0.2.5',
      PAYLOAD_DIR: '/payload',
      LICENSE_PATH: '/LICENSE',
    };

    const withFonts = renderNfpmConfig(template, vars, {
      fontsPresent: true,
    });
    expect(withFonts).toContain('/usr/share/fonts/truetype/m31a');
    expect(withFonts).toContain("src: '/payload/fonts'");

    const withoutFonts = renderNfpmConfig(template, vars, {
      fontsPresent: false,
    });
    expect(withoutFonts).not.toContain('/usr/share/fonts/truetype/m31a');
    expect(withoutFonts).not.toContain('/payload/fonts');
    expect(withoutFonts).not.toContain('__PAYLOAD_DIR__');
  });

  it('installs fonts under the Arch system font directory', () => {
    const pkgbuild = readFileSync(
      join(REPO_ROOT, 'packaging', 'arch', 'PKGBUILD.tmpl'),
      'utf8',
    );
    expect(pkgbuild).toContain('/usr/share/fonts/TTF/m31a');
    expect(pkgbuild).toContain('CascadiaMonoNF-Regular.ttf');
  });
});
