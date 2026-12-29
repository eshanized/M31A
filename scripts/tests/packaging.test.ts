import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  compareSemver,
  parseSha256Sums,
  selectPreviousRelease,
} from '../packaging/prepare-previous-release.mjs';
import {
  formatTargetVersions,
  getTargetInfo,
  parseVersion,
  renderTemplate,
  REQUIRED_COMPANION_DIRS,
  requireMsiVersion,
  resolveArtifactPaths,
  validatePayloadDir,
  WINDOWS_UPGRADE_CODE,
} from '../packaging/metadata.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '../..');

/**
 * Minimal well-formedness check: every opened element must close in
 * order. Scans tags in place (skipping declarations, comments, and
 * quoted attribute values) instead of stripping markup with regex
 * replacements.
 */
function expectWellFormedXml(xml: string) {
  const stack: string[] = [];
  let i = 0;
  while (i < xml.length) {
    const start = xml.indexOf('<', i);
    if (start === -1) break;
    if (xml.startsWith('<!--', start)) {
      const end = xml.indexOf('-->', start + 4);
      expect(end, 'unterminated XML comment').toBeGreaterThanOrEqual(0);
      i = end + 3;
      continue;
    }
    if (xml.startsWith('<?', start)) {
      const end = xml.indexOf('?>', start + 2);
      expect(end, 'unterminated XML declaration').toBeGreaterThanOrEqual(0);
      i = end + 2;
      continue;
    }
    if (xml.startsWith('<!', start)) {
      const end = xml.indexOf('>', start + 2);
      expect(end, 'unterminated XML declaration').toBeGreaterThanOrEqual(0);
      i = end + 1;
      continue;
    }
    // Find the tag's closing '>', ignoring '>' inside quoted attributes.
    let end = start + 1;
    let quote: string | null = null;
    while (end < xml.length) {
      const ch = xml[end];
      if (quote !== null) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      end++;
    }
    expect(end, 'unterminated XML tag').toBeLessThan(xml.length);
    const inside = xml.slice(start + 1, end).trim();
    const nameMatch = /^\/?([A-Za-z][\w.-]*)/.exec(inside);
    expect(nameMatch, `malformed XML tag at offset ${start}`).not.toBeNull();
    const name = nameMatch![1];
    if (inside.startsWith('/')) {
      expect(stack.pop()).toBe(name);
    } else if (!inside.endsWith('/')) {
      stack.push(name);
    }
    i = end + 1;
  }
  expect(stack).toEqual([]);
}

function extractXmlElement(xml: string, name: string): string {
  const match = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
  expect(match, `expected <${name}> element`).not.toBeNull();
  return match![1];
}

describe('packaging metadata and templates', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      rmSync(d, { recursive: true, force: true });
    }
  });

  function makeTempDir() {
    const dir = mkdtempSync(join(tmpdir(), 'm31a-pkg-unit-'));
    tempDirs.push(dir);
    return dir;
  }

  it('parses valid semver and rejects malformed versions', () => {
    expect(parseVersion('v0.2.3')).toEqual({
      semver: '0.2.3',
      major: 0,
      minor: 2,
      patch: 3,
      prerelease: '',
      tag: 'v0.2.3',
    });
    expect(parseVersion('1.4.0-rc.2')).toMatchObject({
      semver: '1.4.0-rc.2',
      prerelease: 'rc.2',
      tag: 'v1.4.0-rc.2',
    });
    expect(() => parseVersion('')).toThrow();
    expect(() => parseVersion('latest')).toThrow();
  });

  it('normalizes OS versions cleanly across pre-releases and releases', () => {
    const pre = formatTargetVersions('v0.2.3-nightly.1');
    const rel = formatTargetVersions('0.2.3');

    expect(pre.deb).toBe('0.2.3~nightly.1');
    expect(rel.deb).toBe('0.2.3');
    expect(pre.rpmVersion).toBe('0.2.3~nightly.1');
    expect(pre.archPkgver).toBe('0.2.3nightly1');
    expect(rel.pkgVersion).toBe('0.2.3');
  });

  it('resolves deterministic release filenames per platform and arch', () => {
    // Artifact paths are host filesystem paths (path.join in
    // resolveArtifactPaths), so expectations must use the host separator:
    // hardcoding '/out/...' fails on Windows.
    expect(
      resolveArtifactPaths({
        rawVersion: '0.2.3',
        target: 'linux-x64',
        outDir: '/out',
      }),
    ).toEqual({
      deb: join('/out', 'm31a_0.2.3_amd64.deb'),
      rpm: join('/out', 'm31a-0.2.3.x86_64.rpm'),
      arch: join('/out', 'm31a-0.2.3-x86_64.pkg.tar.zst'),
    });

    expect(
      resolveArtifactPaths({
        rawVersion: '0.2.3',
        target: 'linux-arm64',
        outDir: '/out',
      }),
    ).toEqual({
      deb: join('/out', 'm31a_0.2.3_arm64.deb'),
      rpm: join('/out', 'm31a-0.2.3.aarch64.rpm'),
    });

    expect(
      resolveArtifactPaths({
        rawVersion: 'v0.2.3',
        target: 'darwin-arm64',
        outDir: '/out',
      }),
    ).toEqual({
      pkg: join('/out', 'm31a-v0.2.3-darwin-arm64.pkg'),
      dmg: join('/out', 'm31a-v0.2.3-darwin-arm64.dmg'),
    });

    expect(
      resolveArtifactPaths({
        rawVersion: '0.2.3',
        target: 'win32-x64',
        outDir: '/out',
      }),
    ).toEqual({
      exe: join('/out', 'm31a-v0.2.3-win32-x64.exe'),
      msi: join('/out', 'm31a-v0.2.3-win32-x64.msi'),
      zip: join('/out', 'm31a-v0.2.3-win32-x64.zip'),
    });

    expect(() => getTargetInfo('alpine-x64')).toThrow(/Unsupported target/);
  });

  it('resolves MSI versions only for stable releases and keeps the UpgradeCode stable', () => {
    expect(formatTargetVersions('0.2.3').msiVersion).toBe('0.2.3');
    expect(formatTargetVersions('0.2.3').msiSupported).toBe(true);
    expect(formatTargetVersions('v0.2.3-nightly.1').msiVersion).toBeNull();
    expect(formatTargetVersions('v0.2.3-nightly.1').msiSupported).toBe(false);
    expect(() => requireMsiVersion('v0.2.3-nightly.1')).toThrow(/prerelease/);
    expect(requireMsiVersion('0.2.3')).toBe('0.2.3');
    // Prerelease artifact resolution must not advertise an MSI.
    expect(
      resolveArtifactPaths({
        rawVersion: 'v0.2.3-nightly.1',
        target: 'win32-x64',
        outDir: '/out',
      }),
    ).toEqual({
      exe: join('/out', 'm31a-v0.2.3-nightly.1-win32-x64.exe'),
      zip: join('/out', 'm31a-v0.2.3-nightly.1-win32-x64.zip'),
    });
    expect(WINDOWS_UPGRADE_CODE).toBe('A9C4E12B-7B4F-4E91-8A54-3B2E9D6F1C80');
  });

  it('ships a complete chocolatey template with release tokens', () => {
    const chocoDir = join(REPO_ROOT, 'packaging', 'chocolatey');
    const nuspec = readFileSync(join(chocoDir, 'm31a.nuspec'), 'utf8');
    expect(nuspec).toContain('<id>m31a</id>');
    expect(nuspec).toContain('<version>__VERSION__</version>');
    expect(nuspec).toContain('__RELEASE_NOTES_URL__');
    expect(nuspec).toContain(
      '<licenseUrl>https://github.com/eshanized/M31A/blob/master/LICENSE</licenseUrl>',
    );

    const install = readFileSync(
      join(chocoDir, 'tools', 'chocolateyinstall.ps1'),
      'utf8',
    );
    expect(install).toContain('Get-ChocolateyWebFile');
    expect(install).toContain('Get-ChocolateyUnzip');
    expect(install).toContain('__DOWNLOAD_URL__');
    expect(install).toContain('__SHA256__');

    const uninstall = readFileSync(
      join(chocoDir, 'tools', 'chocolateyuninstall.ps1'),
      'utf8',
    );
    expect(uninstall).toContain('m31a.exe');
    for (const dir of REQUIRED_COMPANION_DIRS) {
      expect(uninstall).toContain(`'${dir}'`);
    }
    // vendor/ and fonts/ also ship in the release ZIP payload, so the
    // uninstaller must remove them too (guarded by Test-Path).
    expect(uninstall).toContain("'vendor'");
    expect(uninstall).toContain("'fonts'");
  });

  it('ships a 512x512 transparent PNG chocolatey icon from the official artwork', () => {
    const iconPath = join(REPO_ROOT, 'assets', 'chocolatey', 'm31a.png');
    expect(existsSync(iconPath)).toBe(true);
    const icon = readFileSync(iconPath);
    // PNG signature
    expect([...icon.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    // IHDR dimensions (big-endian uint32 at offsets 16/20) and RGBA color type
    expect(icon.readUInt32BE(16)).toBe(512);
    expect(icon.readUInt32BE(20)).toBe(512);
    expect(icon[25]).toBe(6);
    expect(icon.length).toBeGreaterThan(5000);
  });

  it('keeps chocolatey listing branding complete and within moderation limits', () => {
    const nuspec = readFileSync(
      join(REPO_ROOT, 'packaging', 'chocolatey', 'm31a.nuspec'),
      'utf8',
    );
    expect(nuspec).toContain('<iconUrl>__ICON_URL__</iconUrl>');
    expect(nuspec).not.toContain('raw.githubusercontent.com');

    const description = extractXmlElement(nuspec, 'description');
    // CPMR0026 (max 4000) / CPMR0032 (min 30); also far above the old
    // two-sentence stub so the listing stays a real product page.
    expect(description.length).toBeGreaterThan(1500);
    expect(description.length).toBeLessThanOrEqual(4000);
    // CPMR0030: headings must be valid Markdown (space after the hashes).
    expect(description).not.toMatch(/^#{1,6}[^ #]/m);
    for (const section of [
      '## What M31A can do',
      '## Model providers and credentials',
      '## About this Chocolatey package',
      '## Installation and first run',
      '## Links',
    ]) {
      expect(description).toContain(section);
    }
    for (const marker of [
      'choco install m31a -y',
      'm31a --help',
      'SHA-256',
      '`vendor/`',
      '`fonts/`',
      'bring your own Telegram bot',
      'NVIDIA_API_KEY',
      'https://m31a.tonmoyinfrastructure.org/',
      'https://eshanized.is-a.dev/M31A/',
      'https://github.com/eshanized/M31A/releases',
      'https://github.com/eshanized/M31A/issues',
    ]) {
      expect(description).toContain(marker);
    }
    expect(extractXmlElement(nuspec, 'summary').trim().length).toBeGreaterThan(
      30,
    );
    expectWellFormedXml(nuspec);
  });

  it('stamps generated chocolatey metadata with resolved version, icon, and download details', () => {
    const chocoDir = join(REPO_ROOT, 'packaging', 'chocolatey');
    const nuspecTemplate = readFileSync(join(chocoDir, 'm31a.nuspec'), 'utf8');
    const installTemplate = readFileSync(
      join(chocoDir, 'tools', 'chocolateyinstall.ps1'),
      'utf8',
    );

    // Mirror scripts/packaging/build-chocolatey-package.ps1 stamping:
    // tag-pinned jsDelivr icon URL, release download URL, lowercase checksum.
    const replacements: Record<string, string> = {
      __VERSION__: '9.9.9',
      __RELEASE_NOTES_URL__:
        'https://github.com/eshanized/M31A/releases/tag/v9.9.9',
      __ICON_URL__:
        'https://cdn.jsdelivr.net/gh/eshanized/M31A@v9.9.9/assets/chocolatey/m31a.png',
      __DOWNLOAD_URL__:
        'https://github.com/eshanized/M31A/releases/download/v9.9.9/m31a-v9.9.9-win32-x64.zip',
      __SHA256__: 'a'.repeat(64),
    };
    const stamp = (template: string) =>
      Object.entries(replacements).reduce(
        (text, [token, value]) => text.split(token).join(value),
        template,
      );

    const generatedNuspec = stamp(nuspecTemplate);
    expect(generatedNuspec).not.toMatch(/__[A-Z_]+__/);
    expectWellFormedXml(generatedNuspec);
    expect(extractXmlElement(generatedNuspec, 'version')).toBe('9.9.9');
    expect(extractXmlElement(generatedNuspec, 'iconUrl')).toBe(
      replacements.__ICON_URL__,
    );
    expect(extractXmlElement(generatedNuspec, 'releaseNotes')).toBe(
      replacements.__RELEASE_NOTES_URL__,
    );
    const generatedDescription = extractXmlElement(
      generatedNuspec,
      'description',
    );
    // Branding survives stamping verbatim and stays within CPMR0026.
    expect(generatedDescription).toBe(
      extractXmlElement(nuspecTemplate, 'description'),
    );
    expect(generatedDescription.length).toBeLessThanOrEqual(4000);
    expect(generatedDescription).toContain('choco install m31a -y');

    const generatedInstall = stamp(installTemplate);
    expect(generatedInstall).not.toMatch(/__[A-Z_]+__/);
    expect(generatedInstall).toContain(
      `$url64 = '${replacements.__DOWNLOAD_URL__}'`,
    );
    expect(generatedInstall).toContain(
      `$checksum64 = '${replacements.__SHA256__}'`,
    );
    // Installation behaviour is unchanged by the branding work.
    expect(generatedInstall).toContain('Get-ChocolateyWebFile');
    expect(generatedInstall).toContain("-ChecksumType64 'sha256'");
    expect(generatedInstall).toContain('Get-ChocolateyUnzip');
  });

  it('stamp script validates the icon asset and generated listing metadata', () => {
    const stampScript = readFileSync(
      join(REPO_ROOT, 'scripts', 'packaging', 'build-chocolatey-package.ps1'),
      'utf8',
    );
    expect(stampScript).toContain("'__ICON_URL__' = $IconUrl");
    expect(stampScript).toContain('assets\\chocolatey\\m31a.png');
    // iconUrl is allowlisted to pinned jsDelivr/Statically URLs for this
    // repository, so arbitrary hosts and raw GitHub URLs are rejected.
    expect(stampScript).toContain('cdn\\.jsdelivr\\.net/gh/');
    expect(stampScript).toContain('cdn\\.statically\\.io/gh/');
    expect(stampScript).toContain('$validIconUrlPattern');
    expect(stampScript).toContain('-gt 4000');
    expect(stampScript).toContain('choco install m31a -y');
    // Metadata-only revision support: four-part package version of the
    // release version, leaving the download URL/checksum untouched. The
    // revision must be a positive Int32-range integer (NuGet rejects
    // larger values and normalizes '.0' away), and a revision requires
    // an explicit -IconUrl because its tag may predate the icon asset.
    expect(stampScript).toContain('$PackageVersion');
    expect(stampScript).toContain('$effectivePackageVersion');
    expect(stampScript).toContain('2147483647');
    expect(stampScript).toContain('requires an explicit -IconUrl');
  });

  it('validates complete SEA payload directories and fails on missing assets', () => {
    const dir = makeTempDir();
    expect(() =>
      validatePayloadDir(join(dir, 'missing'), 'linux-x64'),
    ).toThrow();

    writeFileSync(join(dir, 'm31a'), 'binary-bytes');
    for (const d of REQUIRED_COMPANION_DIRS) {
      mkdirSync(join(dir, d), { recursive: true });
    }
    expect(validatePayloadDir(dir, 'linux-x64').binPath).toBe(
      join(dir, 'm31a'),
    );

    rmSync(join(dir, 'worker'), { recursive: true });
    expect(() => validatePayloadDir(dir, 'linux-x64')).toThrow(/"worker"/);

    writeFileSync(join(dir, 'm31a'), '');
    mkdirSync(join(dir, 'worker'), { recursive: true });
    expect(() => validatePayloadDir(dir, 'linux-x64')).toThrow(/empty/);
  });

  it('renders nfpm, PKGBUILD, macOS distribution, and validates WiX authoring', () => {
    const nfpmTmpl = readFileSync(
      join(REPO_ROOT, 'packaging/linux/nfpm.yaml.tmpl'),
      'utf8',
    );
    const nfpmRendered = renderTemplate(nfpmTmpl, {
      NFPM_ARCH: 'amd64',
      PKG_VERSION: '0.2.3',
      PAYLOAD_DIR: '/tmp/dist/linux-x64',
      LICENSE_PATH: '/tmp/LICENSE',
    });
    expect(nfpmRendered).toContain('/usr/lib/m31a/m31a');
    expect(nfpmRendered).toContain('/usr/bin/m31a');
    expect(nfpmRendered).not.toContain('nodejs');

    const pkgTmpl = readFileSync(
      join(REPO_ROOT, 'packaging/arch/PKGBUILD.tmpl'),
      'utf8',
    );
    const pkgRendered = renderTemplate(pkgTmpl, {
      ARCH_PKGVER: '0.2.3',
      ARCH_PKGREL: '1',
      PAYLOAD_SHA256: 'abc',
      LICENSE_SHA256: 'def',
    });
    expect(pkgRendered).toContain("depends=('glibc' 'libgcc' 'libstdc++')");
    expect(pkgRendered).toContain('/usr/bin/m31a');

    const macTmpl = readFileSync(
      join(REPO_ROOT, 'packaging/macos/distribution.xml.tmpl'),
      'utf8',
    );
    const macRendered = renderTemplate(macTmpl, {
      DISPLAY_VERSION: 'v0.2.3',
      IDENTIFIER: 'org.tonmoyinfrastructure.m31a.cli',
      HOST_ARCH: 'arm64',
      PKG_VERSION: '0.2.3',
    });
    expect(macRendered).toContain('hostArchitectures="arm64"');
    expect(macRendered).toContain('org.tonmoyinfrastructure.m31a.cli');

    expect(existsSync(join(REPO_ROOT, 'packaging/README.md'))).toBe(true);
    expect(() => renderTemplate('hello __NOPE__', {})).toThrow(/__NOPE__/);
  });

  it('orders semver versions, selects compatible prior releases, and parses SHA256SUMS', () => {
    expect(compareSemver('0.2.3', '0.2.4')).toBeLessThan(0);
    expect(compareSemver('0.2.4-rc.1', '0.2.4')).toBeLessThan(0);
    expect(compareSemver('0.2.4-alpha.2', '0.2.4-alpha.10')).toBeLessThan(0);
    expect(compareSemver('v0.2.4', '0.2.4')).toBe(0);

    const selected = selectPreviousRelease(
      [
        { tag_name: 'v0.2.5-rc.1', draft: false, prerelease: true },
        { tag_name: 'v0.2.4', draft: false, prerelease: false },
        { tag_name: 'v0.2.3', draft: false, prerelease: false },
        { tag_name: 'v0.2.2', draft: true, prerelease: false },
      ],
      '0.2.4',
    );
    expect(selected.versions.tag).toBe('v0.2.3');
    expect(selected.versions.base).toBe('0.2.3');

    const hashes = parseSha256Sums(
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  ./m31a-v0.2.3-linux-x64.tar.gz\nbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb *m31a-v0.2.3-win32-x64.zip\n',
    );
    expect(hashes.get('m31a-v0.2.3-linux-x64.tar.gz')).toBe('a'.repeat(64));
    expect(hashes.get('m31a-v0.2.3-win32-x64.zip')).toBe('b'.repeat(64));
  });
});
