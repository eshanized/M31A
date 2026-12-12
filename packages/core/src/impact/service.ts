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

export type DependencyRelation = 'dependent' | 'independent' | 'unknown';

export interface DependencyCheckResult {
  relation: DependencyRelation;
  visitedFiles: number;
  reason?: string;
}

export interface DependencyCheckQuery {
  source: string;
  target: string;
  refresh?: boolean;
  maxDepth?: number;
  maxFiles?: number;
  signal?: AbortSignal;
}

function toPosix(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

function normalizeFilePath(filePath: string): string {
  return toPosix(path.resolve(filePath));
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

  /**
   * Determines whether a workspace file has a statically established dependency
   * path to another file. Independence is returned only when the reachable
   * source closure is bounded, indexed, and contains no detected analysis gaps.
   * This remains static source analysis, not runtime proof or TypeChecker output.
   */
  async checkDependency(
    query: DependencyCheckQuery,
  ): Promise<DependencyCheckResult> {
    const { indexer } = await this.ensureReady(query.signal);
    return this.withSignal(query.signal, async (signal) => {
      if (query.refresh !== false) {
        await indexer.ensureIndexed({ signal });
      }

      const maxDepth = query.maxDepth ?? 64;
      const maxFiles = query.maxFiles ?? 10_000;
      if (!Number.isSafeInteger(maxDepth) || maxDepth < 1) {
        throw new Error('maxDepth must be a positive integer.');
      }
      if (!Number.isSafeInteger(maxFiles) || maxFiles < 1) {
        throw new Error('maxFiles must be a positive integer.');
      }

      const sourcePath = normalizeFilePath(query.source);
      const targetPath = normalizeFilePath(query.target);
      const graph = indexer.getGraph();
      const sourceNode = graph.getFileNode(sourcePath);
      const targetNode = graph.getFileNode(targetPath);
      if (!sourceNode || !targetNode) {
        return {
          relation: 'unknown',
          visitedFiles: 0,
          reason: 'One or both files are not present in the Impact index.',
        };
      }
      // Equality is meaningful only after confirming that the file is indexed.
      if (sourcePath === targetPath) {
        return { relation: 'dependent', visitedFiles: 1 };
      }
      if (indexer.getCoverageSnapshot().truncated) {
        return {
          relation: 'unknown',
          visitedFiles: 0,
          reason: 'The workspace index was truncated during source discovery.',
        };
      }

      const configFacts = graph
        .getAllFileFacts()
        .filter((facts) => facts.manifest?.kind === 'tsconfig-json');
      const configsByPath = new Map(
        configFacts.map((facts) => [normalizeFilePath(facts.filePath), facts]),
      );
      const nearestConfig = (filePath: string) => {
        let nearest: (typeof configFacts)[number] | undefined;
        let nearestLength = -1;
        for (const facts of configFacts) {
          const configDir = path.posix.dirname(
            normalizeFilePath(facts.filePath),
          );
          const relative = path.posix.relative(configDir, filePath);
          const isInside =
            relative === '' ||
            (relative !== '..' &&
              !relative.startsWith('../') &&
              !path.posix.isAbsolute(relative));
          if (isInside && configDir.length > nearestLength) {
            nearest = facts;
            nearestLength = configDir.length;
          }
        }
        return nearest;
      };
      const hasUnresolvedConfigAncestor = (
        config: (typeof configFacts)[number],
        visiting: ReadonlySet<string>,
      ): boolean => {
        const configPath = normalizeFilePath(config.filePath);
        if (visiting.has(configPath) || config.unresolved.length > 0) {
          return true;
        }
        const manifest = config.manifest;
        if (manifest?.kind !== 'tsconfig-json') {
          return true;
        }
        const nextVisiting = new Set(visiting);
        nextVisiting.add(configPath);
        for (const extendsSpecifier of manifest.extends ?? []) {
          if (
            !extendsSpecifier.startsWith('.') &&
            !path.posix.isAbsolute(extendsSpecifier)
          ) {
            return true;
          }
          const base = normalizeFilePath(
            path.resolve(path.dirname(configPath), extendsSpecifier),
          );
          const candidates = path.posix.extname(base)
            ? [base]
            : [base, `${base}.json`, path.posix.join(base, 'tsconfig.json')];
          const parentConfig = candidates
            .map((candidate) => configsByPath.get(candidate))
            .find((candidate) => candidate !== undefined);
          if (
            !parentConfig ||
            hasUnresolvedConfigAncestor(parentConfig, nextVisiting)
          ) {
            return true;
          }
        }
        return false;
      };

      const traversableKinds = new Set([
        'imports',
        're_exports',
        'calls',
        'references',
        'depends_on',
      ]);
      const queue: Array<{
        filePath: string;
        depth: number;
        certain: boolean;
      }> = [{ filePath: sourcePath, depth: 0, certain: true }];
      const visitedStates = new Set<string>();
      const visitedFiles = new Set<string>();
      let uncertain = false;
      let uncertaintyReason: string | undefined;

      while (queue.length > 0) {
        if (signal.aborted) {
          throw new Error('Impact analysis aborted.');
        }
        const current = queue.shift()!;
        const stateKey = `${current.filePath}|${current.certain ? 'certain' : 'uncertain'}`;
        if (visitedStates.has(stateKey)) {
          continue;
        }
        visitedStates.add(stateKey);
        visitedFiles.add(current.filePath);

        const facts = graph.getFileFacts(current.filePath);
        if (!facts || facts.providerId === 'unsupported') {
          uncertain = true;
          uncertaintyReason ??= `No supported source facts are available for ${current.filePath}.`;
        } else {
          if (facts.providerId === 'python-lexical') {
            uncertain = true;
            uncertaintyReason ??= `Python dependency extraction remains lexical for ${current.filePath}.`;
          }
          if (facts.unsupportedSyntax.length > 0) {
            uncertain = true;
            uncertaintyReason ??= `Unsupported syntax was detected in ${current.filePath}.`;
          }
          const unresolved = facts.unresolved.find(
            (item) => item.reason !== 'external_package',
          );
          if (unresolved) {
            uncertain = true;
            uncertaintyReason ??= `Unresolved source construct in ${current.filePath}: ${unresolved.specifierOrName}.`;
          }
        }

        const config = nearestConfig(current.filePath);
        if (config && hasUnresolvedConfigAncestor(config, new Set())) {
          uncertain = true;
          uncertaintyReason ??= `The TypeScript configuration chain for ${current.filePath} is unresolved.`;
        }

        const fileNode = graph.getFileNode(current.filePath);
        if (!fileNode) {
          uncertain = true;
          uncertaintyReason ??= `The file node for ${current.filePath} is missing.`;
          continue;
        }
        const ownerNodes = [
          fileNode,
          ...graph.getSymbolsInFile(current.filePath),
        ];
        const edges = ownerNodes.flatMap((node) =>
          graph.getOutgoingEdges(node.id),
        );
        const relevantEdges = edges.filter((edge) =>
          traversableKinds.has(edge.kind),
        );
        if (current.depth >= maxDepth && relevantEdges.length > 0) {
          uncertain = true;
          uncertaintyReason ??= `Dependency traversal reached maxDepth (${maxDepth}).`;
          continue;
        }

        for (const edge of relevantEdges) {
          const nextNode = graph.getNode(edge.to);
          if (!nextNode) {
            uncertain = true;
            uncertaintyReason ??=
              'A dependency edge points to a missing graph node.';
            continue;
          }
          const nextPath = normalizeFilePath(nextNode.filePath);
          if (nextPath === current.filePath) {
            continue;
          }
          const nextCertain =
            current.certain && edge.resolutionStatus === 'statically_resolved';
          if (!nextCertain) {
            uncertain = true;
            uncertaintyReason ??=
              'The dependency closure contains a partially resolved or inferred edge.';
          }
          if (nextPath === targetPath) {
            if (nextCertain) {
              return {
                relation: 'dependent',
                visitedFiles: visitedFiles.size,
              };
            }
            continue;
          }
          if (!visitedFiles.has(nextPath) && visitedFiles.size >= maxFiles) {
            return {
              relation: 'unknown',
              visitedFiles: visitedFiles.size,
              reason: `Dependency traversal reached maxFiles (${maxFiles}).`,
            };
          }
          queue.push({
            filePath: nextPath,
            depth: current.depth + 1,
            certain: nextCertain,
          });
        }
      }

      if (uncertain) {
        return {
          relation: 'unknown',
          visitedFiles: visitedFiles.size,
          reason: uncertaintyReason ?? 'The dependency closure is incomplete.',
        };
      }
      return { relation: 'independent', visitedFiles: visitedFiles.size };
    });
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
