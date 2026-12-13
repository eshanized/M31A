import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const NFPM_VERSION = '2.49.0';
export const NFPM_SHA256 = {
  x64: '2afaa5ffb5e3493402e31e7c67a5a1fb42133e3f66fc315ca0051934125561c7',
  arm64: 'd4eee71839e92c68cbd3b101640bad32d2856fc551acae0635be9118e48c9d9c',
};

export const MACOS_PKG_IDENTIFIER = 'org.tonmoyinfrastructure.m31a.cli';

// Stable across releases: Windows Installer uses the UpgradeCode to detect
// and replace previous M31A MSI installations during MajorUpgrade. Never
// change this value, or existing installs will not upgrade cleanly.
export const WINDOWS_UPGRADE_CODE = 'A9C4E12B-7B4F-4E91-8A54-3B2E9D6F1C80';

const TARGET_INFO = {
  'linux-x64': {
    os: 'linux',
    arch: 'x64',
    binaryName: 'm31a',
    nfpmArch: 'amd64',
    debArch: 'amd64',
    rpmArch: 'x86_64',
    archLinuxArch: 'x86_64',
  },
  'linux-arm64': {
    os: 'linux',
    arch: 'arm64',
    binaryName: 'm31a',
    nfpmArch: 'arm64',
    debArch: 'arm64',
    rpmArch: 'aarch64',
    archLinuxArch: null,
  },
  'darwin-x64': {
    os: 'darwin',
    arch: 'x64',
    binaryName: 'm31a',
    hostArch: 'x86_64',
  },
  'darwin-arm64': {
    os: 'darwin',
    arch: 'arm64',
    binaryName: 'm31a',
    hostArch: 'arm64',
  },
  'win32-x64': {
    os: 'win32',
    arch: 'x64',
    binaryName: 'm31a.exe',
  },
};

export const REQUIRED_COMPANION_DIRS = [
  'builtin',
  'bundled',
  'docs',
  'examples',
  'worker',
];

/**
 * Bundled terminal font faces (Cascadia Mono NF, OFL-1.1) shipped from
 * assets/fonts/cascadia-mono-nf via bundle/fonts. Kept in sync with
 * packages/cli/src/utils/bundledFont.ts (BUNDLED_FONT_FILES) by
 * scripts/tests/bundled-fonts.test.ts. Fonts are intentionally NOT part of
 * REQUIRED_COMPANION_DIRS: previous-release payloads rebuilt for upgrade
 * tests predate font bundling and must remain valid payloads.
 */
export const BUNDLED_FONT_FILES = [
  'CascadiaMonoNF-Regular.ttf',
  'CascadiaMonoNF-Bold.ttf',
  'CascadiaMonoNF-Italic.ttf',
  'CascadiaMonoNF-BoldItalic.ttf',
];

/**
 * Parses a release version or git tag (with or without leading `v`).
 * @param {string} raw
 */
export function parseVersion(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error('Release version must be a non-empty string.');
  }
  const clean = raw.trim().replace(/^v/, '');
  const match =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/.exec(
      clean,
    );
  if (!match) {
    throw new Error(`Invalid semantic version: "${raw}"`);
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  const prerelease = match[4] || '';
  return {
    semver: prerelease
      ? `${major}.${minor}.${patch}-${prerelease}`
      : `${major}.${minor}.${patch}`,
    major,
    minor,
    patch,
    prerelease,
    tag: `v${prerelease ? `${major}.${minor}.${patch}-${prerelease}` : `${major}.${minor}.${patch}`}`,
  };
}

/**
 * Converts a semantic version into OS packager-compatible versions where
 * pre-releases always sort older than the corresponding final release.
 * @param {string} raw
 */
export function formatTargetVersions(raw) {
  const parsed = parseVersion(raw);
  const base = `${parsed.major}.${parsed.minor}.${parsed.patch}`;

  const deb = parsed.prerelease
    ? `${base}~${parsed.prerelease.replace(/[^0-9A-Za-z.+~]/g, '.')}`
    : base;
  const rpmVersion = parsed.prerelease
    ? `${base}~${parsed.prerelease.replace(/[^0-9A-Za-z._~]/g, '.')}`
    : base;
  // In Arch vercmp, `<patch><alpha...>` (no separating dot) sorts before `<patch>`.
  const archPkgver = parsed.prerelease
    ? `${base}${parsed.prerelease.replace(/[^0-9A-Za-z]/g, '').toLowerCase()}`
    : base;

  return {
    ...parsed,
    base,
    deb,
    rpmVersion,
    rpmRelease: '1',
    archPkgver,
    archPkgrel: '1',
    // Windows Installer compares only the first 3 fields (Major.Minor.Build)
    // and ignores any 4th field. Keep stable releases as canonical 3-field
    // Major.Minor.Patch and disallow ambiguous prerelease MSI builds.
    msiVersion: parsed.prerelease ? null : base,
    msiSupported: parsed.prerelease === '',
    pkgVersion: base,
  };
}

/**
 * Resolve a collision-free 3-field MSI ProductVersion (Major.Minor.Build).
 * Throws on prereleases because Windows Installer ignores the 4th field and
 * cannot order prereleases cleanly beneath Major.Minor.Patch.
 */
export function requireMsiVersion(rawOrVersions) {
  const versions =
    typeof rawOrVersions === 'string'
      ? formatTargetVersions(rawOrVersions)
      : rawOrVersions;
  if (!versions?.msiVersion || versions.prerelease) {
    throw new Error(
      `Cannot build Windows MSI for prerelease version "${versions?.semver || ''}". Windows Installer compares only Major.Minor.Build (3 numeric fields); release a stable X.Y.Z version for .msi packages.`,
    );
  }
  return versions.msiVersion;
}

export function getTargetInfo(target) {
  const info = TARGET_INFO[target];
  if (!info) {
    throw new Error(
      `Unsupported target "${target}". Expected one of: ${Object.keys(TARGET_INFO).join(', ')}`,
    );
  }
  return info;
}

/**
 * Computes deterministic output artifact filenames and paths.
 * @param {{ rawVersion: string; target: string; outDir: string }} opts
 */
export function resolveArtifactPaths({ rawVersion, target, outDir }) {
  const info = getTargetInfo(target);
  const versions = formatTargetVersions(rawVersion);

  switch (target) {
    case 'linux-x64':
      return {
        deb: join(outDir, `m31a_${versions.deb}_${info.debArch}.deb`),
        rpm: join(outDir, `m31a-${versions.rpmVersion}.${info.rpmArch}.rpm`),
        arch: join(
          outDir,
          `m31a-${versions.archPkgver}-${info.archLinuxArch}.pkg.tar.zst`,
        ),
      };
    case 'linux-arm64':
      return {
        deb: join(outDir, `m31a_${versions.deb}_${info.debArch}.deb`),
        rpm: join(outDir, `m31a-${versions.rpmVersion}.${info.rpmArch}.rpm`),
      };
    case 'darwin-x64':
    case 'darwin-arm64':
      return {
        pkg: join(outDir, `m31a-${versions.tag}-${target}.pkg`),
        dmg: join(outDir, `m31a-${versions.tag}-${target}.dmg`),
      };
    case 'win32-x64':
      return {
        exe: join(outDir, `m31a-${versions.tag}-${target}.exe`),
        ...(versions.msiSupported
          ? { msi: join(outDir, `m31a-${versions.tag}-${target}.msi`) }
          : {}),
        zip: join(outDir, `m31a-${versions.tag}-${target}.zip`),
      };
    default:
      throw new Error(`No artifacts defined for target ${target}`);
  }
}

/**
 * Validates that a staged `dist/{target}` directory contains the SEA binary
 * and its companion bundle resources before building installers.
 * @param {string} payloadDir
 * @param {string} target
 */
export function validatePayloadDir(payloadDir, target) {
  const info = getTargetInfo(target);
  if (!existsSync(payloadDir) || !statSync(payloadDir).isDirectory()) {
    throw new Error(`Payload directory not found: ${payloadDir}`);
  }

  const binPath = join(payloadDir, info.binaryName);
  if (!existsSync(binPath)) {
    throw new Error(`Expected SEA executable missing: ${binPath}`);
  }
  const binStat = statSync(binPath);
  if (!binStat.isFile() || binStat.size === 0) {
    throw new Error(`SEA executable is empty or invalid: ${binPath}`);
  }

  for (const relDir of REQUIRED_COMPANION_DIRS) {
    const dirPath = join(payloadDir, relDir);
    if (!existsSync(dirPath) || !statSync(dirPath).isDirectory()) {
      throw new Error(
        `Required companion resource directory "${relDir}" missing in ${payloadDir}`,
      );
    }
  }

  return {
    binPath,
    info,
    fontsPresent: existsSync(join(payloadDir, 'fonts')),
  };
}

/**
 * Renders `packaging/linux/nfpm.yaml.tmpl` placeholders without touching env secrets.
 * @param {string} templateText
 * @param {Record<string, string>} vars
 */
export function renderTemplate(templateText, vars) {
  let output = templateText;
  for (const [key, value] of Object.entries(vars)) {
    output = output.replaceAll(`__${key}__`, String(value));
  }
  const unresolved = output.match(/__[A-Z0-9_]+__/g);
  if (unresolved) {
    throw new Error(
      `Unresolved template placeholders: ${[...new Set(unresolved)].join(', ')}`,
    );
  }
  return output;
}

const NFPM_FONTS_ENTRY =
  /^ {2}- src: '__PAYLOAD_DIR__\/fonts'\n {4}dst: '\/usr\/share\/fonts\/truetype\/m31a'\n {4}type: 'tree'\n/m;

/**
 * Renders `packaging/linux/nfpm.yaml.tmpl`, optionally dropping the bundled
 * font entry. Previous-release payloads rebuilt for upgrade tests predate
 * font bundling and have no `fonts/` directory; nfpm would fail on the
 * missing source, so the entry is stripped for those payloads only.
 * @param {string} templateText
 * @param {Record<string, string>} vars
 * @param {{ fontsPresent: boolean }} opts
 */
export function renderNfpmConfig(templateText, vars, { fontsPresent }) {
  const template = fontsPresent
    ? templateText
    : templateText.replace(NFPM_FONTS_ENTRY, '');
  return renderTemplate(template, vars);
}
