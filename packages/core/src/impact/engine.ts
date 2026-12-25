/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as crypto from 'node:crypto';
import * as path from 'node:path';
import {
  IMPACT_REPORT_VERSION,
  type AffectedFileEntry,
  type AffectedModuleEntry,
  type AffectedTestEntry,
  type DependencyPath,
  type DependencyPathHop,
  type FileNode,
  type IdeDiagnosticEntry,
  type ImpactEdge,
  type ImpactQueryKind,
  type ImpactReport,
  type ProvenanceKind,
  type RelationshipEvidence,
  type ResolutionStatus,
  type RiskAssessment,
  type RiskFactor,
  type SymbolNode,
  type UnresolvedReference,
} from './types.js';
import type { ImpactIndexer } from './indexer.js';
import {
  collectGitDiffChanges,
  parseUnifiedGitDiff,
  type DiffFileChange,
} from './gitDiff.js';
import { makeFileNodeId } from './graph.js';
import { buildImpactExecutionCoverage } from './executionCoverage.js';

function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error('Impact analysis aborted.');
  }
}

export interface IdeDiagnosticsEnricher {
  isConnected(): boolean | Promise<boolean>;
  getDiagnostics(filePath?: string): Promise<IdeDiagnosticEntry[]>;
}

export interface SymbolImpactQuery {
  symbol: string;
  filePath?: string;
  maxDepth?: number;
  maxResults?: number;
  includeIndirect?: boolean;
  signal?: AbortSignal;
}

export interface FileImpactQuery {
  filePath: string;
  maxDepth?: number;
  maxResults?: number;
  includeIndirect?: boolean;
  signal?: AbortSignal;
}

export interface DiffImpactQuery {
  staged?: boolean;
  baseRef?: string;
  targetRef?: string;
  diffText?: string;
  repoRoot?: string;
  includeUntracked?: boolean;
  maxDepth?: number;
  maxResults?: number;
  includeIndirect?: boolean;
  signal?: AbortSignal;
}

export interface ExplainDependencyQuery {
  source: string;
  target: string;
  maxDepth?: number;
  signal?: AbortSignal;
}

interface TraversalNodeState {
  nodeId: string;
  distance: number;
  viaEdge?: ImpactEdge;
  parentId?: string;
}

const REVERSE_TRAVERSAL_EDGES = new Set([
  'imports',
  're_exports',
  'calls',
  'references',
  'tests',
  'depends_on',
]);

/**
 * Deterministic graph-query engine answering symbol, file, diff, and dependency-explanation
 * impact questions with bounded traversal, cycle safety, and traceable evidence.
 */
export class ImpactAnalysisEngine {
  constructor(
    private readonly indexer: ImpactIndexer,
    private readonly ideEnricher?: IdeDiagnosticsEnricher,
  ) {}

  async analyzeSymbol(query: SymbolImpactQuery): Promise<ImpactReport> {
    throwIfAborted(query.signal);
    const graph = this.indexer.getGraph();
    const resolvedFileFilter = query.filePath
      ? this.resolveTargetFilePath(query.filePath)
      : undefined;
    const matchedSymbols = graph.findSymbolsByName(
      query.symbol,
      resolvedFileFilter,
    );

    const targets: ImpactReport['targets'] =
      matchedSymbols.length > 0
        ? matchedSymbols.map((sym) => ({
            kind: 'symbol',
            identifier: sym.qualifiedName,
            resolvedNodeId: sym.id,
            filePath: sym.filePath,
          }))
        : [
            {
              kind: 'symbol',
              identifier: query.symbol,
              filePath: resolvedFileFilter,
            },
          ];

    const extraUnresolved: UnresolvedReference[] = [];
    const knownLimitations: string[] = [];

    if (matchedSymbols.length === 0) {
      extraUnresolved.push({
        sourceFile: resolvedFileFilter ?? this.getPrimaryRoot(),
        specifierOrName: query.symbol,
        reason: 'missing_target',
        detail: `Symbol "${query.symbol}" was not found in the indexed workspace.`,
      });
      knownLimitations.push(
        `No indexed symbol matched "${query.symbol}"${resolvedFileFilter ? ` in ${resolvedFileFilter}` : ''}.`,
      );
    }

    const seedIds = matchedSymbols.map((s) => s.id);

    // Also include namespace-imported (`import * as ns`) or wildcard re-export dependents if symbol is exported
    const seedFileSet = new Set(matchedSymbols.map((s) => s.filePath));
    const wildcardExtraSeeds: ImpactEdge[] = [];
    for (const sym of matchedSymbols) {
      if (!sym.exported) {
        continue;
      }
      const fileNodeId = makeFileNodeId(sym.filePath);
      for (const edge of graph.getIncomingEdges(fileNodeId)) {
        if (edge.kind === 're_exports') {
          wildcardExtraSeeds.push(edge);
        }
      }
    }

    return this.buildReportFromSeeds({
      queryKind: 'symbol',
      targets,
      seedNodeIds: seedIds,
      seedSymbols: matchedSymbols,
      seedFiles: Array.from(seedFileSet),
      extraSeedEdges: wildcardExtraSeeds,
      extraUnresolved,
      knownLimitations,
      maxDepth: query.maxDepth,
      maxResults: query.maxResults,
      includeIndirect: query.includeIndirect ?? true,
      expandEnclosingFileOnSymbols: false,
      signal: query.signal,
    });
  }

  async analyzeFile(query: FileImpactQuery): Promise<ImpactReport> {
    throwIfAborted(query.signal);
    const graph = this.indexer.getGraph();
    const resolvedFile = this.resolveTargetFilePath(query.filePath);
    const fileNode = resolvedFile ? graph.getFileNode(resolvedFile) : undefined;

    const extraUnresolved: UnresolvedReference[] = [];
    const knownLimitations: string[] = [];

    if (!fileNode) {
      extraUnresolved.push({
        sourceFile: resolvedFile ?? query.filePath,
        specifierOrName: query.filePath,
        reason: 'missing_target',
        detail: `File "${query.filePath}" is not present in the indexed workspace (it may be ignored, binary, outside workspace roots, or nonexistent).`,
      });
      knownLimitations.push(
        `Target file "${query.filePath}" was not indexed; verify path and ignore rules.`,
      );
      return this.buildReportFromSeeds({
        queryKind: 'file',
        targets: [{ kind: 'file', identifier: query.filePath }],
        seedNodeIds: [],
        seedSymbols: [],
        seedFiles: [],
        extraUnresolved,
        knownLimitations,
        maxDepth: query.maxDepth,
        maxResults: query.maxResults,
        includeIndirect: query.includeIndirect ?? true,
        signal: query.signal,
      });
    }

    const fileSymbols = [...graph.getSymbolsInFile(fileNode.filePath)];
    const seedNodeIds = [fileNode.id, ...fileSymbols.map((s) => s.id)];

    return this.buildReportFromSeeds({
      queryKind: 'file',
      targets: [
        {
          kind: 'file',
          identifier: fileNode.relativePath,
          resolvedNodeId: fileNode.id,
          filePath: fileNode.filePath,
        },
      ],
      seedNodeIds,
      seedSymbols: fileSymbols,
      seedFiles: [fileNode.filePath],
      extraUnresolved,
      knownLimitations,
      maxDepth: query.maxDepth,
      maxResults: query.maxResults,
      includeIndirect: query.includeIndirect ?? true,
      signal: query.signal,
    });
  }

  async analyzeDiff(query: DiffImpactQuery): Promise<ImpactReport> {
    throwIfAborted(query.signal);
    const repoRoot = query.repoRoot
      ? path.resolve(query.repoRoot)
      : this.getPrimaryRoot();

    let changes: DiffFileChange[];
    if (query.diffText !== undefined) {
      changes = parseUnifiedGitDiff(query.diffText, repoRoot);
    } else {
      const collected = await collectGitDiffChanges({
        repoRoot,
        staged: query.staged,
        baseRef: query.baseRef,
        targetRef: query.targetRef,
        includeUntracked: query.includeUntracked ?? true,
        abortSignal: query.signal,
      });
      changes = collected.changes;
    }

    const graph = this.indexer.getGraph();
    const targets: ImpactReport['targets'] = [];
    const seedNodeIds: string[] = [];
    const seedSymbols: SymbolNode[] = [];
    const seedFiles: string[] = [];
    const extraUnresolved: UnresolvedReference[] = [];
    const knownLimitations: string[] = [];

    for (const change of changes) {
      throwIfAborted(query.signal);
      const normPath = toPosix(change.filePath);
      const fileNode = graph.getFileNode(normPath);

      targets.push({
        kind: 'diff',
        identifier: `${change.status}:${change.relativePath}`,
        resolvedNodeId: fileNode?.id,
        filePath: normPath,
      });

      if (!fileNode) {
        extraUnresolved.push({
          sourceFile: normPath,
          specifierOrName: change.relativePath,
          reason:
            change.status === 'deleted'
              ? 'missing_target'
              : 'unsupported_language',
          detail:
            change.status === 'deleted'
              ? `Deleted file "${change.relativePath}" is no longer in the current index; check historical callers manually.`
              : `Changed file "${change.relativePath}" is outside the active index (ignored, unsupported, or untracked).`,
        });
        continue;
      }

      seedFiles.push(fileNode.filePath);
      const fileSymbols = graph.getSymbolsInFile(fileNode.filePath);
      const matchedInFile = this.matchChangedSymbols(
        fileSymbols,
        change.changedLineRanges,
      );

      if (matchedInFile.length > 0) {
        for (const sym of matchedInFile) {
          seedSymbols.push(sym);
          seedNodeIds.push(sym.id);
        }
      } else {
        // Changes outside symbol spans (top-level code, imports, exports, or unsupported file)
        seedNodeIds.push(fileNode.id);
        if (fileSymbols.length > 0 && change.changedLineRanges.length > 0) {
          extraUnresolved.push({
            sourceFile: fileNode.filePath,
            specifierOrName: `${change.relativePath} (top-level / outside symbol bodies)`,
            reason: 'ambiguous_resolution',
            detail:
              'Diff lines fell outside named symbol boundaries; falling back to file-level reverse dependencies.',
          });
        }
      }

      if (change.status === 'renamed' && change.previousRelativePath) {
        knownLimitations.push(
          `File renamed from ${change.previousRelativePath} to ${change.relativePath}; references still using the old path will appear unresolved.`,
        );
      }
    }

    if (changes.length === 0) {
      knownLimitations.push(
        'No git diff changes detected for the requested scope.',
      );
    }

    return this.buildReportFromSeeds({
      queryKind: 'diff',
      targets,
      seedNodeIds,
      seedSymbols,
      seedFiles,
      extraUnresolved,
      knownLimitations,
      maxDepth: query.maxDepth,
      maxResults: query.maxResults,
      includeIndirect: query.includeIndirect ?? true,
      signal: query.signal,
    });
  }

  async explainDependency(
    query: ExplainDependencyQuery,
  ): Promise<ImpactReport> {
    throwIfAborted(query.signal);
    const graph = this.indexer.getGraph();
    const maxDepth =
      query.maxDepth ?? this.indexer.getSettings().defaultMaxDepth;

    const sourceNodes = this.resolveQueryNodes(query.source);
    const targetNodes = this.resolveQueryNodes(query.target);
    const knownLimitations: string[] = [];
    const extraUnresolved: UnresolvedReference[] = [];

    if (sourceNodes.length === 0) {
      extraUnresolved.push({
        sourceFile: this.getPrimaryRoot(),
        specifierOrName: query.source,
        reason: 'missing_target',
        detail: `Could not resolve source "${query.source}" to an indexed file or symbol.`,
      });
    }
    if (targetNodes.length === 0) {
      extraUnresolved.push({
        sourceFile: this.getPrimaryRoot(),
        specifierOrName: query.target,
        reason: 'missing_target',
        detail: `Could not resolve target "${query.target}" to an indexed file or symbol.`,
      });
    }

    // BFS along forward dependency edges from source -> target (or reverse if needed, we search source -> target forward!)
    const targetSet = new Set(targetNodes.map((n) => n.id));
    const targetFileSet = new Set(targetNodes.map((n) => n.filePath));
    const foundPaths: DependencyPath[] = [];
    const evidence: RelationshipEvidence[] = [];

    for (const startNode of sourceNodes) {
      const queue: Array<{
        nodeId: string;
        hops: DependencyPathHop[];
      }> = [{ nodeId: startNode.id, hops: [] }];
      const visited = new Set<string>([startNode.id]);

      while (queue.length > 0 && foundPaths.length < 10) {
        throwIfAborted(query.signal);
        const current = queue.shift()!;
        if (current.hops.length >= maxDepth) {
          continue;
        }

        // Collect outgoing edges from current node and (if file node) its contained symbols
        const candidateEdges = [...graph.getOutgoingEdges(current.nodeId)];
        const currentNode = graph.getNode(current.nodeId);
        if (currentNode?.kind === 'file') {
          for (const sym of graph.getSymbolsInFile(currentNode.filePath)) {
            candidateEdges.push(...graph.getOutgoingEdges(sym.id));
          }
        }

        for (const edge of candidateEdges) {
          if (!REVERSE_TRAVERSAL_EDGES.has(edge.kind)) {
            continue;
          }
          const toNode = graph.getNode(edge.to);
          const fromNode = graph.getNode(edge.from);
          if (!toNode || !fromNode) {
            continue;
          }

          const hop: DependencyPathHop = {
            fromNodeId: edge.from,
            toNodeId: edge.to,
            fromFile: fromNode.filePath,
            toFile: toNode.filePath,
            edgeKind: edge.kind,
            resolutionStatus: edge.resolutionStatus,
            provenance: edge.provenance,
            evidence: edge.evidence,
          };
          const nextHops = [...current.hops, hop];

          if (targetSet.has(toNode.id) || targetFileSet.has(toNode.filePath)) {
            foundPaths.push({
              targetFile: toNode.filePath,
              targetSymbol:
                toNode.kind === 'symbol' ? toNode.qualifiedName : undefined,
              distance: nextHops.length,
              hops: nextHops,
            });
            for (const h of nextHops) {
              evidence.push(h.evidence);
            }
            continue;
          }

          const nextFileId = makeFileNodeId(toNode.filePath);
          for (const nextId of [toNode.id, nextFileId]) {
            if (!visited.has(nextId)) {
              visited.add(nextId);
              queue.push({ nodeId: nextId, hops: nextHops });
            }
          }
        }
      }
    }

    if (
      sourceNodes.length > 0 &&
      targetNodes.length > 0 &&
      foundPaths.length === 0
    ) {
      knownLimitations.push(
        `No static dependency path found from "${query.source}" to "${query.target}" within depth ${maxDepth}.`,
      );
    }

    const base = await this.buildReportFromSeeds({
      queryKind: 'dependency_explanation',
      targets: [
        ...sourceNodes.map((n) => ({
          kind: n.kind === 'symbol' ? ('symbol' as const) : ('file' as const),
          identifier: n.kind === 'symbol' ? n.qualifiedName : n.filePath,
          resolvedNodeId: n.id,
          filePath: n.filePath,
        })),
      ],
      seedNodeIds: [],
      seedSymbols: targetNodes.filter(
        (n): n is SymbolNode => n.kind === 'symbol',
      ),
      seedFiles: [],
      extraUnresolved,
      knownLimitations,
      maxDepth,
      maxResults: 50,
      includeIndirect: false,
      signal: query.signal,
    });

    base.dependencyPaths = foundPaths;
    base.evidence = this.dedupeEvidence(evidence);
    base.confidenceAndProvenance = this.computeConfidenceSummary(
      evidence,
      base.confidenceAndProvenance.ideEnrichmentUsed,
      base.confidenceAndProvenance.ideEnrichmentNote,
    );
    return base;
  }

  async getStatusReport(signal?: AbortSignal): Promise<ImpactReport> {
    throwIfAborted(signal);
    return this.buildReportFromSeeds({
      queryKind: 'index_status',
      targets: [],
      seedNodeIds: [],
      seedSymbols: [],
      seedFiles: [],
      extraUnresolved: [],
      knownLimitations: [],
      maxDepth: 0,
      maxResults: 0,
      includeIndirect: false,
      signal,
    });
  }

  private async buildReportFromSeeds(params: {
    queryKind: ImpactQueryKind;
    targets: ImpactReport['targets'];
    seedNodeIds: string[];
    seedSymbols: SymbolNode[];
    seedFiles: string[];
    extraSeedEdges?: ImpactEdge[];
    extraUnresolved: UnresolvedReference[];
    knownLimitations: string[];
    maxDepth?: number;
    maxResults?: number;
    includeIndirect: boolean;
    expandEnclosingFileOnSymbols?: boolean;
    signal?: AbortSignal;
  }): Promise<ImpactReport> {
    const graph = this.indexer.getGraph();
    const settings = this.indexer.getSettings();
    const maxDepth = params.maxDepth ?? settings.defaultMaxDepth;
    const maxResults = params.maxResults ?? settings.defaultMaxResults;

    const seedFileSet = new Set(params.seedFiles.map(toPosix));
    const seedNodeSet = new Set(params.seedNodeIds);

    // Bounded reverse BFS from seed nodes
    const stateByNode = new Map<string, TraversalNodeState>();
    const queue: TraversalNodeState[] = [];

    for (const seedId of params.seedNodeIds) {
      const st: TraversalNodeState = { nodeId: seedId, distance: 0 };
      stateByNode.set(seedId, st);
      queue.push(st);
    }

    if (params.extraSeedEdges) {
      for (const edge of params.extraSeedEdges) {
        if (!stateByNode.has(edge.from)) {
          const st: TraversalNodeState = {
            nodeId: edge.from,
            distance: 1,
            viaEdge: edge,
            parentId: edge.to,
          };
          stateByNode.set(edge.from, st);
          queue.push(st);
        }
      }
    }

    const collectedEvidence: RelationshipEvidence[] = [];
    const affectedFilesMap = new Map<string, AffectedFileEntry>();
    const affectedModulesMap = new Map<string, AffectedModuleEntry>();
    const affectedTestsMap = new Map<string, AffectedTestEntry>();
    const dependencyPaths: DependencyPath[] = [];

    const reconstructPath = (endNodeId: string): DependencyPathHop[] => {
      const hops: DependencyPathHop[] = [];
      let cursor = stateByNode.get(endNodeId);
      const guard = new Set<string>();
      while (cursor && cursor.viaEdge && cursor.parentId) {
        if (guard.has(cursor.nodeId)) {
          break;
        }
        guard.add(cursor.nodeId);
        const fromNode = graph.getNode(cursor.viaEdge.from);
        const toNode = graph.getNode(cursor.viaEdge.to);
        if (fromNode && toNode) {
          hops.push({
            fromNodeId: cursor.viaEdge.from,
            toNodeId: cursor.viaEdge.to,
            fromFile: fromNode.filePath,
            toFile: toNode.filePath,
            edgeKind: cursor.viaEdge.kind,
            resolutionStatus: cursor.viaEdge.resolutionStatus,
            provenance: cursor.viaEdge.provenance,
            evidence: cursor.viaEdge.evidence,
          });
        }
        cursor = stateByNode.get(cursor.parentId);
      }
      return hops;
    };

    while (queue.length > 0) {
      throwIfAborted(params.signal);
      const current = queue.shift()!;
      if (current.distance >= maxDepth) {
        continue;
      }
      if (!params.includeIndirect && current.distance >= 1) {
        continue;
      }

      // Collect reverse edges pointing TO `current.nodeId`
      const incomingEdges = [...graph.getIncomingEdges(current.nodeId)];

      // For file/diff queries, also traverse reverse imports/tests of a caller symbol's enclosing file
      if (
        params.expandEnclosingFileOnSymbols !== false &&
        current.distance > 0
      ) {
        const curNode = graph.getNode(current.nodeId);
        if (curNode && curNode.kind !== 'file') {
          const enclosingFileId = makeFileNodeId(curNode.filePath);
          if (!stateByNode.has(enclosingFileId)) {
            for (const fEdge of graph.getIncomingEdges(enclosingFileId)) {
              if (
                fEdge.kind === 'imports' ||
                fEdge.kind === 're_exports' ||
                fEdge.kind === 'tests'
              ) {
                incomingEdges.push(fEdge);
              }
            }
          }
        }
      }

      for (const edge of incomingEdges) {
        if (!REVERSE_TRAVERSAL_EDGES.has(edge.kind)) {
          continue;
        }
        // For symbol queries, a barrel file reached via a named re-export should only
        // propagate through further re-exports (consumers of the symbol already link to the symbol).
        if (
          params.expandEnclosingFileOnSymbols === false &&
          current.viaEdge?.kind === 're_exports' &&
          edge.kind !== 're_exports'
        ) {
          continue;
        }
        const callerNode = graph.getNode(edge.from);
        if (!callerNode) {
          continue;
        }

        const nextDistance = current.distance + 1;
        const callerFile = graph.getFileNode(callerNode.filePath);

        if (
          !seedFileSet.has(callerNode.filePath) &&
          !seedNodeSet.has(callerNode.id)
        ) {
          collectedEvidence.push(edge.evidence);

          if (callerFile) {
            const existing = affectedFilesMap.get(callerFile.filePath);
            if (!existing || nextDistance < existing.distance) {
              affectedFilesMap.set(callerFile.filePath, {
                filePath: callerFile.filePath,
                relativePath: callerFile.relativePath,
                distance: nextDistance,
                reason:
                  edge.evidence.detail ??
                  `${edge.kind} relationship to impacted target`,
                resolutionStatus: edge.resolutionStatus,
                provenance: edge.provenance,
                affectedSymbols:
                  callerNode.kind === 'symbol'
                    ? [callerNode.qualifiedName]
                    : [],
              });
            } else if (
              callerNode.kind === 'symbol' &&
              !existing.affectedSymbols.includes(callerNode.qualifiedName)
            ) {
              existing.affectedSymbols.push(callerNode.qualifiedName);
            }

            const mod = graph.getModuleForFile(callerFile.filePath);
            if (mod) {
              const existingMod = affectedModulesMap.get(mod.id);
              if (!existingMod || nextDistance < existingMod.distance) {
                affectedModulesMap.set(mod.id, {
                  moduleId: mod.id,
                  name: mod.name,
                  filePath: mod.filePath,
                  distance: nextDistance,
                  resolutionStatus: edge.resolutionStatus,
                });
              }
            }

            if (callerFile.isTestFile || edge.kind === 'tests') {
              const existingTest = affectedTestsMap.get(callerFile.filePath);
              const testNames = graph
                .getTestsInFile(callerFile.filePath)
                .map((t) => t.testName);
              const assocKind =
                nextDistance === 1 ? 'direct_import' : 'transitive_dependency';
              if (!existingTest) {
                affectedTestsMap.set(callerFile.filePath, {
                  filePath: callerFile.filePath,
                  relativePath: callerFile.relativePath,
                  testNames,
                  associationKind: assocKind,
                  isHeuristic: false,
                  resolutionStatus: edge.resolutionStatus,
                  provenance: edge.provenance,
                  reason:
                    edge.evidence.detail ??
                    `Test depends on impacted code (${assocKind})`,
                });
              }
            }
          }
        }

        if (!stateByNode.has(callerNode.id)) {
          const nextState: TraversalNodeState = {
            nodeId: callerNode.id,
            distance: nextDistance,
            viaEdge: edge,
            parentId: current.nodeId,
          };
          stateByNode.set(callerNode.id, nextState);
          queue.push(nextState);

          if (
            !seedFileSet.has(callerNode.filePath) &&
            dependencyPaths.length < maxResults
          ) {
            dependencyPaths.push({
              targetFile: callerNode.filePath,
              targetSymbol:
                callerNode.kind === 'symbol'
                  ? callerNode.qualifiedName
                  : undefined,
              distance: nextDistance,
              hops: reconstructPath(callerNode.id),
            });
          }
        }
      }
    }

    // Heuristic test discovery (only for target files without static test links, explicitly labeled!)
    if (params.seedFiles.length > 0) {
      this.appendHeuristicTests(
        params.seedFiles,
        affectedTestsMap,
        collectedEvidence,
      );
    }

    const allAffectedFiles = Array.from(affectedFilesMap.values()).sort(
      (a, b) =>
        a.distance - b.distance || a.relativePath.localeCompare(b.relativePath),
    );
    const allDirectlyAffectedFiles = allAffectedFiles.filter(
      (f) => f.distance === 1,
    );
    const allIndirectlyAffectedFiles = allAffectedFiles.filter(
      (f) => f.distance > 1,
    );
    const directlyAffectedFiles = allDirectlyAffectedFiles.slice(0, maxResults);
    const indirectlyAffectedFiles = allIndirectlyAffectedFiles.slice(
      0,
      maxResults,
    );
    const allAffectedModules = Array.from(affectedModulesMap.values()).sort(
      (a, b) => a.distance - b.distance || a.name.localeCompare(b.name),
    );
    const affectedModules = allAffectedModules.slice(0, maxResults);
    const allAffectedTests = Array.from(affectedTestsMap.values()).sort(
      (a, b) => Number(a.isHeuristic) - Number(b.isHeuristic),
    );
    const affectedTests = allAffectedTests.slice(0, maxResults);

    // Risk is based on complete analysis evidence, not the truncated report sections.
    const relevantFileSet = new Set<string>([
      ...seedFileSet,
      ...allDirectlyAffectedFiles.map((f) => f.filePath),
    ]);
    const allUnresolvedReferences: UnresolvedReference[] = [
      ...params.extraUnresolved,
    ];
    for (const filePath of relevantFileSet) {
      allUnresolvedReferences.push(...graph.getUnresolvedForFile(filePath));
    }
    const unresolvedReferences = allUnresolvedReferences.slice(0, maxResults);

    const coverage = this.indexer.getCoverageSnapshot();
    const knownLimitations = [...params.knownLimitations];
    if (coverage.unsupportedFiles > 0) {
      knownLimitations.push(
        `${coverage.unsupportedFiles} indexed file(s) use unsupported languages and were not parsed for AST dependencies.`,
      );
    }
    if (coverage.truncated) {
      knownLimitations.push(
        `File discovery reached the configured maxFiles limit (${settings.maxFiles}); the index may be partial.`,
      );
    }
    if (allUnresolvedReferences.some((u) => u.reason === 'parse_error')) {
      knownLimitations.push(
        'One or more target or directly affected source files contain parser errors; extracted relationships from those files may be incomplete.',
      );
    }
    if (
      allUnresolvedReferences.some(
        (u) =>
          u.reason === 'dynamic_import' || u.reason === 'reflection_or_eval',
      )
    ) {
      knownLimitations.push(
        'Dynamic imports, eval(), or reflection constructs were detected and cannot be statically resolved.',
      );
    }

    // Optional IDE diagnostics enrichment (only when connected; static analysis never depends on it)
    let ideDiagnostics: IdeDiagnosticEntry[] | undefined;
    let ideEnrichmentUsed = false;
    let ideEnrichmentNote =
      'IDE companion is disconnected; report derived purely from static workspace analysis.';

    if (this.ideEnricher && (await this.ideEnricher.isConnected())) {
      try {
        const filesToCheck = Array.from(
          new Set([
            ...seedFileSet,
            ...directlyAffectedFiles.map((f) => f.filePath),
          ]),
        ).slice(0, 10);
        const collected: IdeDiagnosticEntry[] = [];
        for (const f of filesToCheck) {
          throwIfAborted(params.signal);
          const diags = await this.ideEnricher.getDiagnostics(f);
          collected.push(...diags);
        }
        ideDiagnostics = collected;
        ideEnrichmentUsed = true;
        ideEnrichmentNote =
          'Enriched with live IDE diagnostics (note: current IDE companion exposes diagnostics/diff/openFile, not symbol reference/call-hierarchy providers).';
      } catch {
        ideEnrichmentNote =
          'IDE diagnostics enrichment failed; falling back to pure static analysis.';
      }
    }

    const dedupedEvidence = this.dedupeEvidence(collectedEvidence).slice(
      0,
      maxResults * 2,
    );
    const confidenceAndProvenance = this.computeConfidenceSummary(
      dedupedEvidence,
      ideEnrichmentUsed,
      ideEnrichmentNote,
    );

    const riskAssessment = this.computeRiskAssessment({
      directCount: allDirectlyAffectedFiles.length,
      indirectCount: allIndirectlyAffectedFiles.length,
      exportedSymbolCount: params.seedSymbols.filter((s) => s.exported).length,
      affectedTests: allAffectedTests,
      hasNonTestTargets: Array.from(seedFileSet).some(
        (f) => !graph.getFileNode(f)?.isTestFile,
      ),
      unresolvedCount: allUnresolvedReferences.filter(
        (u) => u.reason !== 'external_package',
      ).length,
    });

    const roots = this.indexer.getWorkspaceRoots();
    const executionCoverageResult = await buildImpactExecutionCoverage({
      queryKind: params.queryKind,
      workspaceRoots: roots,
      seedFiles: params.seedFiles,
      directlyAffectedFiles: allDirectlyAffectedFiles,
      indirectlyAffectedFiles: allIndirectlyAffectedFiles,
      affectedTests: allAffectedTests,
      seedSymbols: params.seedSymbols,
    });
    const executionCoverage = executionCoverageResult.executionCoverage;
    knownLimitations.push(...executionCoverageResult.knownLimitations);

    return {
      schemaVersion: IMPACT_REPORT_VERSION,
      analysisId: crypto.randomUUID(),
      queryKind: params.queryKind,
      workspaceIdentity: {
        roots,
        primaryRoot: roots[0] ?? '',
        indexTimestamp: this.indexer.getLastUpdated(),
        configFingerprint: this.indexer.getConfigFingerprint(),
      },
      targets: params.targets,
      resolvedSymbols: params.seedSymbols.map((s) => ({
        id: s.id,
        name: s.name,
        qualifiedName: s.qualifiedName,
        kind: s.symbolKind,
        filePath: s.filePath,
        location: s.location,
        exported: s.exported,
      })),
      directlyAffectedFiles,
      indirectlyAffectedFiles,
      affectedModules,
      affectedTests,
      dependencyPaths: dependencyPaths.slice(0, maxResults),
      evidence: dedupedEvidence,
      unresolvedReferences,
      analysisCoverage: coverage,
      confidenceAndProvenance,
      knownLimitations: Array.from(new Set(knownLimitations)),
      ...(ideDiagnostics !== undefined ? { ideDiagnostics } : {}),
      riskAssessment,
      executionCoverage: {
        ...executionCoverage,
        files: executionCoverage.files.slice(0, maxResults),
        symbols: executionCoverage.symbols.slice(0, maxResults),
      },
    };
  }

  private appendHeuristicTests(
    seedFiles: readonly string[],
    affectedTestsMap: Map<string, AffectedTestEntry>,
    collectedEvidence: RelationshipEvidence[],
  ): void {
    const graph = this.indexer.getGraph();
    const allFacts = graph.getAllFileFacts();

    for (const seedPath of seedFiles) {
      const seedNode = graph.getFileNode(seedPath);
      if (!seedNode || seedNode.isTestFile) {
        continue;
      }
      const baseNoExt = path.posix
        .basename(seedPath)
        .replace(/\.[^.]+$/, '')
        .toLowerCase();
      if (!baseNoExt || baseNoExt === 'index' || baseNoExt === '__init__') {
        continue;
      }

      for (const candidateFacts of allFacts) {
        if (!candidateFacts.isTestFile) {
          continue;
        }
        if (affectedTestsMap.has(candidateFacts.filePath)) {
          continue;
        }
        const testBase = path.posix
          .basename(candidateFacts.filePath)
          .toLowerCase();
        const matchesName =
          testBase.startsWith(`${baseNoExt}.test.`) ||
          testBase.startsWith(`${baseNoExt}.spec.`) ||
          testBase === `test_${baseNoExt}.py` ||
          testBase === `${baseNoExt}_test.py`;

        if (matchesName) {
          const reason = `Heuristic filename match between ${seedNode.relativePath} and ${candidateFacts.relativePath} (no static import edge detected).`;
          affectedTestsMap.set(candidateFacts.filePath, {
            filePath: candidateFacts.filePath,
            relativePath: candidateFacts.relativePath,
            testNames: graph
              .getTestsInFile(candidateFacts.filePath)
              .map((t) => t.testName),
            associationKind: 'heuristic_naming',
            isHeuristic: true,
            resolutionStatus: 'inferred',
            provenance: 'test-heuristic',
            reason,
          });
          collectedEvidence.push({
            sourceFile: candidateFacts.filePath,
            relationshipType: 'tests',
            resolutionStatus: 'inferred',
            provenance: 'test-heuristic',
            providerId: 'test-heuristic',
            detail: reason,
          });
        }
      }
    }
  }

  private resolveTargetFilePath(inputPath: string): string | undefined {
    const graph = this.indexer.getGraph();
    const normInput = toPosix(inputPath);
    if (graph.getFileNode(normInput)) {
      return normInput;
    }

    for (const root of this.indexer.getWorkspaceRoots()) {
      const candidate = toPosix(path.resolve(root, inputPath));
      if (graph.getFileNode(candidate)) {
        return candidate;
      }
    }

    // Match by suffix relativePath if unique
    const matches = graph
      .getAllFileFacts()
      .filter(
        (f) =>
          f.relativePath === normInput || f.filePath.endsWith(`/${normInput}`),
      );
    if (matches.length === 1) {
      return matches[0].filePath;
    }
    return undefined;
  }

  private resolveQueryNodes(identifier: string): Array<FileNode | SymbolNode> {
    const graph = this.indexer.getGraph();
    const resolvedFile = this.resolveTargetFilePath(identifier);
    if (resolvedFile) {
      const fileNode = graph.getFileNode(resolvedFile);
      if (fileNode) {
        return [fileNode];
      }
    }
    return graph.findSymbolsByName(identifier);
  }

  private matchChangedSymbols(
    symbols: readonly SymbolNode[],
    ranges: ReadonlyArray<{ startLine: number; endLine: number }>,
  ): SymbolNode[] {
    if (ranges.length === 0) {
      return [];
    }
    return symbols.filter((sym) =>
      ranges.some(
        (r) =>
          sym.location.startLine <= r.endLine &&
          sym.location.endLine >= r.startLine,
      ),
    );
  }

  private dedupeEvidence(
    list: readonly RelationshipEvidence[],
  ): RelationshipEvidence[] {
    const seen = new Set<string>();
    const result: RelationshipEvidence[] = [];
    for (const item of list) {
      const key = `${item.sourceFile}|${item.relationshipType}|${item.location?.startLine ?? 0}|${item.detail ?? ''}`;
      if (!seen.has(key)) {
        seen.add(key);
        result.push(item);
      }
    }
    return result;
  }

  private computeConfidenceSummary(
    evidence: readonly RelationshipEvidence[],
    ideEnrichmentUsed: boolean,
    ideEnrichmentNote?: string,
  ): ImpactReport['confidenceAndProvenance'] {
    const resolutionBreakdown: Record<ResolutionStatus, number> = {
      statically_resolved: 0,
      partially_resolved: 0,
      inferred: 0,
      unresolved: 0,
    };
    const provenanceBreakdown: Record<string, number> = {};

    for (const item of evidence) {
      resolutionBreakdown[item.resolutionStatus] =
        (resolutionBreakdown[item.resolutionStatus] ?? 0) + 1;
      const provKey: ProvenanceKind = item.provenance;
      provenanceBreakdown[provKey] = (provenanceBreakdown[provKey] ?? 0) + 1;
    }

    return {
      resolutionBreakdown,
      provenanceBreakdown,
      ideEnrichmentUsed,
      ideEnrichmentNote,
    };
  }

  private computeRiskAssessment(input: {
    directCount: number;
    indirectCount: number;
    exportedSymbolCount: number;
    affectedTests: readonly AffectedTestEntry[];
    hasNonTestTargets: boolean;
    unresolvedCount: number;
  }): RiskAssessment {
    const staticTests = input.affectedTests.filter((t) => !t.isHeuristic);
    const heuristicTests = input.affectedTests.filter((t) => t.isHeuristic);

    // Smooth saturation: preserve the legacy linear contribution up to the
    // high-severity knee, then approach the cap asymptotically so very large
    // counts remain distinguishable instead of collapsing to the same score.
    const softCap = (raw: number, cap: number, knee: number): number => {
      if (raw <= 0) return 0;
      if (raw <= knee) return raw;
      return cap - ((cap - knee) * knee) / raw;
    };

    const directContribution = softCap(input.directCount * 5, 30, 25);
    const indirectContribution = softCap(
      Math.round(input.indirectCount * 2.5),
      25,
      20,
    );
    const publicApiContribution = softCap(
      input.exportedSymbolCount * 4,
      20,
      16,
    );
    const testGapValue = !input.hasNonTestTargets
      ? 0
      : staticTests.length > 0
        ? 0
        : heuristicTests.length > 0
          ? 5
          : 15;
    const unresolvedContribution = softCap(input.unresolvedCount * 2, 10, 8);

    const factors: RiskFactor[] = [
      {
        factor: 'direct_dependents',
        impact:
          input.directCount >= 5
            ? 'high'
            : input.directCount >= 2
              ? 'moderate'
              : 'low',
        weight: 0.3,
        value: input.directCount,
        contribution: directContribution,
        detail: `${input.directCount} directly affected file(s).`,
      },
      {
        factor: 'transitive_blast_radius',
        impact:
          input.indirectCount >= 8
            ? 'high'
            : input.indirectCount >= 3
              ? 'moderate'
              : 'low',
        weight: 0.25,
        value: input.indirectCount,
        contribution: indirectContribution,
        detail: `${input.indirectCount} indirectly affected file(s).`,
      },
      {
        factor: 'public_api_surface',
        impact:
          input.exportedSymbolCount >= 4
            ? 'high'
            : input.exportedSymbolCount >= 1
              ? 'moderate'
              : 'low',
        weight: 0.2,
        value: input.exportedSymbolCount,
        contribution: publicApiContribution,
        detail: `${input.exportedSymbolCount} exported symbol(s) in scope.`,
      },
      {
        factor: 'test_coverage_gap',
        impact:
          testGapValue >= 15 ? 'high' : testGapValue > 0 ? 'moderate' : 'low',
        weight: 0.15,
        value: staticTests.length,
        contribution: testGapValue,
        detail: `${staticTests.length} statically linked test file(s), ${heuristicTests.length} heuristic match(es).`,
      },
      {
        factor: 'unresolved_uncertainty',
        impact:
          input.unresolvedCount >= 4
            ? 'high'
            : input.unresolvedCount >= 1
              ? 'moderate'
              : 'low',
        weight: 0.1,
        value: input.unresolvedCount,
        contribution: unresolvedContribution,
        detail: `${input.unresolvedCount} non-external unresolved reference(s) in scope.`,
      },
    ];

    const score = Math.min(
      100,
      factors.reduce((sum, f) => sum + f.contribution, 0),
    );
    const level: RiskAssessment['level'] =
      score >= 70
        ? 'critical'
        : score >= 45
          ? 'high'
          : score >= 20
            ? 'medium'
            : 'low';

    const explanation =
      `Risk level ${level.toUpperCase()} (${score}/100 under model m31a-impact-risk-v1): ` +
      `${input.directCount} direct dependent(s), ${input.indirectCount} transitive dependent(s), ` +
      `${input.exportedSymbolCount} exported symbol(s), ${staticTests.length} statically linked test(s), ` +
      `and ${input.unresolvedCount} unresolved reference(s).`;

    return {
      level,
      score,
      model: 'm31a-impact-risk-v1',
      factors,
      explanation,
    };
  }

  private getPrimaryRoot(): string {
    return this.indexer.getWorkspaceRoots()[0] ?? '';
  }
}
