import * as fs from 'node:fs';
import * as path from 'node:path';

function candidateNames(binaryName: string): string[] {
  if (process.platform !== 'win32' || path.extname(binaryName)) {
    return [binaryName];
  }
  const extensions = (process.env['PATHEXT'] ?? '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .filter(Boolean);
  return [
    binaryName,
    ...extensions.map((ext) => `${binaryName}${ext.toLowerCase()}`),
  ];
}

function candidatePaths(binaryName: string): string[] {
  const hasSeparator =
    binaryName.includes('/') ||
    binaryName.includes('\\') ||
    binaryName.includes(path.sep);
  if (hasSeparator) {
    return candidateNames(binaryName);
  }
  const dirs = (process.env['PATH'] ?? '').split(path.delimiter);
  const paths: string[] = [];
  for (const dir of dirs) {
    for (const name of candidateNames(binaryName)) {
      paths.push(path.join(dir, name));
    }
  }
  return paths;
}

/**
 * Checks if a binary is available in the system PATH.
 */
export function isBinaryAvailable(binaryName: string): boolean {
  if (!binaryName) return false;
  return candidatePaths(binaryName).some((candidate) => {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

/**
 * Async variant of {@link isBinaryAvailable} for callers that already await.
 */
export async function isBinaryAvailableAsync(
  binaryName: string,
): Promise<boolean> {
  if (!binaryName) return false;
  for (const candidate of candidatePaths(binaryName)) {
    try {
      await fs.promises.access(candidate, fs.constants.X_OK);
      return true;
    } catch {
      // Try next candidate.
    }
  }
  return false;
}
