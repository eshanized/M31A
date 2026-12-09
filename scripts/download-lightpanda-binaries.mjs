/**
 * @fileoverview Downloads checksum-verified Lightpanda prebuilt binaries for
 * use as the bundled `web_fetch` rendering backend, mirroring the ripgrep
 * vendoring flow in scripts/download-ripgrep-binaries.ts.
 *
 * Unlike ripgrep (small binaries checked into git under
 * packages/core/vendor/ripgrep), Lightpanda binaries are 75-95 MB each, so
 * they are NOT checked in: this script downloads them into the gitignored
 * packages/core/vendor/lightpanda/ directory, and scripts/build_binary.js
 * embeds the host binary into SEA/installer builds. npm/source installs
 * without a downloaded vendor binary fall back to a PATH-installed
 * `lightpanda` at runtime.
 *
 * The upstream release publishes raw binaries (no archive) plus a SHA-256
 * digest per asset (see the release `assets[].digest` fields at
 * https://api.github.com/repos/lightpanda-io/browser/releases/tags/1.0.7).
 * Downloads are verified against the pinned digests below and fail closed.
 *
 * To upgrade Lightpanda: bump LIGHTPANDA_VERSION, replace the digests from
 * the new release, re-run this script, and re-check the bundled LICENSE.
 *
 * Usage:
 *   node scripts/download-lightpanda-binaries.mjs             # all targets
 *   node scripts/download-lightpanda-binaries.mjs --host-only # host target
 *   npm run download:lightpanda
 */

import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Pinned upstream Lightpanda release (without the `v` prefix, if any). */
export const LIGHTPANDA_VERSION = '1.0.7';
export const LIGHTPANDA_REPOSITORY = 'lightpanda-io/browser';

/**
 * Upstream release assets (raw binaries) and their SHA-256 digests for
 * LIGHTPANDA_VERSION, keyed by `<platform>-<arch>`.
 */
const RELEASE_ASSETS = {
  'linux-x64': {
    asset: 'lightpanda-x86_64-linux',
    sha256: '955491863b0eec8c92a2093697205d331a8944174965ba3f772c67492e3a4d16',
  },
  'linux-arm64': {
    asset: 'lightpanda-aarch64-linux',
    sha256: 'ab128c4ee3e4892781be117f0c1efe7ba00b71922fd12e507568ab4f48610511',
  },
  'darwin-x64': {
    asset: 'lightpanda-x86_64-macos',
    sha256: '05ba7d318741790d641da23f942c8e1ed8ddf5e4e4c29888584d39d6c2e4877c',
  },
  'darwin-arm64': {
    asset: 'lightpanda-aarch64-macos',
    sha256: '5dd68481f143d373bde21e1d7c567b39e36d962ed8acddf95f6992cfceafbbbc',
  },
};

/** All supported download targets, in stable order. */
export const LIGHTPANDA_TARGETS = Object.entries(RELEASE_ASSETS).map(
  ([key, { asset, sha256 }]) => {
    const [platform, arch] = key.split('-');
    return {
      platform,
      arch,
      asset,
      sha256,
      binaryName: `lightpanda-${platform}-${arch}`,
    };
  },
);

export function getLightpandaTarget(platform, arch) {
  return (
    LIGHTPANDA_TARGETS.find(
      (target) => target.platform === platform && target.arch === arch,
    ) ?? null
  );
}

/** Bundled binary file name for a platform/arch, or null when unsupported. */
export function bundledLightpandaBinaryName(platform, arch) {
  return getLightpandaTarget(platform, arch)?.binaryName ?? null;
}

export function lightpandaReleaseUrl(asset, version = LIGHTPANDA_VERSION) {
  return `https://github.com/${LIGHTPANDA_REPOSITORY}/releases/download/${version}/${asset}`;
}

/** Default vendor directory: packages/core/vendor/lightpanda */
export function defaultLightpandaVendorDir() {
  return path.join(__dirname, '..', 'packages', 'core', 'vendor', 'lightpanda');
}

export async function sha256File(filePath) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(filePath), hash);
  return hash.digest('hex');
}

async function pathExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Downloads one Lightpanda target into `vendorDir` (verifying its SHA-256),
 * or returns the existing file when it already matches the pinned digest.
 *
 * @param {{target: object, vendorDir: string, fetchImpl?: Function,
 *          force?: boolean, logger?: object}} options
 * @returns {Promise<{path: string, downloaded: boolean}>}
 */
export async function downloadLightpandaBinary({
  target,
  vendorDir,
  fetchImpl = fetch,
  force = false,
  logger = console,
}) {
  await fs.mkdir(vendorDir, { recursive: true });
  const destPath = path.join(vendorDir, target.binaryName);

  if (!force && (await pathExists(destPath))) {
    const existingHash = await sha256File(destPath);
    if (existingHash === target.sha256) {
      logger.log(`[Cache] ${target.binaryName} already present and verified.`);
      return { path: destPath, downloaded: false };
    }
    logger.warn(
      `[Cache] ${target.binaryName} does not match the pinned SHA-256 ` +
        `(expected ${target.sha256}, got ${existingHash}); re-downloading.`,
    );
  }

  const url = lightpandaReleaseUrl(target.asset);
  logger.log(`[Download] ${url} -> ${destPath}`);
  const response = await fetchImpl(url, { redirect: 'follow' });
  if (!response.ok) {
    throw new Error(`Failed to fetch ${url}: ${response.statusText}`);
  }
  if (!response.body) {
    throw new Error(`Response body is null for ${url}`);
  }

  const tmpPath = `${destPath}.tmp-${process.pid}`;
  try {
    await pipeline(Readable.fromWeb(response.body), createWriteStream(tmpPath));

    const actualHash = await sha256File(tmpPath);
    if (actualHash !== target.sha256) {
      throw new Error(
        `SHA-256 mismatch for ${target.asset}: expected ${target.sha256}, got ${actualHash}. Refusing to use the downloaded Lightpanda binary.`,
      );
    }

    await fs.chmod(tmpPath, 0o755);
    await fs.rename(tmpPath, destPath);
  } catch (error) {
    await fs.rm(tmpPath, { force: true });
    throw error;
  }

  logger.log(`[Success] Saved verified ${target.binaryName} to ${destPath}`);
  return { path: destPath, downloaded: true };
}

/**
 * Ensures the host platform's Lightpanda binary exists in the vendor dir,
 * downloading and verifying it if necessary. Returns null on unsupported
 * platforms (including Windows, which has no native Lightpanda binary).
 *
 * @param {{vendorDir?: string, platform?: string, arch?: string,
 *          fetchImpl?: Function, force?: boolean, logger?: object}} [options]
 * @returns {Promise<string | null>} absolute path to the bundled binary
 */
export async function ensureHostLightpandaBinary({
  vendorDir = defaultLightpandaVendorDir(),
  platform = process.platform,
  arch = process.arch,
  fetchImpl = fetch,
  force = false,
  logger = console,
} = {}) {
  const target = getLightpandaTarget(platform, arch);
  if (!target) {
    return null;
  }
  const { path: destPath } = await downloadLightpandaBinary({
    target,
    vendorDir,
    fetchImpl,
    force,
    logger,
  });
  return destPath;
}

async function main(argv = process.argv.slice(2)) {
  const hostOnly = argv.includes('--host-only');
  const force = argv.includes('--force');
  const vendorDirArg = argv.find((arg) => arg.startsWith('--vendor-dir='));
  const vendorDir = vendorDirArg
    ? vendorDirArg.slice('--vendor-dir='.length)
    : defaultLightpandaVendorDir();

  const targets = hostOnly
    ? [getLightpandaTarget(process.platform, process.arch)].filter(Boolean)
    : LIGHTPANDA_TARGETS;

  if (targets.length === 0) {
    console.error(
      `No Lightpanda release binary for ${process.platform}-${process.arch}. ` +
        `Upstream supports linux/darwin x64 and arm64 only (Windows requires WSL2).`,
    );
    process.exit(1);
  }

  for (const target of targets) {
    await downloadLightpandaBinary({ target, vendorDir, force });
  }
}

const isMainModule =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainModule) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
