/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as path from 'node:path';
import type { Storage } from '../config/storage.js';
import type { WorkspaceContext } from '../utils/workspaceContext.js';
import type { ImpactSettings } from './config.js';
import {
  ImpactAnalysisEngine,
  type DiffImpactQuery,
  type ExplainDependencyQuery,
  type FileImpactQuery,
  type IdeDiagnosticsEnricher,
  type SymbolImpactQuery,
} from './engine.js';
import { ImpactIndexer, type IndexSyncStats } from './indexer.js';
import type { ImpactReport } from './types.js';

export interface ImpactServiceOptions {
  workspaceContext: WorkspaceContext;
  storage: Storage;
  settings?: Partial<ImpactSettings>;
  ideEnricher?: IdeDiagnosticsEnricher;
}

interface ImpactRuntime {
  indexer: ImpactIndexer;
  engine: ImpactAnalysisEngine;
}

/**
 * High-level lifecycle service coordinating M31A Impact indexing and queries.
 * First-use construction is single-flight and disposal aborts and awaits active work.
 */
export class ImpactService {
  private indexer: ImpactIndexer | null = null;
  private engine: ImpactAnalysisEngine | null = null;
  private readonly options: ImpactServiceOptions;
  private readyPromise: Promise<ImpactRuntime> | null = null;
  private readonly disposalController = new AbortController();
  private disposePromise: Promise<void> | null = null;
  private disposed = false;

  constructor(options: ImpactServiceOptions) {
    this.options = options;
  }

  private assertUsable(signal?: AbortSignal): void {
    if (this.disposed) {
      throw new Error('ImpactService has been disposed.');
    }
    if (signal?.aborted || this.disposalController.signal.aborted) {
      throw new Error('Impact analysis aborted.');
    }
  }

  private async ensureReady(signal?: AbortSignal): Promise<ImpactRuntime> {
    this.assertUsable(signal);
    if (this.indexer && this.engine) {
      return { indexer: this.indexer, engine: this.engine };
    }

    this.readyPromise ??= (async () => {
      await this.options.storage.initialize();
      this.assertUsable(signal);
      const indexFilePath = path.join(
        this.options.storage.getProjectTempDir(),
        'impact',
        'index-v1.json',
      );
      const indexer = new ImpactIndexer({
        workspaceContext: this.options.workspaceContext,
        indexFilePath,
        settings: this.options.settings,
      });
      const engine = new ImpactAnalysisEngine(
        indexer,
        this.options.ideEnricher,
      );
      this.indexer = indexer;
      this.engine = engine;
      return { indexer, engine };
    })();

    try {
      return await this.readyPromise;
    } catch (error) {
      this.readyPromise = null;
      throw error;
    }
  }

  private async withSignal<T>(
    callerSignal: AbortSignal | undefined,
    operation: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    this.assertUsable(callerSignal);
    const controller = new AbortController();
    const abort = () => controller.abort();
    const disposalSignal = this.disposalController.signal;
    if (callerSignal?.aborted || disposalSignal.aborted) {
      controller.abort();
    } else {
      callerSignal?.addEventListener('abort', abort, { once: true });
      disposalSignal.addEventListener('abort', abort, { once: true });
    }

    try {
      return await operation(controller.signal);
    } finally {
      callerSignal?.removeEventListener('abort', abort);
      disposalSignal.removeEventListener('abort', abort);
    }
  }

  async syncIndex(options?: {
    forceRebuild?: boolean;
    signal?: AbortSignal;
  }): Promise<IndexSyncStats> {
    const { indexer } = await this.ensureReady(options?.signal);
    return this.withSignal(options?.signal, (signal) =>
      indexer.ensureIndexed({
        forceRebuild: options?.forceRebuild,
        signal,
      }),
    );
  }

  async updateFiles(
    changedFiles: readonly string[],
    deletedFiles: readonly string[] = [],
    signal?: AbortSignal,
  ): Promise<IndexSyncStats> {
    const { indexer } = await this.ensureReady(signal);
    return this.withSignal(signal, (linkedSignal) =>
      indexer.updateFiles(changedFiles, deletedFiles, linkedSignal),
    );
  }

  async analyzeSymbol(
    query: SymbolImpactQuery & { refresh?: boolean },
  ): Promise<ImpactReport> {
    const { indexer, engine } = await this.ensureReady(query.signal);
    return this.withSignal(query.signal, async (signal) => {
      if (query.refresh !== false) {
        await indexer.ensureIndexed({ signal });
      }
      return engine.analyzeSymbol({ ...query, signal });
    });
  }

  async analyzeFile(
    query: FileImpactQuery & { refresh?: boolean },
  ): Promise<ImpactReport> {
    const { indexer, engine } = await this.ensureReady(query.signal);
    return this.withSignal(query.signal, async (signal) => {
      if (query.refresh !== false) {
        await indexer.ensureIndexed({ signal });
      }
      return engine.analyzeFile({ ...query, signal });
    });
  }

  async analyzeDiff(
    query: DiffImpactQuery & { refresh?: boolean },
  ): Promise<ImpactReport> {
    const { indexer, engine } = await this.ensureReady(query.signal);
    return this.withSignal(query.signal, async (signal) => {
      if (query.refresh !== false) {
        await indexer.ensureIndexed({ signal });
      }
      return engine.analyzeDiff({ ...query, signal });
    });
  }

  async explainDependency(
    query: ExplainDependencyQuery & { refresh?: boolean },
  ): Promise<ImpactReport> {
    const { indexer, engine } = await this.ensureReady(query.signal);
    return this.withSignal(query.signal, async (signal) => {
      if (query.refresh !== false) {
        await indexer.ensureIndexed({ signal });
      }
      return engine.explainDependency({ ...query, signal });
    });
  }

  async getStatus(options?: {
    refresh?: boolean;
    signal?: AbortSignal;
  }): Promise<ImpactReport> {
    const { indexer, engine } = await this.ensureReady(options?.signal);
    return this.withSignal(options?.signal, async (signal) => {
      if (options?.refresh) {
        await indexer.ensureIndexed({ signal });
      }
      return engine.getStatusReport(signal);
    });
  }

  dispose(): Promise<void> {
    if (this.disposePromise) {
      return this.disposePromise;
    }
    this.disposed = true;
    this.disposalController.abort();
    this.disposePromise = (async () => {
      await this.readyPromise?.catch(() => {});
      const indexer = this.indexer;
      indexer?.dispose();
      await indexer?.waitForIdle();
      this.indexer = null;
      this.engine = null;
    })();
    return this.disposePromise;
  }
}
