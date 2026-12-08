/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import type { ExecutionCoverageSummary } from './lcov.js';

export const IMPACT_SCHEMA_VERSION = 1;
export const IMPACT_REPORT_VERSION = '1.0.0';

/**
 * Distinguishes statically established relationships from inferred or unresolved ones.
 * Inferred relationships must never be silently promoted to statically_resolved.
 */
export type ResolutionStatus =
  | 'statically_resolved'
  | 'partially_resolved'
  | 'inferred'
  | 'unresolved';

export type ProvenanceKind =
  | 'typescript-ast'
  | 'json-manifest'
  | 'python-lexical'
  | 'git-diff'
  | 'test-heuristic'
  | 'ide-diagnostics'
  | 'unsupported';

export interface SourceLocation {
  filePath: string;
  /** 1-based start line. */
  startLine: number;
  /** 1-based start column. */
  startColumn: number;
  /** 1-based end line. */
  endLine: number;
  /** 1-based end column. */
  endColumn: number;
}

export type NodeKind = 'file' | 'module' | 'symbol' | 'test';

export type SymbolKind =
  | 'function'
  | 'method'
  | 'class'
  | 'interface'
  | 'type'
  | 'enum'
  | 'variable'
  | 'namespace'
  | 'module';

export type EdgeKind =
  | 'imports'
  | 'exports'
  | 're_exports'
  | 'defines'
  | 'references'
  | 'calls'
  | 'depends_on'
  | 'tests';

export interface RelationshipEvidence {
  sourceFile: string;
  location?: SourceLocation;
  relationshipType: EdgeKind;
  resolutionStatus: ResolutionStatus;
  provenance: ProvenanceKind;
  providerId: string;
  detail?: string;
}

export interface ImpactNodeBase {
  id: string;
  kind: NodeKind;
  name: string;
  filePath: string;
  workspaceRoot: string;
}

export interface FileNode extends ImpactNodeBase {
  kind: 'file';
  relativePath: string;
  language: string;
  isTestFile: boolean;
}

export interface ModuleNode extends ImpactNodeBase {
  kind: 'module';
  packageName?: string;
  relativePath: string;
}

export interface SymbolNode extends ImpactNodeBase {
  kind: 'symbol';
  symbolKind: SymbolKind;
  qualifiedName: string;
  exported: boolean;
  isDefaultExport: boolean;
  containerName?: string;
  location: SourceLocation;
}

export interface TestNode extends ImpactNodeBase {
  kind: 'test';
  framework: string;
  testName: string;
  location: SourceLocation;
}

export type ImpactNode = FileNode | ModuleNode | SymbolNode | TestNode;

export interface ImpactEdge {
  id: string;
  from: string;
  to: string;
  kind: EdgeKind;
  resolutionStatus: ResolutionStatus;
  provenance: ProvenanceKind;
  providerId: string;
  evidence: RelationshipEvidence;
}

export type UnresolvedReason =
  | 'dynamic_import'
  | 'reflection_or_eval'
  | 'missing_target'
  | 'external_package'
  | 'unsupported_syntax'
  | 'unsupported_language'
  | 'ambiguous_resolution'
  | 'parse_error';

export interface UnresolvedReference {
  sourceFile: string;
  specifierOrName: string;
  reason: UnresolvedReason;
  location?: SourceLocation;
  detail: string;
}

export interface ExtractedSymbol {
  name: string;
  qualifiedName: string;
  kind: SymbolKind;
  exported: boolean;
  isDefaultExport: boolean;
  containerName?: string;
  location: SourceLocation;
}

export interface ImportedSymbolBinding {
  /** Name exported by the source module, or `default` / `*`. */
  importedName: string;
  /** Local identifier introduced by the import. */
  localName: string;
}

export interface ExtractedImport {
  specifier: string;
  importedNames: string[];
  /** Original-to-local bindings; optional for backwards-compatible persisted indexes. */
  importedBindings?: ImportedSymbolBinding[];
  namespaceAlias?: string;
  defaultImportName?: string;
  isTypeOnly: boolean;
  isDynamic: boolean;
  isSideEffectOnly: boolean;
  location: SourceLocation;
  resolvedFilePath?: string;
  resolutionStatus: ResolutionStatus;
  provenance: ProvenanceKind;
}

export interface ExtractedExport {
  exportedName: string;
  localName?: string;
  sourceSpecifier?: string;
  isReExport: boolean;
  isNamespaceReExport: boolean;
  isDefault: boolean;
  isTypeOnly: boolean;
  location: SourceLocation;
  resolvedTargetFilePath?: string;
  resolutionStatus: ResolutionStatus;
  provenance: ProvenanceKind;
}

export interface ExtractedCall {
  calleeName: string;
  qualifier?: string;
  callerSymbolName?: string;
  isDynamic: boolean;
  location: SourceLocation;
}

export interface ExtractedReference {
  symbolName: string;
  qualifier?: string;
  referrerSymbolName?: string;
  isTypeReference: boolean;
  location: SourceLocation;
}

export interface ExtractedTestCase {
  name: string;
  framework: string;
  location: SourceLocation;
  referencedIdentifiers: string[];
}

export type PackageExportTarget =
  | string
  | null
  | PackageExportTarget[]
  | { [condition: string]: PackageExportTarget };

export interface ManifestMetadata {
  kind: 'package-json' | 'tsconfig-json';
  packageName?: string;
  workspaces?: string[];
  mainEntry?: string;
  exportsMap?: Record<string, PackageExportTarget>;
  baseUrl?: string;
  paths?: Record<string, string[]>;
  extends?: string[];
  dependencies?: string[];
}

export interface ParsedFileFacts {
  filePath: string;
  workspaceRoot: string;
  relativePath: string;
  contentHash: string;
  language: string;
  providerId: string;
  providerVersion: string;
  isTestFile: boolean;
  symbols: ExtractedSymbol[];
  imports: ExtractedImport[];
  exports: ExtractedExport[];
  calls: ExtractedCall[];
  references: ExtractedReference[];
  testCases: ExtractedTestCase[];
  unresolved: UnresolvedReference[];
  unsupportedSyntax: string[];
  manifest?: ManifestMetadata;
}

export interface IndexedFileRecord {
  filePath: string;
  workspaceRoot: string;
  relativePath: string;
  mtimeMs: number;
  size: number;
  contentHash: string;
  configFingerprint: string;
  facts: ParsedFileFacts;
}

export interface SerializedImpactIndex {
  schemaVersion: number;
  workspaceRoots: string[];
  configFingerprint: string;
  createdAt: string;
  updatedAt: string;
  files: Record<string, IndexedFileRecord>;
}

export interface PersistedIndexEnvelope {
  schemaVersion: number;
  checksumSha256: string;
  payload: SerializedImpactIndex;
}

export interface AffectedFileEntry {
  filePath: string;
  relativePath: string;
  distance: number;
  reason: string;
  resolutionStatus: ResolutionStatus;
  provenance: ProvenanceKind;
  affectedSymbols: string[];
}

export interface AffectedModuleEntry {
  moduleId: string;
  name: string;
  filePath: string;
  distance: number;
  resolutionStatus: ResolutionStatus;
}

export interface AffectedTestEntry {
  filePath: string;
  relativePath: string;
  testNames: string[];
  associationKind:
    | 'direct_import'
    | 'transitive_dependency'
    | 'heuristic_naming';
  isHeuristic: boolean;
  resolutionStatus: ResolutionStatus;
  provenance: ProvenanceKind;
  reason: string;
}

export interface DependencyPathHop {
  fromNodeId: string;
  toNodeId: string;
  fromFile: string;
  toFile: string;
  edgeKind: EdgeKind;
  resolutionStatus: ResolutionStatus;
  provenance: ProvenanceKind;
  evidence: RelationshipEvidence;
}

export interface DependencyPath {
  targetFile: string;
  targetSymbol?: string;
  distance: number;
  hops: DependencyPathHop[];
}

export interface RiskFactor {
  factor: string;
  impact: 'low' | 'moderate' | 'high';
  weight: number;
  value: number;
  contribution: number;
  detail: string;
}

export interface RiskAssessment {
  level: 'low' | 'medium' | 'high' | 'critical';
  /** Deterministic weighted score in [0, 100] computed strictly from observed factors. */
  score: number;
  model: string;
  factors: RiskFactor[];
  explanation: string;
}

export interface IdeDiagnosticEntry {
  filePath: string;
  line: number;
  character: number;
  severity: string;
  message: string;
  source?: string;
}

export interface AnalysisCoverage {
  totalDiscoveredFiles: number;
  indexedFiles: number;
  supportedFiles: number;
  unsupportedFiles: number;
  skippedFiles: number;
  staleFilesRefreshed: number;
  languages: Record<string, number>;
  truncated: boolean;
}

export type ImpactQueryKind =
  | 'symbol'
  | 'file'
  | 'diff'
  | 'dependency_explanation'
  | 'index_status';

export interface ImpactReport {
  schemaVersion: typeof IMPACT_REPORT_VERSION;
  analysisId: string;
  queryKind: ImpactQueryKind;
  workspaceIdentity: {
    roots: string[];
    primaryRoot: string;
    indexTimestamp: string;
    configFingerprint: string;
  };
  targets: Array<{
    kind: 'file' | 'symbol' | 'diff';
    identifier: string;
    resolvedNodeId?: string;
    filePath?: string;
  }>;
  resolvedSymbols: Array<{
    id: string;
    name: string;
    qualifiedName: string;
    kind: SymbolKind;
    filePath: string;
    location: SourceLocation;
    exported: boolean;
  }>;
  directlyAffectedFiles: AffectedFileEntry[];
  indirectlyAffectedFiles: AffectedFileEntry[];
  affectedModules: AffectedModuleEntry[];
  affectedTests: AffectedTestEntry[];
  dependencyPaths: DependencyPath[];
  evidence: RelationshipEvidence[];
  unresolvedReferences: UnresolvedReference[];
  analysisCoverage: AnalysisCoverage;
  confidenceAndProvenance: {
    resolutionBreakdown: Record<ResolutionStatus, number>;
    provenanceBreakdown: Record<string, number>;
    ideEnrichmentUsed: boolean;
    ideEnrichmentNote?: string;
  };
  knownLimitations: string[];
  ideDiagnostics?: IdeDiagnosticEntry[];
  riskAssessment: RiskAssessment;
  /** Actual execution coverage mapped from local LCOV reports; absent means not loaded. */
  executionCoverage?: ExecutionCoverageSummary;
}
