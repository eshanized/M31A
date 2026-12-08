/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

export function sha256Hex(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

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

const SECRET_PATTERNS: ReadonlyArray<{ pattern: RegExp; replacement: string }> =
  [
    {
      pattern: /\b(nvapi-[A-Za-z0-9_-]{12,})\b/g,
      replacement: '[REDACTED_NVAPI_KEY]',
    },
    {
      pattern: /\b(sk-[A-Za-z0-9_-]{16,})\b/g,
      replacement: '[REDACTED_API_KEY]',
    },
    {
      pattern: /\b(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
      replacement: '[REDACTED_GITHUB_TOKEN]',
    },
    {
      pattern: /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}\b/gi,
      replacement: '$1[REDACTED_TOKEN]',
    },
    {
      pattern:
        /((?:API_KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIALS|PRIVATE_KEY)\s*[=:]\s*["']?)[^\s"'\r\n]{6,}/gi,
      replacement: '$1[REDACTED]',
    },
  ];

export function redactSecrets(input: string): string {
  let output = input;
  for (const { pattern, replacement } of SECRET_PATTERNS) {
    output = output.replace(pattern, replacement);
  }
  return output;
}
