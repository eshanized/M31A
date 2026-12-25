import {
  readPackageUp,
  type PackageJson as BasePackageJson,
} from 'read-package-up';
import { debugLogger } from './debugLogger.js';

export type PackageJson = BasePackageJson & {
  config?: {
    sandboxImageUri?: string;
  };
};

/**
 * Reads package.json from the current directory or any parent directory.
 *
 * @param cwd - The directory to start searching from (searches upward to filesystem root)
 * @returns The package.json object if found, or `undefined` if no package.json exists
 *          in the directory hierarchy. This is expected behavior when called from
 *          directories outside of a Node.js project.
 *
 * @example
 * ```ts
 * const pkg = await getPackageJson(__dirname);
 * const version = pkg?.version ?? 'unknown';
 * ```
 */
const packageJsonCache = new Map<string, PackageJson | undefined>();
const MAX_PACKAGE_JSON_CACHE_SIZE = 64;

export function clearPackageJsonCache(): void {
  packageJsonCache.clear();
}

export async function getPackageJson(
  cwd: string,
): Promise<PackageJson | undefined> {
  if (packageJsonCache.has(cwd)) {
    return packageJsonCache.get(cwd);
  }
  try {
    const result = await readPackageUp({ cwd, normalize: false });
    const value = result?.packageJson;
    if (packageJsonCache.size >= MAX_PACKAGE_JSON_CACHE_SIZE) {
      const oldestKey = packageJsonCache.keys().next().value;
      if (oldestKey !== undefined) {
        packageJsonCache.delete(oldestKey);
      }
    }
    packageJsonCache.set(cwd, value);
    return value;
  } catch (error) {
    debugLogger.error('Error occurred while reading package.json', error);
    return undefined;
  }
}
