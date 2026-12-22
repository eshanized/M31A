import semver from 'semver';
import {
  getPackageJson,
  debugLogger,
  getChannelFromVersion,
  RELEASE_CHANNEL_STABILITY,
} from '@m31a/core';
import type { LoadedSettings } from '../../config/settings.js';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const FETCH_TIMEOUT_MS = 2000;

/**
 * Fetches the latest published version of an npm package for a dist-tag
 * (e.g. 'latest' or 'nightly') from the npm registry.
 */
async function fetchLatestVersion(
  name: string,
  tag = 'latest',
): Promise<string> {
  const response = await fetch(
    `https://registry.npmjs.org/${encodeURIComponent(name)}/${encodeURIComponent(tag)}`,
    { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) },
  );
  if (!response.ok) {
    throw new Error(
      `npm registry responded ${response.status} for ${name}@${tag}`,
    );
  }
  const data: unknown = await response.json();
  const version =
    typeof data === 'object' && data !== null && 'version' in data
      ? data.version
      : undefined;
  if (typeof version !== 'string') {
    throw new Error(`npm registry response for ${name}@${tag} has no version`);
  }
  return version;
}

// Replicating the bits of UpdateInfo we need from update-notifier
export interface UpdateInfo {
  latest: string;
  current: string;
  name: string;
  type?: semver.ReleaseType;
}

export interface UpdateObject {
  message: string;
  update: UpdateInfo;
  isUpdating?: boolean;
}

/**
 * From a nightly and stable version, determines which is the "best" one to offer.
 * The rule is to always prefer nightly if the base versions are the same.
 */
function getBestAvailableUpdate(
  nightly?: string,
  stable?: string,
): string | null {
  if (!nightly) return stable || null;
  if (!stable) return nightly || null;

  if (semver.coerce(stable)?.version === semver.coerce(nightly)?.version) {
    return nightly;
  }

  return semver.gt(stable, nightly) ? stable : nightly;
}

export async function checkForUpdates(
  settings: LoadedSettings,
): Promise<UpdateObject | null> {
  try {
    if (!settings.merged.general.enableAutoUpdateNotification) {
      return null;
    }
    // Skip update check when running from source (development mode)
    if (process.env['DEV'] === 'true') {
      return null;
    }
    const packageJson = await getPackageJson(__dirname);
    if (!packageJson || !packageJson.name || !packageJson.version) {
      return null;
    }

    const { name, version: currentVersion } = packageJson;
    const currentChannel = getChannelFromVersion(currentVersion);
    const isNightly = currentVersion.includes('nightly');

    if (isNightly) {
      const [nightlyUpdate, latestUpdate] = await Promise.all([
        fetchLatestVersion(name, 'nightly'),
        fetchLatestVersion(name),
      ]);

      const bestUpdate = getBestAvailableUpdate(nightlyUpdate, latestUpdate);

      if (bestUpdate && semver.gt(bestUpdate, currentVersion)) {
        const message = `A new version of M31A is available! ${currentVersion} -> ${bestUpdate}`;
        const type = semver.diff(bestUpdate, currentVersion) || undefined;
        return {
          message,
          update: {
            latest: bestUpdate,
            current: currentVersion,
            name,
            type,
          },
        };
      }
    } else {
      const latestUpdate = await fetchLatestVersion(name);
      if (!latestUpdate) {
        return null;
      }

      const targetChannel = getChannelFromVersion(latestUpdate);

      // Only offer updates that are as stable or more stable than the current version
      if (
        RELEASE_CHANNEL_STABILITY[targetChannel] <
        RELEASE_CHANNEL_STABILITY[currentChannel]
      ) {
        return null;
      }

      if (semver.gt(latestUpdate, currentVersion)) {
        const message = `M31A update available! ${currentVersion} -> ${latestUpdate}`;
        const type = semver.diff(latestUpdate, currentVersion) || undefined;
        return {
          message,
          update: {
            latest: latestUpdate,
            current: currentVersion,
            name,
            type,
          },
        };
      }
    }

    return null;
  } catch (e) {
    debugLogger.warn('Failed to check for updates: ' + e);
    return null;
  }
}
