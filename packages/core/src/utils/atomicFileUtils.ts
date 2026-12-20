/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

function isRetryableRenameError(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('code' in error)) {
    return false;
  }
  const code = error.code;
  return code === 'EBUSY' || code === 'EPERM' || code === 'EACCES';
}

export async function writeFileAtomic(
  filePath: string,
  content: string,
  mode = 0o644,
): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.promises.mkdir(dir, { recursive: true });
  const tempPath = `${filePath}.${crypto.randomUUID()}.tmp`;
  let handle: fs.promises.FileHandle | undefined;

  try {
    handle = await fs.promises.open(tempPath, 'wx', mode);
    await handle.writeFile(content, 'utf8');
    await handle.sync();
    await handle.close();
    handle = undefined;

    const maxAttempts = 5;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        await fs.promises.rename(tempPath, filePath);
        return;
      } catch (error) {
        if (attempt === maxAttempts - 1 || !isRetryableRenameError(error)) {
          throw error;
        }
        await new Promise((resolve) =>
          setTimeout(resolve, 25 * Math.pow(2, attempt)),
        );
      }
    }
  } catch (error) {
    if (handle) {
      await handle.close().catch(() => {});
    }
    await fs.promises.unlink(tempPath).catch(() => {});
    throw error;
  }
}
