import * as path from 'node:path';
import { Storage } from '../config/storage.js';

export const DEFAULT_CONTEXT_FILENAME = 'M31A.md';
export const PROJECT_MEMORY_INDEX_FILENAME = 'MEMORY.md';

// This variable will hold the currently configured filenames for M31A.md context files.
// It defaults to DEFAULT_CONTEXT_FILENAME but can be extended by setM31aMdFilename.
let currentM31aMdFilename: string | string[] = DEFAULT_CONTEXT_FILENAME;

const ALLOWED_CONTEXT_EXTENSIONS = new Set(['.md', '.markdown']);

function sanitizeContextFilename(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('\0')) {
    return null;
  }
  if (path.isAbsolute(trimmed) || /^[a-zA-Z]:/.test(trimmed)) {
    return null;
  }
  const normalized = path.normalize(trimmed);
  if (
    !normalized ||
    normalized === '.' ||
    normalized === '..' ||
    path.isAbsolute(normalized) ||
    normalized.split(/[\\/]/).includes('..')
  ) {
    return null;
  }
  // Context filenames must be plain filenames (or single-level safe names)
  // without directory separators so they cannot escape into ~/.m31a subdirs.
  if (/[\\/]/.test(normalized)) {
    return null;
  }
  if (!ALLOWED_CONTEXT_EXTENSIONS.has(path.extname(normalized).toLowerCase())) {
    return null;
  }
  return normalized;
}

/**
 * Adds one or more filenames to the current context filenames.
 * Ensures uniqueness and maintains order.
 */
export function setM31aMdFilename(newFilename: string | string[]): void {
  const filenames = Array.isArray(newFilename) ? newFilename : [newFilename];
  const current = getAllM31aMdFilenames();
  const next = new Set<string>();

  for (const filename of filenames) {
    const sanitized = sanitizeContextFilename(filename);
    if (sanitized) {
      next.add(sanitized);
    }
  }

  for (const filename of current) {
    next.add(filename);
  }

  const result = Array.from(next);
  if (result.length > 1) {
    currentM31aMdFilename = result;
  } else if (result.length === 1) {
    currentM31aMdFilename = result[0];
  }
}

/**
 * Resets the context filenames to the provided value, or the default if none provided.
 * This replaces all current filenames.
 */
export function resetM31aMdFilename(
  filename: string | string[] = DEFAULT_CONTEXT_FILENAME,
): void {
  const filenames = Array.isArray(filename) ? filename : [filename];
  const cleaned = Array.from(
    new Set(
      filenames
        .map((f) => sanitizeContextFilename(f))
        .filter((f): f is string => f !== null),
    ),
  );

  if (cleaned.length === 0) {
    currentM31aMdFilename = DEFAULT_CONTEXT_FILENAME;
  } else if (cleaned.length === 1) {
    currentM31aMdFilename = cleaned[0];
  } else {
    currentM31aMdFilename = cleaned;
  }
}

export function getCurrentM31aMdFilename(): string {
  if (Array.isArray(currentM31aMdFilename)) {
    return currentM31aMdFilename[0];
  }
  return currentM31aMdFilename;
}

export function getAllM31aMdFilenames(): string[] {
  if (Array.isArray(currentM31aMdFilename)) {
    return currentM31aMdFilename;
  }
  return [currentM31aMdFilename];
}

export function getGlobalMemoryFilePath(): string {
  return path.join(Storage.getGlobalM31aDir(), getCurrentM31aMdFilename());
}

export function getProjectMemoryIndexFilePath(storage: Storage): string {
  return path.join(
    storage.getProjectMemoryDir(),
    PROJECT_MEMORY_INDEX_FILENAME,
  );
}
