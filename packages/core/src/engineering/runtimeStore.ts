/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import lockfile from 'proper-lockfile';
import canonicalJson from 'json-stable-stringify';
import { normalizePath, resolveToRealPath } from '../utils/paths.js';
import { withPathLock } from '../utils/pathMutex.js';
import { sha256Hex, writeFileAtomic } from './io.js';
import {
  ENGINEERING_RUNTIME_SCHEMA_VERSION,
  EngineeringRuntimeStateSchema,
  PersistedEngineeringRuntimeEnvelopeSchema,
  type EngineeringRuntimeState,
  type PersistedEngineeringRuntimeEnvelope,
} from './types.js';

export const RUNTIME_STATE_FILENAME = 'state.json';

export class EngineeringStateError extends Error {
  constructor(
    message: string,
    readonly code:
      | 'CORRUPT_STATE'
      | 'CHECKSUM_MISMATCH'
      | 'UNSUPPORTED_SCHEMA'
      | 'PROJECT_MISMATCH',
    readonly quarantinePath?: string,
  ) {
    super(message);
    this.name = 'EngineeringStateError';
  }
}

export interface MigrationReport {
  migrated: boolean;
  fromVersion: number;
  toVersion: number;
  notes: string[];
}

function createEmptyState(
  projectId: string,
  projectRoot: string,
  spaceDir: string,
): EngineeringRuntimeState {
  const now = new Date().toISOString();
  return EngineeringRuntimeStateSchema.parse({
    schemaVersion: ENGINEERING_RUNTIME_SCHEMA_VERSION,
    projectId,
    projectRoot,
    spaceDir,
    updatedAt: now,
  });
}

function computeStateChecksum(state: EngineeringRuntimeState): string {
  const serialized = canonicalJson(state)!;
  return sha256Hex(serialized);
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function migrateRuntimeStatePayload(raw: unknown): {
  envelope: PersistedEngineeringRuntimeEnvelope;
  migration: MigrationReport;
} {
  if (!isObjectRecord(raw)) {
    throw new EngineeringStateError(
      'Persisted engineering state is not a JSON object.',
      'CORRUPT_STATE',
    );
  }

  // Case 1: Current v1 envelope
  if (
    raw['schemaVersion'] === ENGINEERING_RUNTIME_SCHEMA_VERSION &&
    'checksumSha256' in raw &&
    'state' in raw
  ) {
    const parsed = PersistedEngineeringRuntimeEnvelopeSchema.safeParse(raw);
    if (!parsed.success) {
      throw new EngineeringStateError(
        `Invalid v1 engineering runtime envelope: ${parsed.error.issues.map((i) => i.message).join('; ')}`,
        'CORRUPT_STATE',
      );
    }
    const expectedChecksum = computeStateChecksum(parsed.data.state);
    if (expectedChecksum !== parsed.data.checksumSha256) {
      throw new EngineeringStateError(
        `Engineering runtime state checksum mismatch (expected ${expectedChecksum}, found ${parsed.data.checksumSha256}).`,
        'CHECKSUM_MISMATCH',
      );
    }
    return {
      envelope: parsed.data,
      migration: {
        migrated: false,
        fromVersion: ENGINEERING_RUNTIME_SCHEMA_VERSION,
        toVersion: ENGINEERING_RUNTIME_SCHEMA_VERSION,
        notes: [],
      },
    };
  }

  // Case 2: Unwrapped v0 / pre-envelope state (schemaVersion === 0 or omitted with projectId/projectRoot)
  const rawVersionValue = raw['schemaVersion'];
  const rawVersion = typeof rawVersionValue === 'number' ? rawVersionValue : 0;
  if (rawVersion === 0 && 'projectId' in raw && 'projectRoot' in raw) {
    const candidateState = EngineeringRuntimeStateSchema.safeParse({
      ...raw,
      schemaVersion: ENGINEERING_RUNTIME_SCHEMA_VERSION,
    });
    if (!candidateState.success) {
      throw new EngineeringStateError(
        `Failed to migrate v0 engineering state: ${candidateState.error.issues.map((i) => i.message).join('; ')}`,
        'CORRUPT_STATE',
      );
    }
    const checksumSha256 = computeStateChecksum(candidateState.data);
    return {
      envelope: {
        schemaVersion: ENGINEERING_RUNTIME_SCHEMA_VERSION,
        checksumSha256,
        state: candidateState.data,
      },
      migration: {
        migrated: true,
        fromVersion: 0,
        toVersion: ENGINEERING_RUNTIME_SCHEMA_VERSION,
        notes: [
          'Wrapped legacy v0 engineering state into integrity-checked v1 envelope.',
        ],
      },
    };
  }

  if (
    typeof rawVersionValue === 'number' &&
    rawVersionValue > ENGINEERING_RUNTIME_SCHEMA_VERSION
  ) {
    throw new EngineeringStateError(
      `Unsupported engineering runtime schemaVersion ${rawVersionValue} (supported: <= ${ENGINEERING_RUNTIME_SCHEMA_VERSION}).`,
      'UNSUPPORTED_SCHEMA',
    );
  }

  throw new EngineeringStateError(
    'Unrecognized engineering runtime state format.',
    'CORRUPT_STATE',
  );
}

export class EngineeringRuntimeStore {
  readonly stateFilePath: string;
  private cachedState: EngineeringRuntimeState | null = null;
  private lastMigration: MigrationReport | null = null;

  constructor(
    readonly runtimeDir: string,
    readonly projectId: string,
    readonly projectRoot: string,
    readonly spaceDir: string,
  ) {
    this.stateFilePath = path.join(runtimeDir, RUNTIME_STATE_FILENAME);
  }

  getLastMigration(): MigrationReport | null {
    return this.lastMigration;
  }

  private assertProjectIsolation(state: EngineeringRuntimeState): void {
    const expectedRoot = normalizePath(resolveToRealPath(this.projectRoot));
    const actualRoot = normalizePath(resolveToRealPath(state.projectRoot));
    if (expectedRoot !== actualRoot) {
      throw new EngineeringStateError(
        `Cross-project state mismatch: runtime store belongs to '${state.projectRoot}', not '${this.projectRoot}'.`,
        'PROJECT_MISMATCH',
      );
    }
  }

  private async withFileLock<T>(fn: () => Promise<T>): Promise<T> {
    return withPathLock(`eng-runtime:${this.stateFilePath}`, async () => {
      await fs.promises.mkdir(this.runtimeDir, { recursive: true });
      const lockTarget = this.stateFilePath;
      const fileExisted = fs.existsSync(lockTarget);
      if (!fileExisted) {
        // proper-lockfile requires the target file to exist when locking it directly,
        // or we can lock the runtimeDir itself. Locking runtimeDir works even before state.json exists.
      }
      const release = await lockfile.lock(this.runtimeDir, {
        retries: {
          retries: 10,
          factor: 1.3,
          minTimeout: 25,
          maxTimeout: 250,
        },
        stale: 10_000,
        realpath: false,
      });
      try {
        return await fn();
      } finally {
        await release().catch(() => {});
      }
    });
  }

  private async readAndVerifyFromDisk(): Promise<EngineeringRuntimeState> {
    if (!fs.existsSync(this.stateFilePath)) {
      const fresh = createEmptyState(
        this.projectId,
        this.projectRoot,
        this.spaceDir,
      );
      this.cachedState = fresh;
      return fresh;
    }

    const rawText = await fs.promises.readFile(this.stateFilePath, 'utf8');
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch (error) {
      const quarantinePath = await this.quarantineCorruptFile();
      throw new EngineeringStateError(
        `Malformed JSON in engineering runtime state (${String(error)}). Quarantined to '${quarantinePath}'.`,
        'CORRUPT_STATE',
        quarantinePath,
      );
    }

    try {
      const { envelope, migration } = migrateRuntimeStatePayload(parsedJson);
      this.assertProjectIsolation(envelope.state);
      this.lastMigration = migration;

      if (migration.migrated) {
        await this.writeStateToDisk(envelope.state);
      }

      this.cachedState = envelope.state;
      return envelope.state;
    } catch (error) {
      if (
        error instanceof EngineeringStateError &&
        (error.code === 'CORRUPT_STATE' || error.code === 'CHECKSUM_MISMATCH')
      ) {
        const quarantinePath = await this.quarantineCorruptFile();
        throw new EngineeringStateError(
          `${error.message} Quarantined to '${quarantinePath}'.`,
          error.code,
          quarantinePath,
        );
      }
      throw error;
    }
  }

  private async quarantineCorruptFile(): Promise<string> {
    const quarantinePath = `${this.stateFilePath}.corrupt.${Date.now()}`;
    if (fs.existsSync(this.stateFilePath)) {
      await fs.promises.copyFile(this.stateFilePath, quarantinePath);
    }
    return quarantinePath;
  }

  private async writeStateToDisk(
    state: EngineeringRuntimeState,
  ): Promise<void> {
    const validated = EngineeringRuntimeStateSchema.parse({
      ...state,
      schemaVersion: ENGINEERING_RUNTIME_SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
    });
    const envelope: PersistedEngineeringRuntimeEnvelope = {
      schemaVersion: ENGINEERING_RUNTIME_SCHEMA_VERSION,
      checksumSha256: computeStateChecksum(validated),
      state: validated,
    };
    const serialized = `${JSON.stringify(envelope, null, 2)}\n`;
    await writeFileAtomic(this.stateFilePath, serialized, 0o600);
    this.cachedState = validated;
  }

  async load(): Promise<EngineeringRuntimeState> {
    return this.withFileLock(async () => this.readAndVerifyFromDisk());
  }

  async update(
    mutator: (
      draft: EngineeringRuntimeState,
    ) =>
      | EngineeringRuntimeState
      | void
      | Promise<EngineeringRuntimeState | void>,
  ): Promise<EngineeringRuntimeState> {
    return this.withFileLock(async () => {
      const current = await this.readAndVerifyFromDisk();
      const draft: EngineeringRuntimeState = structuredClone(current);
      const result = await mutator(draft);
      const nextState = result ?? draft;
      this.assertProjectIsolation(nextState);
      await this.writeStateToDisk(nextState);
      return this.cachedState!;
    });
  }

  getCachedSnapshot(): EngineeringRuntimeState | null {
    return this.cachedState ? structuredClone(this.cachedState) : null;
  }
}
