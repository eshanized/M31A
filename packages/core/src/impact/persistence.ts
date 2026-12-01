/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { debugLogger } from '../utils/debugLogger.js';
import {
  IMPACT_SCHEMA_VERSION,
  type PersistedIndexEnvelope,
  type SerializedImpactIndex,
} from './types.js';

export type LoadIndexResult =
  | { status: 'loaded'; index: SerializedImpactIndex }
  | { status: 'missing'; index: null; reason: string }
  | { status: 'version_mismatch'; index: null; reason: string }
  | { status: 'corrupted'; index: null; reason: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function computePayloadChecksum(payload: SerializedImpactIndex): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(payload))
    .digest('hex');
}

function isValidSerializedIndex(
  value: unknown,
): value is SerializedImpactIndex {
  if (!isRecord(value)) {
    return false;
  }
  const schemaVersion = value['schemaVersion'];
  const workspaceRoots = value['workspaceRoots'];
  const configFingerprint = value['configFingerprint'];
  const createdAt = value['createdAt'];
  const updatedAt = value['updatedAt'];
  const files = value['files'];
  return (
    typeof schemaVersion === 'number' &&
    Array.isArray(workspaceRoots) &&
    typeof configFingerprint === 'string' &&
    typeof createdAt === 'string' &&
    typeof updatedAt === 'string' &&
    isRecord(files)
  );
}

/**
 * Node >=20 compatible atomic JSON index persistence with SHA-256 integrity verification
 * and automatic recovery from corrupted or schema-mismatched index files.
 */
export class ImpactIndexStore {
  constructor(private readonly indexFilePath: string) {}

  getFilePath(): string {
    return this.indexFilePath;
  }

  async load(): Promise<LoadIndexResult> {
    let raw: string;
    try {
      raw = await fs.readFile(this.indexFilePath, 'utf8');
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'ENOENT'
      ) {
        return { status: 'missing', index: null, reason: 'Index file absent.' };
      }
      return {
        status: 'corrupted',
        index: null,
        reason: `Unable to read index file: ${error instanceof Error ? error.message : String(error)}`,
      };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      await this.quarantineCorruptIndex();
      return {
        status: 'corrupted',
        index: null,
        reason: `Malformed JSON in index file: ${error instanceof Error ? error.message : String(error)}`,
      };
    }

    if (!isRecord(parsed)) {
      await this.quarantineCorruptIndex();
      return {
        status: 'corrupted',
        index: null,
        reason: 'Index root is not a JSON object.',
      };
    }

    const schemaVersion = parsed['schemaVersion'];
    if (schemaVersion !== IMPACT_SCHEMA_VERSION) {
      return {
        status: 'version_mismatch',
        index: null,
        reason: `Index schema version ${String(schemaVersion)} does not match expected ${IMPACT_SCHEMA_VERSION}.`,
      };
    }

    const checksum = parsed['checksumSha256'];
    const payload = parsed['payload'];
    if (typeof checksum !== 'string' || !isValidSerializedIndex(payload)) {
      await this.quarantineCorruptIndex();
      return {
        status: 'corrupted',
        index: null,
        reason: 'Index envelope missing valid checksum or payload structure.',
      };
    }

    if (payload.schemaVersion !== IMPACT_SCHEMA_VERSION) {
      return {
        status: 'version_mismatch',
        index: null,
        reason: `Payload schema version ${payload.schemaVersion} does not match expected ${IMPACT_SCHEMA_VERSION}.`,
      };
    }

    const expectedChecksum = computePayloadChecksum(payload);
    if (checksum !== expectedChecksum) {
      await this.quarantineCorruptIndex();
      return {
        status: 'corrupted',
        index: null,
        reason:
          'Index checksum mismatch; index appears corrupted or truncated.',
      };
    }

    return { status: 'loaded', index: payload };
  }

  /**
   * Persists the index atomically using write-to-temp + rename so concurrent readers
   * or interrupted writes never observe a half-written index file.
   */
  async save(index: SerializedImpactIndex): Promise<void> {
    const dir = path.dirname(this.indexFilePath);
    await fs.mkdir(dir, { recursive: true });

    const envelope: PersistedIndexEnvelope = {
      schemaVersion: IMPACT_SCHEMA_VERSION,
      checksumSha256: computePayloadChecksum(index),
      payload: index,
    };

    const serialized = JSON.stringify(envelope);
    const tmpPath = `${this.indexFilePath}.${crypto.randomUUID()}.tmp`;
    try {
      await fs.writeFile(tmpPath, serialized, {
        encoding: 'utf8',
        mode: 0o600,
      });
      await this.renameWithRetry(tmpPath, this.indexFilePath);
    } catch (error) {
      await fs.rm(tmpPath, { force: true }).catch(() => {});
      throw error;
    }
  }

  async clear(): Promise<void> {
    await fs.rm(this.indexFilePath, { force: true });
  }

  private async quarantineCorruptIndex(): Promise<void> {
    try {
      const backupPath = `${this.indexFilePath}.corrupt.${Date.now()}`;
      await fs.rename(this.indexFilePath, backupPath);
      debugLogger.warn(
        `[ImpactIndexStore] Quarantined corrupt index to ${backupPath}`,
      );
    } catch {
      await fs.rm(this.indexFilePath, { force: true }).catch(() => {});
    }
  }

  private async renameWithRetry(src: string, dest: string): Promise<void> {
    const maxAttempts = 4;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        await fs.rename(src, dest);
        return;
      } catch (error) {
        const code =
          error && typeof error === 'object' && 'code' in error
            ? error.code
            : undefined;
        if (
          (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') &&
          attempt < maxAttempts - 1
        ) {
          await new Promise((r) => setTimeout(r, 25 * (attempt + 1)));
          continue;
        }
        throw error;
      }
    }
  }
}
