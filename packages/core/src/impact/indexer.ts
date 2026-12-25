/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as crypto from 'node:crypto';
import * as path from 'node:path';
import type { WorkspaceContext } from '../utils/workspaceContext.js';
import {
  computeConfigFingerprint,
  createImpactSettings,
  type ImpactSettings,
} from './config.js';
import { SemanticDependencyGraph } from './graph.js';
import { ImpactIndexStore } from './persistence.js';
import { JsonManifestProvider } from './providers/jsonManifestProvider.js';
import {
  LanguageProviderRegistry,
  type TsConfigPathMapping,
  type WorkspacePackageEntry,
} from './providers/provider.js';
import { PythonLanguageProvider } from './providers/pythonProvider.js';
import { TypeScriptLanguageProvider } from './providers/typescriptProvider.js';
import {
  ImpactSourceDiscovery,
  type DiscoveredSourceFile,
} from './sourceDiscovery.js';
import {
  IMPACT_SCHEMA_VERSION,
  type AnalysisCoverage,
  type IndexedFileRecord,
  type ParsedFileFacts,
  type SerializedImpactIndex,
} from './types.js';

function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error('Impact indexing aborted.');
  }
}

export interface IndexSyncStats {
  totalDiscoveredFiles: number;
  indexedFiles: number;
  parsedFiles: number;
  reusedCachedFiles: number;
  removedFiles: number;
  renamedFiles: number;
  skippedBinaryOrOversized: number;
  skippedIgnored: number;
  skippedSymlinkEscapes: number;
  unsupportedFiles: number;
  truncated: boolean;
  configFingerprint: string;
  lastUpdated: string;
  rebuiltFromScratch: boolean;
  recoveryNote?: string;
}

export interface ImpactIndexerOptions {
  workspaceContext: WorkspaceContext;
  indexFilePath?: string;
  settings?: Partial<ImpactSettings>;
  registry?: LanguageProviderRegistry;
}

export function createDefaultLanguageRegistry(): LanguageProviderRegistry {
  const registry = new LanguageProviderRegistry();
  registry.register(new JsonManifestProvider());
  registry.register(new TypeScriptLanguageProvider());
  registry.register(new PythonLanguageProvider());
  return registry;
}

/**
 * Coordinates incremental workspace indexing, config invalidation, concurrency locking,
 * cancellation safety, and atomic persistence.
 */
export class ImpactIndexer {
  private readonly workspaceContext: WorkspaceContext;
  private readonly settings: ImpactSettings;
  private readonly discovery: ImpactSourceDiscovery;
  private readonly registry: LanguageProviderRegistry;
  private readonly store: ImpactIndexStore | null;
  private readonly graph = new SemanticDependencyGraph();

  private records = new Map<string, IndexedFileRecord>();
  private currentConfigFingerprint = '';
  private lastStats: IndexSyncStats | null = null;
  private lastUpdated = new Date(0).toISOString();
  private loadedFromDisk = false;
  private activeOperation: Promise<IndexSyncStats> | null = null;
  private disposed = false;
  private unsubscribeWorkspace?: () => void;

  constructor(options: ImpactIndexerOptions) {
    this.workspaceContext = options.workspaceContext;
    this.settings = createImpactSettings(options.settings);
    this.discovery = new ImpactSourceDiscovery(this.settings);
    this.registry = options.registry ?? createDefaultLanguageRegistry();
    this.store =
      this.settings.enablePersistence && options.indexFilePath
        ? new ImpactIndexStore(options.indexFilePath)
        : null;

    this.unsubscribeWorkspace = this.workspaceContext.onDirectoriesChanged(
      () => {
        // Mark fingerprint stale so next ensureIndexed reconciles roots incrementally
        this.currentConfigFingerprint = '';
      },
    );
  }

  getGraph(): SemanticDependencyGraph {
    return this.graph;
  }

  getSettings(): ImpactSettings {
    return this.settings;
  }

  getLastStats(): IndexSyncStats | null {
    return this.lastStats;
  }

  getWorkspaceRoots(): string[] {
    return this.discovery.resolveWorkspaceRoots(this.workspaceContext);
  }

  getConfigFingerprint(): string {
    return this.currentConfigFingerprint;
  }

  getLastUpdated(): string {
    return this.lastUpdated;
  }

  dispose(): void {
    this.disposed = true;
    this.unsubscribeWorkspace?.();
    this.unsubscribeWorkspace = undefined;
    this.graph.clear();
    this.records.clear();
  }

  /** Waits for an already-running operation to settle after disposal/cancellation. */
  async waitForIdle(): Promise<void> {
    await this.activeOperation?.catch(() => {});
  }

  /**
   * Ensures the semantic index is synchronized with the current workspace on disk.
   * Serializes concurrent callers via a single-flight lock to avoid index corruption.
   */
  async ensureIndexed(options?: {
    forceRebuild?: boolean;
    signal?: AbortSignal;
  }): Promise<IndexSyncStats> {
    if (this.disposed) {
      throw new Error('ImpactIndexer has been disposed.');
    }
    throwIfAborted(options?.signal);

    // Serialize concurrent indexing operations
    while (this.activeOperation) {
      await this.activeOperation.catch(() => {});
      throwIfAborted(options?.signal);
      if (!options?.forceRebuild && this.lastStats) {
        // Proceed with a fresh quick reconciliation to catch any disk changes
        break;
      }
    }

    const op = this.runSync(options);
    this.activeOperation = op;
    try {
      return await op;
    } finally {
      if (this.activeOperation === op) {
        this.activeOperation = null;
      }
    }
  }

  /**
   * Incrementally updates specific changed/deleted file paths without crawling the whole repo.
   */
  async updateFiles(
    changedFilePaths: readonly string[],
    deletedFilePaths: readonly string[] = [],
    signal?: AbortSignal,
  ): Promise<IndexSyncStats> {
    if (this.disposed) {
      throw new Error('ImpactIndexer has been disposed.');
    }
    throwIfAborted(signal);

    while (this.activeOperation) {
      await this.activeOperation.catch(() => {});
      throwIfAborted(signal);
    }

    const op = this.runIncrementalPatch(
      changedFilePaths,
      deletedFilePaths,
      signal,
    );
    this.activeOperation = op;
    try {
      return await op;
    } finally {
      if (this.activeOperation === op) {
        this.activeOperation = null;
      }
    }
  }

  getCoverageSnapshot(): AnalysisCoverage {
    const languages: Record<string, number> = {};
    let supportedFiles = 0;
    let unsupportedFiles = 0;

    for (const record of this.records.values()) {
      const lang = record.facts.language;
      languages[lang] = (languages[lang] ?? 0) + 1;
      if (record.facts.providerId === 'unsupported') {
        unsupportedFiles++;
      } else {
        supportedFiles++;
      }
    }

    return {
      totalDiscoveredFiles:
        this.lastStats?.totalDiscoveredFiles ?? this.records.size,
      indexedFiles: this.records.size,
      supportedFiles,
      unsupportedFiles,
      skippedFiles:
        (this.lastStats?.skippedBinaryOrOversized ?? 0) +
        (this.lastStats?.skippedIgnored ?? 0) +
        (this.lastStats?.skippedSymlinkEscapes ?? 0),
      staleFilesRefreshed: this.lastStats?.parsedFiles ?? 0,
      languages,
      truncated: this.lastStats?.truncated ?? false,
    };
  }

  private async runSync(options?: {
    forceRebuild?: boolean;
    signal?: AbortSignal;
  }): Promise<IndexSyncStats> {
    const signal = options?.signal;
    throwIfAborted(signal);
    const preparePromises = this.registry
      .getProviders()
      .map((provider) => provider.prepare?.())
      .filter((p): p is Promise<void> => p !== undefined);
    if (preparePromises.length > 0) {
      await Promise.all(preparePromises);
    }

    let recoveryNote: string | undefined;
    let rebuiltFromScratch = Boolean(options?.forceRebuild);

    // Load persisted cache on first access if not forcing rebuild
    if (!this.loadedFromDisk && this.store && !options?.forceRebuild) {
      const loaded = await this.store.load();
      this.loadedFromDisk = true;
      if (loaded.status === 'loaded' && loaded.index) {
        this.records = new Map(Object.entries(loaded.index.files));
        this.currentConfigFingerprint = loaded.index.configFingerprint;
        this.lastUpdated = loaded.index.updatedAt;
      } else if (loaded.status !== 'missing') {
        recoveryNote = loaded.reason;
        rebuiltFromScratch = true;
        this.records.clear();
      }
    } else if (options?.forceRebuild) {
      this.records.clear();
      this.loadedFromDisk = true;
    }

    const discoveryResult = await this.discovery.discover(
      this.workspaceContext,
      signal,
    );
    throwIfAborted(signal);

    const discoveredMap = new Map<string, DiscoveredSourceFile>();
    for (const file of discoveryResult.files) {
      discoveredMap.set(toPosix(file.filePath), file);
    }

    // Two-pass manifest discovery so package.json/tsconfig.json changes invalidate dependents
    const manifestProvider = new JsonManifestProvider();
    const manifestHashes: Record<string, string> = {};
    const parsedManifests = new Map<string, IndexedFileRecord>();

    for (const [filePath, file] of discoveredMap.entries()) {
      if (!manifestProvider.canHandle(filePath)) {
        continue;
      }
      throwIfAborted(signal);
      const existing = this.records.get(filePath);
      // Verify content even when mtime and size are unchanged: a caller can
      // rewrite a file and restore its timestamp.
      const readRes = await this.discovery.readSourceText(filePath, file.size);
      if (!readRes.ok) {
        continue;
      }
      manifestHashes[filePath] = readRes.contentHash;
      if (
        !options?.forceRebuild &&
        existing &&
        existing.contentHash === readRes.contentHash
      ) {
        parsedManifests.set(filePath, {
          ...existing,
          mtimeMs: file.mtimeMs,
          size: file.size,
        });
        continue;
      }
      const facts = manifestProvider.parseFile({
        filePath,
        workspaceRoot: file.workspaceRoot,
        relativePath: file.relativePath,
        content: readRes.content,
        contentHash: readRes.contentHash,
        knownFiles: new Set(discoveredMap.keys()),
        workspacePackages: new Map(),
        tsconfigMappings: [],
      });
      parsedManifests.set(filePath, {
        filePath,
        workspaceRoot: file.workspaceRoot,
        relativePath: file.relativePath,
        mtimeMs: file.mtimeMs,
        size: file.size,
        contentHash: readRes.contentHash,
        configFingerprint: '',
        facts,
      });
    }

    const nextConfigFingerprint = computeConfigFingerprint({
      settings: this.settings,
      workspaceRoots: discoveryResult.roots,
      providerVersions: this.registry.getProviderVersions(),
      manifestHashes,
      ignoreFingerprints: discoveryResult.ignoreFingerprints,
    });

    const configChanged =
      this.currentConfigFingerprint !== '' &&
      this.currentConfigFingerprint !== nextConfigFingerprint;
    if (configChanged) {
      rebuiltFromScratch = true;
    }

    // Build resolution context from manifests
    const { workspacePackages, tsconfigMappings } = this.buildResolutionTables(
      parsedManifests.values(),
    );
    const knownFilesSet = new Set(discoveredMap.keys());

    const discoveredPaths = new Set(discoveredMap.keys());
    const addedPaths = new Set<string>();
    for (const filePath of discoveredPaths) {
      if (!this.records.has(filePath)) {
        addedPaths.add(filePath);
      }
    }

    // Build working copy of records so cancellation leaves prior state intact
    const nextRecords = new Map<string, IndexedFileRecord>();
    const deletedPaths = new Set<string>();
    const deletedHashes = new Map<string, string>();
    let removedFiles = 0;

    for (const [oldPath, oldRec] of this.records.entries()) {
      if (!discoveredMap.has(oldPath)) {
        removedFiles++;
        deletedPaths.add(oldPath);
        deletedHashes.set(oldRec.contentHash, oldPath);
      }
    }

    const shouldReparseForLinkChanges = (
      existing: IndexedFileRecord,
    ): boolean => {
      // New files can change the preferred target of an already-resolved import.
      if (addedPaths.size > 0) {
        return true;
      }
      if (deletedPaths.size > 0) {
        const referencesDeleted =
          existing.facts.imports.some(
            (i) => i.resolvedFilePath && deletedPaths.has(i.resolvedFilePath),
          ) ||
          existing.facts.exports.some(
            (e) =>
              e.resolvedTargetFilePath &&
              deletedPaths.has(e.resolvedTargetFilePath),
          );
        if (referencesDeleted) {
          return true;
        }
      }
      return false;
    };

    let parsedFiles = 0;
    let reusedCachedFiles = 0;
    let skippedBinaryOrOversized = discoveryResult.skipped.binaryOrOversized;
    let unsupportedFiles = 0;
    let renamedFiles = 0;

    for (const [filePath, file] of discoveredMap.entries()) {
      throwIfAborted(signal);

      const manifestRec = parsedManifests.get(filePath);
      if (manifestRec) {
        const updatedRec: IndexedFileRecord = {
          ...manifestRec,
          configFingerprint: nextConfigFingerprint,
        };
        nextRecords.set(filePath, updatedRec);
        if (
          this.records.get(filePath)?.contentHash !== manifestRec.contentHash
        ) {
          parsedFiles++;
        } else {
          reusedCachedFiles++;
        }
        continue;
      }

      const existing = this.records.get(filePath);
      const needsRelinkParse = existing
        ? shouldReparseForLinkChanges(existing)
        : false;
      const readRes = await this.discovery.readSourceText(filePath, file.size);
      if (!readRes.ok) {
        skippedBinaryOrOversized++;
        continue;
      }

      // Reuse parsed facts only after verifying the content hash.
      if (
        !rebuiltFromScratch &&
        !needsRelinkParse &&
        existing &&
        existing.configFingerprint === nextConfigFingerprint &&
        existing.contentHash === readRes.contentHash
      ) {
        nextRecords.set(filePath, {
          ...existing,
          mtimeMs: file.mtimeMs,
          size: file.size,
        });
        reusedCachedFiles++;
        if (existing.facts.providerId === 'unsupported') {
          unsupportedFiles++;
        }
        continue;
      }

      if (deletedHashes.has(readRes.contentHash)) {
        renamedFiles++;
      }

      const provider = this.registry.getProvider(filePath);
      let facts: ParsedFileFacts;
      if (provider) {
        facts = provider.parseFile({
          filePath,
          workspaceRoot: file.workspaceRoot,
          relativePath: file.relativePath,
          content: readRes.content,
          contentHash: readRes.contentHash,
          knownFiles: knownFilesSet,
          workspacePackages,
          tsconfigMappings,
        });
      } else {
        unsupportedFiles++;
        facts = this.registry.createUnsupportedFacts({
          filePath,
          workspaceRoot: file.workspaceRoot,
          relativePath: file.relativePath,
          contentHash: readRes.contentHash,
        });
      }

      parsedFiles++;
      nextRecords.set(filePath, {
        filePath,
        workspaceRoot: file.workspaceRoot,
        relativePath: file.relativePath,
        mtimeMs: file.mtimeMs,
        size: file.size,
        contentHash: readRes.contentHash,
        configFingerprint: nextConfigFingerprint,
        facts,
      });
    }

    throwIfAborted(signal);
    if (this.disposed) {
      throw new Error('ImpactIndexer has been disposed.');
    }

    // Commit atomically to memory, rebuild graph, and persist
    this.records = nextRecords;
    this.currentConfigFingerprint = nextConfigFingerprint;
    this.lastUpdated = new Date().toISOString();
    this.graph.rebuildFromFacts(
      Array.from(nextRecords.values(), (rec) => rec.facts),
    );

    if (this.store) {
      const filesObj: Record<string, IndexedFileRecord> = {};
      for (const [k, v] of nextRecords.entries()) {
        filesObj[k] = v;
      }
      const serialized: SerializedImpactIndex = {
        schemaVersion: IMPACT_SCHEMA_VERSION,
        workspaceRoots: discoveryResult.roots,
        configFingerprint: nextConfigFingerprint,
        createdAt: this.lastUpdated,
        updatedAt: this.lastUpdated,
        files: filesObj,
      };
      try {
        await this.store.save(serialized);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        recoveryNote = recoveryNote
          ? `${recoveryNote}; Index cache save skipped: ${msg}`
          : `Index cache save skipped: ${msg}`;
      }
    }

    const stats: IndexSyncStats = {
      totalDiscoveredFiles: discoveryResult.files.length,
      indexedFiles: nextRecords.size,
      parsedFiles,
      reusedCachedFiles,
      removedFiles,
      renamedFiles,
      skippedBinaryOrOversized,
      skippedIgnored: discoveryResult.skipped.ignored,
      skippedSymlinkEscapes: discoveryResult.skipped.symlinkEscapes,
      unsupportedFiles,
      truncated: discoveryResult.truncated,
      configFingerprint: nextConfigFingerprint,
      lastUpdated: this.lastUpdated,
      rebuiltFromScratch,
      recoveryNote,
    };
    this.lastStats = stats;
    return stats;
  }

  private async runIncrementalPatch(
    changedFilePaths: readonly string[],
    deletedFilePaths: readonly string[],
    signal?: AbortSignal,
  ): Promise<IndexSyncStats> {
    const preparePromises = this.registry
      .getProviders()
      .map((provider) => provider.prepare?.())
      .filter((p): p is Promise<void> => p !== undefined);
    if (preparePromises.length > 0) {
      await Promise.all(preparePromises);
    }
    if (!this.currentConfigFingerprint) {
      return this.runSync({ signal });
    }

    // If any manifest or ignore file changed, fall back to full config-aware sync
    for (const p of [...changedFilePaths, ...deletedFilePaths]) {
      const base = path.basename(p).toLowerCase();
      if (
        base === 'package.json' ||
        base.startsWith('tsconfig') ||
        base === '.gitignore' ||
        base === '.m31aignore'
      ) {
        return this.runSync({ signal });
      }
    }

    const nextRecords = new Map(this.records);
    let removedFiles = 0;
    let parsedFiles = 0;
    const deletedSet = new Set<string>();

    for (const delPath of deletedFilePaths) {
      const norm = toPosix(
        path.resolve(this.workspaceContext.targetDir, delPath),
      );
      if (nextRecords.delete(norm)) {
        removedFiles++;
        deletedSet.add(norm);
      }
    }

    const knownFilesSet = new Set(nextRecords.keys());
    const unavailablePaths = new Set<string>();
    const roots = this.getWorkspaceRoots();

    // First register newly added paths into knownFilesSet before parsing
    const resolvedTargets: Array<{
      filePath: string;
      workspaceRoot: string;
      relativePath: string;
      mtimeMs: number;
      size: number;
      forceReparse?: boolean;
    }> = [];
    const targetPathSet = new Set<string>();
    let skippedIgnored = 0;
    let skippedSymlinkEscapes = 0;
    let skippedBinaryOrOversized = 0;

    let hasNewFiles = false;
    for (const rawPath of changedFilePaths) {
      throwIfAborted(signal);
      const validation = this.discovery.validateFile(
        this.workspaceContext,
        rawPath,
      );
      if (!validation.allowed) {
        if (validation.reason === 'ignored') {
          skippedIgnored++;
        } else if (validation.reason === 'symlink_escape') {
          skippedSymlinkEscapes++;
        }
        const candidatePath = toPosix(
          path.resolve(this.workspaceContext.targetDir, rawPath),
        );
        if (nextRecords.delete(candidatePath)) {
          removedFiles++;
          knownFilesSet.delete(candidatePath);
          unavailablePaths.add(candidatePath);
        }
        continue;
      }
      const file = validation.file;
      const abs = toPosix(file.filePath);
      if (!nextRecords.has(abs)) {
        hasNewFiles = true;
      }
      knownFilesSet.add(abs);
      targetPathSet.add(abs);
      resolvedTargets.push({
        filePath: abs,
        workspaceRoot: file.workspaceRoot,
        relativePath: file.relativePath,
        mtimeMs: file.mtimeMs,
        size: file.size,
      });
    }

    // Re-parse files whose resolved imports/exports targeted a deleted file or had missing_target when files are added
    if (deletedSet.size > 0 || hasNewFiles) {
      for (const [existingPath, rec] of nextRecords.entries()) {
        if (targetPathSet.has(existingPath)) {
          continue;
        }
        const referencesDeleted =
          deletedSet.size > 0 &&
          (rec.facts.imports.some(
            (i) => i.resolvedFilePath && deletedSet.has(i.resolvedFilePath),
          ) ||
            rec.facts.exports.some(
              (e) =>
                e.resolvedTargetFilePath &&
                deletedSet.has(e.resolvedTargetFilePath),
            ));
        // Any newly added source file can change resolution precedence, so
        // refresh existing importers instead of only known-missing references.
        const resolutionMayChange = hasNewFiles;
        if (referencesDeleted || resolutionMayChange) {
          targetPathSet.add(existingPath);
          resolvedTargets.push({
            filePath: existingPath,
            workspaceRoot: rec.workspaceRoot,
            relativePath: rec.relativePath,
            mtimeMs: rec.mtimeMs,
            size: rec.size,
            forceReparse: true,
          });
        }
      }
    }

    const { workspacePackages, tsconfigMappings } = this.buildResolutionTables(
      Array.from(nextRecords.values()),
    );

    for (const target of resolvedTargets) {
      throwIfAborted(signal);
      const readRes = await this.discovery.readSourceText(
        target.filePath,
        target.size,
      );
      if (!readRes.ok) {
        skippedBinaryOrOversized++;
        if (nextRecords.delete(target.filePath)) {
          removedFiles++;
        }
        knownFilesSet.delete(target.filePath);
        unavailablePaths.add(target.filePath);
        continue;
      }
      const existing = nextRecords.get(target.filePath);
      if (
        !target.forceReparse &&
        existing &&
        existing.contentHash === readRes.contentHash
      ) {
        continue;
      }

      const provider = this.registry.getProvider(target.filePath);
      const facts = provider
        ? provider.parseFile({
            filePath: target.filePath,
            workspaceRoot: target.workspaceRoot,
            relativePath: target.relativePath,
            content: readRes.content,
            contentHash: readRes.contentHash,
            knownFiles: knownFilesSet,
            workspacePackages,
            tsconfigMappings,
          })
        : this.registry.createUnsupportedFacts({
            filePath: target.filePath,
            workspaceRoot: target.workspaceRoot,
            relativePath: target.relativePath,
            contentHash: readRes.contentHash,
          });

      parsedFiles++;
      nextRecords.set(target.filePath, {
        filePath: target.filePath,
        workspaceRoot: target.workspaceRoot,
        relativePath: target.relativePath,
        mtimeMs: target.mtimeMs,
        size: target.size,
        contentHash: readRes.contentHash,
        configFingerprint: this.currentConfigFingerprint,
        facts,
      });
    }

    const reparsedDependents = new Set<string>();
    let pendingUnavailablePaths = Array.from(unavailablePaths);
    while (pendingUnavailablePaths.length > 0) {
      throwIfAborted(signal);
      const unavailableBatch = new Set(pendingUnavailablePaths);
      pendingUnavailablePaths = [];

      const dependents = Array.from(nextRecords.values()).filter((record) => {
        if (reparsedDependents.has(record.filePath)) {
          return false;
        }
        return (
          record.facts.imports.some(
            (item) =>
              item.resolvedFilePath &&
              unavailableBatch.has(toPosix(item.resolvedFilePath)),
          ) ||
          record.facts.exports.some(
            (item) =>
              item.resolvedTargetFilePath &&
              unavailableBatch.has(toPosix(item.resolvedTargetFilePath)),
          )
        );
      });

      for (const record of dependents) {
        throwIfAborted(signal);
        reparsedDependents.add(record.filePath);
        const readRes = await this.discovery.readSourceText(
          record.filePath,
          record.size,
        );
        if (!readRes.ok) {
          skippedBinaryOrOversized++;
          if (nextRecords.delete(record.filePath)) {
            removedFiles++;
            knownFilesSet.delete(record.filePath);
            pendingUnavailablePaths.push(record.filePath);
          }
          continue;
        }

        const provider = this.registry.getProvider(record.filePath);
        const facts = provider
          ? provider.parseFile({
              filePath: record.filePath,
              workspaceRoot: record.workspaceRoot,
              relativePath: record.relativePath,
              content: readRes.content,
              contentHash: readRes.contentHash,
              knownFiles: knownFilesSet,
              workspacePackages,
              tsconfigMappings,
            })
          : this.registry.createUnsupportedFacts({
              filePath: record.filePath,
              workspaceRoot: record.workspaceRoot,
              relativePath: record.relativePath,
              contentHash: readRes.contentHash,
            });

        parsedFiles++;
        nextRecords.set(record.filePath, {
          ...record,
          contentHash: readRes.contentHash,
          facts,
        });
      }
    }

    throwIfAborted(signal);
    if (this.disposed) {
      throw new Error('ImpactIndexer has been disposed.');
    }
    this.records = nextRecords;
    this.lastUpdated = new Date().toISOString();
    this.graph.rebuildFromFacts(
      Array.from(nextRecords.values(), (rec) => rec.facts),
    );

    if (this.store) {
      const filesObj: Record<string, IndexedFileRecord> = {};
      for (const [k, v] of nextRecords.entries()) {
        filesObj[k] = v;
      }
      try {
        await this.store.save({
          schemaVersion: IMPACT_SCHEMA_VERSION,
          workspaceRoots: roots,
          configFingerprint: this.currentConfigFingerprint,
          createdAt: this.lastUpdated,
          updatedAt: this.lastUpdated,
          files: filesObj,
        });
      } catch {
        // Keep in-memory index active if cache persistence fails (e.g. ENOSPC or read-only dir)
      }
    }

    const stats: IndexSyncStats = {
      totalDiscoveredFiles:
        this.lastStats?.totalDiscoveredFiles ?? nextRecords.size,
      indexedFiles: nextRecords.size,
      parsedFiles,
      reusedCachedFiles: Math.max(0, nextRecords.size - parsedFiles),
      removedFiles,
      renamedFiles: 0,
      skippedBinaryOrOversized,
      skippedIgnored,
      skippedSymlinkEscapes,
      unsupportedFiles: Array.from(nextRecords.values()).filter(
        (r) => r.facts.providerId === 'unsupported',
      ).length,
      truncated: this.lastStats?.truncated ?? false,
      configFingerprint: this.currentConfigFingerprint,
      lastUpdated: this.lastUpdated,
      rebuiltFromScratch: false,
    };
    this.lastStats = stats;
    return stats;
  }

  private buildResolutionTables(records: Iterable<IndexedFileRecord>): {
    workspacePackages: Map<string, WorkspacePackageEntry>;
    tsconfigMappings: TsConfigPathMapping[];
  } {
    const workspacePackages = new Map<string, WorkspacePackageEntry>();
    const tsconfigRecords = new Map<string, IndexedFileRecord>();

    for (const rec of records) {
      const manifest = rec.facts.manifest;
      if (!manifest) {
        continue;
      }
      if (manifest.kind === 'package-json' && manifest.packageName) {
        workspacePackages.set(manifest.packageName, {
          packageName: manifest.packageName,
          packageDir: toPosix(path.posix.dirname(rec.filePath)),
          manifestPath: rec.filePath,
          mainEntry: manifest.mainEntry,
          exportsMap: manifest.exportsMap,
        });
      } else if (manifest.kind === 'tsconfig-json') {
        tsconfigRecords.set(toPosix(rec.filePath), rec);
      }
    }

    const mappingCache = new Map<string, TsConfigPathMapping>();
    const resolveExtendedConfigPath = (
      configPath: string,
      extendsSpecifier: string,
    ): string | undefined => {
      // Only resolve workspace-relative extends within the indexed boundary.
      // Package-based extends remain unresolved rather than reading node_modules.
      if (
        !extendsSpecifier.startsWith('.') &&
        !path.posix.isAbsolute(extendsSpecifier)
      ) {
        return undefined;
      }
      const base = toPosix(
        path.resolve(path.dirname(configPath), extendsSpecifier),
      );
      const candidates = path.posix.extname(base)
        ? [base]
        : [base, `${base}.json`, path.posix.join(base, 'tsconfig.json')];
      return candidates.find((candidate) => tsconfigRecords.has(candidate));
    };

    const resolveTsConfigMapping = (
      configPath: string,
      visiting: ReadonlySet<string>,
    ): TsConfigPathMapping => {
      const cached = mappingCache.get(configPath);
      if (cached) {
        return cached;
      }
      const configDir = toPosix(path.dirname(configPath));
      if (visiting.has(configPath)) {
        return { tsconfigDir: configDir, paths: {} };
      }

      const record = tsconfigRecords.get(configPath);
      const manifest = record?.facts.manifest;
      if (!manifest || manifest.kind !== 'tsconfig-json') {
        return { tsconfigDir: configDir, paths: {} };
      }

      const nextVisiting = new Set(visiting);
      nextVisiting.add(configPath);
      let inheritedBaseUrl: string | undefined;
      const mergedPaths: Record<string, string[]> = {};

      for (const extendsSpecifier of manifest.extends ?? []) {
        const parentPath = resolveExtendedConfigPath(
          configPath,
          extendsSpecifier,
        );
        if (!parentPath) {
          continue;
        }
        const parent = resolveTsConfigMapping(parentPath, nextVisiting);
        if (parent.baseUrl) {
          inheritedBaseUrl = parent.baseUrl;
        }
        Object.assign(mergedPaths, parent.paths ?? {});
      }

      const baseUrl = manifest.baseUrl
        ? toPosix(path.resolve(configDir, manifest.baseUrl))
        : inheritedBaseUrl;
      const pathsBase = baseUrl ?? configDir;
      // Flatten inherited paths to absolute targets where they are declared so
      // a child config does not accidentally rebase its parent's mappings.
      for (const [alias, targets] of Object.entries(manifest.paths ?? {})) {
        mergedPaths[alias] = targets.map((target) =>
          toPosix(path.resolve(pathsBase, target)),
        );
      }

      const mapping: TsConfigPathMapping = {
        tsconfigDir: configDir,
        ...(baseUrl ? { baseUrl } : {}),
        paths: mergedPaths,
      };
      mappingCache.set(configPath, mapping);
      return mapping;
    };

    const tsconfigMappings = Array.from(tsconfigRecords.keys())
      .sort((left, right) => left.localeCompare(right))
      .map((configPath) => resolveTsConfigMapping(configPath, new Set()));

    return { workspacePackages, tsconfigMappings };
  }

  /** Computes a short content hash helper for external callers/tests. */
  static hashContent(content: string): string {
    return crypto.createHash('sha256').update(content).digest('hex');
  }
}
