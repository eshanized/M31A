#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import process from 'node:process';
import { parseArgs } from 'node:util';
import {
  formatTargetVersions,
  parseVersion,
  resolveArtifactPaths,
  validatePayloadDir,
} from './metadata.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../..');

/**
 * Compare two parsed semantic versions (<0 if a < b, 0 if equal, >0 if a > b).
 */
export function compareSemver(aRaw, bRaw) {
  const a = typeof aRaw === 'string' ? parseVersion(aRaw) : aRaw;
  const b = typeof bRaw === 'string' ? parseVersion(bRaw) : bRaw;

  for (const field of ['major', 'minor', 'patch']) {
    if (a[field] !== b[field]) {
      return a[field] - b[field];
    }
  }

  if (!a.prerelease && !b.prerelease) return 0;
  if (!a.prerelease) return 1;
  if (!b.prerelease) return -1;

  const aParts = a.prerelease.split('.');
  const bParts = b.prerelease.split('.');
  const maxLen = Math.max(aParts.length, bParts.length);

  for (let i = 0; i < maxLen; i += 1) {
    if (i >= aParts.length) return -1;
    if (i >= bParts.length) return 1;
    const ap = aParts[i];
    const bp = bParts[i];
    const aNum = /^\d+$/.test(ap) ? Number.parseInt(ap, 10) : null;
    const bNum = /^\d+$/.test(bp) ? Number.parseInt(bp, 10) : null;

    if (aNum !== null && bNum !== null) {
      if (aNum !== bNum) return aNum - bNum;
    } else if (aNum !== null) {
      return -1;
    } else if (bNum !== null) {
      return 1;
    } else if (ap !== bp) {
      return ap < bp ? -1 : 1;
    }
  }
  return 0;
}

/**
 * Parse SHA256SUMS.txt content into a Map<basename, lowercaseHex>.
 */
export function parseSha256Sums(content) {
  const map = new Map();
  for (const line of String(content).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/);
    if (match) {
      map.set(basename(match[2].trim()), match[1].toLowerCase());
    }
  }
  return map;
}

/**
 * Select the highest compatible prior release strictly below currentVersion.
 */
export function selectPreviousRelease(releases, currentVersionRaw) {
  const current = parseVersion(currentVersionRaw);
  const candidates = [];

  for (const release of releases || []) {
    if (!release || release.draft || !release.tag_name) continue;
    let parsed;
    try {
      parsed = parseVersion(release.tag_name);
    } catch {
      continue;
    }
    if (!current.prerelease && (release.prerelease || parsed.prerelease)) {
      continue;
    }
    if (compareSemver(parsed, current) >= 0) continue;
    candidates.push({ release, parsed });
  }

  if (candidates.length === 0) {
    throw new Error(
      `No compatible previous GitHub release found strictly lower than ${current.tag}.`,
    );
  }

  candidates.sort((a, b) => compareSemver(b.parsed, a.parsed));
  return {
    release: candidates[0].release,
    versions: formatTargetVersions(candidates[0].parsed.semver),
  };
}

function getAuthHeaders() {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'm31a-release-packaging',
  };
  const token = process.env['GH_TOKEN'] || process.env['GITHUB_TOKEN'] || '';
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return headers;
}

async function fetchJson(url) {
  let response = await fetch(url, { headers: getAuthHeaders() });
  if (
    !response.ok &&
    response.status === 401 &&
    getAuthHeaders().Authorization
  ) {
    response = await fetch(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'm31a-release-packaging',
      },
    });
  }
  if (!response.ok) {
    throw new Error(
      `Failed to fetch ${url} (HTTP ${response.status}): ${await response.text()}`,
    );
  }
  return response.json();
}

async function downloadAsset(url, destPath, expectedSha256 = '') {
  const response = await fetch(url, {
    headers: { 'User-Agent': 'm31a-release-packaging' },
  });
  if (!response.ok) {
    throw new Error(`Failed to download ${url} (HTTP ${response.status})`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (expectedSha256) {
    const actual = createHash('sha256').update(bytes).digest('hex');
    if (actual !== expectedSha256.toLowerCase()) {
      throw new Error(
        `SHA-256 mismatch for ${basename(destPath)}: expected ${expectedSha256}, got ${actual}`,
      );
    }
  }
  mkdirSync(dirname(destPath), { recursive: true });
  writeFileSync(destPath, bytes);
}

function run(cmd, args) {
  const res = spawnSync(cmd, args, {
    stdio: 'inherit',
    cwd: repoRoot,
    shell: false,
  });
  if (res.status !== 0) {
    if (res.error) throw res.error;
    throw new Error(`Command failed (${res.status}): ${cmd} ${args.join(' ')}`);
  }
}

async function fetchSha256Map(assets) {
  const sumAsset = assets.find((a) => a.name === 'SHA256SUMS.txt');
  if (!sumAsset) return new Map();
  const response = await fetch(sumAsset.browser_download_url, {
    headers: { 'User-Agent': 'm31a-release-packaging' },
  });
  if (!response.ok) {
    throw new Error(
      `Failed to download SHA256SUMS.txt (HTTP ${response.status})`,
    );
  }
  return parseSha256Sums(await response.text());
}

function extractArchive(archivePath, target, destDir) {
  rmSync(destDir, { recursive: true, force: true });
  mkdirSync(destDir, { recursive: true });
  if (archivePath.endsWith('.zip')) {
    if (process.platform !== 'win32') {
      run('unzip', ['-q', '-o', archivePath, '-d', destDir]);
    } else {
      run('pwsh', [
        '-NoProfile',
        '-Command',
        `Expand-Archive -LiteralPath '${archivePath.replaceAll("'", "''")}' -DestinationPath '${destDir.replaceAll("'", "''")}' -Force`,
      ]);
    }
  } else {
    run('tar', ['-xzf', archivePath, '-C', destDir]);
  }
  validatePayloadDir(destDir, target);
}

async function main() {
  const { values } = parseArgs({
    options: {
      'current-version': { type: 'string' },
      target: { type: 'string' },
      formats: { type: 'string', default: '' },
      'out-dir': { type: 'string' },
      'payload-out-dir': { type: 'string' },
      repo: {
        type: 'string',
        default: process.env['GITHUB_REPOSITORY'] || 'eshanized/M31A',
      },
      'build-installers': { type: 'boolean', default: true },
      'skip-build': { type: 'boolean', default: false },
    },
  });

  if (!values['current-version'] || !values.target || !values['out-dir']) {
    throw new Error(
      'Usage: prepare-previous-release.mjs --current-version <ver> --target <target> --out-dir <dir> [--formats deb,rpm|arch|exe|msi|pkg] [--payload-out-dir <dir>] [--repo owner/name] [--skip-build]',
    );
  }

  const target = values.target;
  const outDir = resolve(repoRoot, values['out-dir']);
  const payloadOutDir = resolve(
    repoRoot,
    values['payload-out-dir'] || join(outDir, 'payload'),
  );
  const formats = values.formats
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  mkdirSync(outDir, { recursive: true });

  const releases = await fetchJson(
    `https://api.github.com/repos/${values.repo}/releases?per_page=30`,
  );
  const { release, versions: prevVersions } = selectPreviousRelease(
    releases,
    values['current-version'],
  );

  console.log(
    `Selected compatible previous release: ${prevVersions.tag} (${prevVersions.base})`,
  );

  const assets = Array.isArray(release.assets) ? release.assets : [];
  const shaMap = await fetchSha256Map(assets);
  const prevArtifacts = resolveArtifactPaths({
    rawVersion: prevVersions.semver,
    target,
    outDir,
  });

  const formatToKey = {
    deb: 'deb',
    rpm: 'rpm',
    arch: 'arch',
    exe: 'exe',
    msi: 'msi',
    pkg: 'pkg',
  };

  let allDirectFound = formats.length > 0;
  for (const fmt of formats) {
    const key = formatToKey[fmt];
    if (!key || !prevArtifacts[key]) {
      allDirectFound = false;
      break;
    }
    const assetName = basename(prevArtifacts[key]);
    const asset = assets.find((a) => a.name === assetName);
    if (!asset) {
      allDirectFound = false;
      break;
    }
  }

  if (allDirectFound) {
    for (const fmt of formats) {
      const destPath = prevArtifacts[formatToKey[fmt]];
      const assetName = basename(destPath);
      const asset = assets.find((a) => a.name === assetName);
      const expectedSha = shaMap.get(assetName) || '';
      console.log(`Downloading previous release installer ${assetName}...`);
      await downloadAsset(asset.browser_download_url, destPath, expectedSha);
    }
  } else {
    const archiveExt = target === 'win32-x64' ? 'zip' : 'tar.gz';
    const archiveName = `m31a-${prevVersions.tag}-${target}.${archiveExt}`;
    const archiveAsset = assets.find((a) => a.name === archiveName);
    if (!archiveAsset) {
      throw new Error(
        `Previous release ${prevVersions.tag} lacks both native installers and binary archive ${archiveName}.`,
      );
    }
    const archivePath = join(outDir, archiveName);
    console.log(
      `Previous release ${prevVersions.tag} has no prebuilt native installer for [${formats.join(', ')}]; bootstrapping from verified archive ${archiveName}...`,
    );
    await downloadAsset(
      archiveAsset.browser_download_url,
      archivePath,
      shaMap.get(archiveName) || '',
    );
    extractArchive(archivePath, target, payloadOutDir);

    const shouldBuildInstallers =
      values['build-installers'] && !values['skip-build'];
    if (shouldBuildInstallers) {
      if (target.startsWith('linux-')) {
        const linuxFmts = formats.filter((f) =>
          ['deb', 'rpm', 'arch'].includes(f),
        );
        if (linuxFmts.length > 0) {
          run(process.execPath, [
            join(repoRoot, 'scripts/packaging/build-linux-packages.mjs'),
            '--target',
            target,
            '--payload-dir',
            payloadOutDir,
            '--out-dir',
            outDir,
            '--version',
            prevVersions.semver,
            '--formats',
            linuxFmts.join(','),
          ]);
        }
      } else if (target === 'win32-x64' && formats.includes('exe')) {
        run(process.execPath, [
          join(repoRoot, 'scripts/packaging/build-windows-installer.mjs'),
          '--payload-dir',
          payloadOutDir,
          '--out-dir',
          outDir,
          '--version',
          prevVersions.semver,
          '--skip-solo-exe-check',
        ]);
      } else if (target === 'win32-x64' && formats.includes('msi')) {
        run(process.execPath, [
          join(repoRoot, 'scripts/packaging/build-windows-msi.mjs'),
          '--payload-dir',
          payloadOutDir,
          '--out-dir',
          outDir,
          '--version',
          prevVersions.semver,
        ]);
      } else if (target.startsWith('darwin-') && formats.includes('pkg')) {
        run(process.execPath, [
          join(repoRoot, 'scripts/packaging/build-macos-installer.mjs'),
          '--target',
          target,
          '--payload-dir',
          payloadOutDir,
          '--out-dir',
          outDir,
          '--version',
          prevVersions.semver,
          '--skip-dmg',
          '--skip-notarize',
        ]);
      }
    }
  }

  const shouldBuildInstallers =
    values['build-installers'] && !values['skip-build'];
  for (const fmt of formats) {
    if (!shouldBuildInstallers) continue;
    const p = prevArtifacts[formatToKey[fmt]];
    if (!p || !existsSync(p)) {
      throw new Error(`Expected previous release artifact missing: ${p}`);
    }
  }

  const githubOutput = process.env['GITHUB_OUTPUT'];
  if (githubOutput) {
    const lines = [
      `prev_tag=${prevVersions.tag}`,
      `prev_version=${prevVersions.semver}`,
      `prev_base=${prevVersions.base}`,
      `prev_payload_dir=${payloadOutDir}`,
      ...Object.entries(prevArtifacts).map(([k, v]) => `prev_${k}=${v}`),
    ];
    appendFileSync(githubOutput, `${lines.join('\n')}\n`);
  }

  console.log(
    JSON.stringify(
      {
        prevTag: prevVersions.tag,
        prevVersion: prevVersions.semver,
        prevBase: prevVersions.base,
        prevPayloadDir: payloadOutDir,
        artifacts: prevArtifacts,
      },
      null,
      2,
    ),
  );
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
