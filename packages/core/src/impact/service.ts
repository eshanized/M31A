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

/**
 * High-level lifecycle service coordinating M31A Impact indexing and queries.
 */
export class ImpactService {
  private indexer: ImpactIndexer | null = null;
  private engine: ImpactAnalysisEngine | null = null;
  private readonly options: ImpactServiceOptions;

  constructor(options: ImpactServiceOptions) {
    this.options = options;
  }

  private async ensureReady(): Promise<{
    indexer: ImpactIndexer;
    engine: ImpactAnalysisEngine;
  }> {
    if (!this.indexer || !this.engine) {
      await this.options.storage.initialize();
      const indexFilePath = path.join(
        this.options.storage.getProjectTempDir(),
        'impact',
        'index-v1.json',
      );
      this.indexer = new ImpactIndexer({
        workspaceContext: this.options.workspaceContext,
        indexFilePath,
        settings: this.options.settings,
      });
      this.engine = new ImpactAnalysisEngine(
        this.indexer,
        this.options.ideEnricher,
      );
    }
    return { indexer: this.indexer, engine: this.engine };
  }

  async syncIndex(options?: {
    forceRebuild?: boolean;
    signal?: AbortSignal;
  }): Promise<IndexSyncStats> {
    const { indexer } = await this.ensureReady();
    return indexer.ensureIndexed(options);
  }

  async updateFiles(
    changedFiles: readonly string[],
    deletedFiles: readonly string[] = [],
    signal?: AbortSignal,
  ): Promise<IndexSyncStats> {
    const { indexer } = await this.ensureReady();
    return indexer.updateFiles(changedFiles, deletedFiles, signal);
  }

  async analyzeSymbol(
    query: SymbolImpactQuery & { refresh?: boolean },
  ): Promise<ImpactReport> {
    const { indexer, engine } = await this.ensureReady();
    if (query.refresh !== false) {
      await indexer.ensureIndexed({ signal: query.signal });
    }
    return engine.analyzeSymbol(query);
  }

  async analyzeFile(
    query: FileImpactQuery & { refresh?: boolean },
  ): Promise<ImpactReport> {
    const { indexer, engine } = await this.ensureReady();
    if (query.refresh !== false) {
      await indexer.ensureIndexed({ signal: query.signal });
    }
    return engine.analyzeFile(query);
  }

  async analyzeDiff(
    query: DiffImpactQuery & { refresh?: boolean },
  ): Promise<ImpactReport> {
    const { indexer, engine } = await this.ensureReady();
    if (query.refresh !== false) {
      await indexer.ensureIndexed({ signal: query.signal });
    }
    return engine.analyzeDiff(query);
  }

  async explainDependency(
    query: ExplainDependencyQuery & { refresh?: boolean },
  ): Promise<ImpactReport> {
    const { indexer, engine } = await this.ensureReady();
    if (query.refresh !== false) {
      await indexer.ensureIndexed({ signal: query.signal });
    }
    return engine.explainDependency(query);
  }

  async getStatus(options?: {
    refresh?: boolean;
    signal?: AbortSignal;
  }): Promise<ImpactReport> {
    const { indexer, engine } = await this.ensureReady();
    if (options?.refresh) {
      await indexer.ensureIndexed({ signal: options.signal });
    }
    return engine.getStatusReport(options?.signal);
  }

  dispose(): void {
    this.indexer?.dispose();
    this.indexer = null;
    this.engine = null;
  }
}
