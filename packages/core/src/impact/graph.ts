/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as path from 'node:path';
import type {
  EdgeKind,
  FileNode,
  ImpactEdge,
  ImpactNode,
  ModuleNode,
  ParsedFileFacts,
  ProvenanceKind,
  ResolutionStatus,
  SourceLocation,
  SymbolNode,
  TestNode,
  UnresolvedReference,
} from './types.js';

function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

export function makeFileNodeId(filePath: string): string {
  return `file:${toPosix(filePath)}`;
}

export function makeModuleNodeId(modulePath: string): string {
  return `module:${toPosix(modulePath)}`;
}

export function makeSymbolNodeId(
  filePath: string,
  qualifiedName: string,
  startLine: number,
): string {
  return `symbol:${toPosix(filePath)}#${qualifiedName}@${startLine}`;
}

export function makeTestNodeId(
  filePath: string,
  testName: string,
  startLine: number,
): string {
  return `test:${toPosix(filePath)}#${testName}@${startLine}`;
}

interface ExportedSymbolTarget {
  symbolNode: SymbolNode;
  viaBarrel: boolean;
}

interface ImportedSymbolTarget extends ExportedSymbolTarget {
  /** Namespace imports may only resolve through their local namespace qualifier. */
  requiredQualifier?: string;
}

/**
 * Project-level typed semantic dependency graph constructed strictly from parsed facts.
 */
export class SemanticDependencyGraph {
  private readonly nodes = new Map<string, ImpactNode>();
  private readonly edges = new Map<string, ImpactEdge>();
  private readonly outgoing = new Map<string, Set<string>>();
  private readonly incoming = new Map<string, Set<string>>();
  private readonly nodesByFile = new Map<string, Set<string>>();
  private readonly symbolsByName = new Map<string, Set<string>>();
  private readonly symbolsByFile = new Map<string, SymbolNode[]>();
  private readonly testsByFile = new Map<string, TestNode[]>();
  private readonly unresolvedByFile = new Map<string, UnresolvedReference[]>();
  private readonly factsByFile = new Map<string, ParsedFileFacts>();
  private readonly fileToModule = new Map<string, ModuleNode>();

  clear(): void {
    this.nodes.clear();
    this.edges.clear();
    this.outgoing.clear();
    this.incoming.clear();
    this.nodesByFile.clear();
    this.symbolsByName.clear();
    this.symbolsByFile.clear();
    this.testsByFile.clear();
    this.unresolvedByFile.clear();
    this.factsByFile.clear();
    this.fileToModule.clear();
  }

  getNode(id: string): ImpactNode | undefined {
    return this.nodes.get(id);
  }

  getAllNodes(): ImpactNode[] {
    return Array.from(this.nodes.values());
  }

  getAllEdges(): ImpactEdge[] {
    return Array.from(this.edges.values());
  }

  getOutgoingEdges(nodeId: string): ImpactEdge[] {
    const ids = this.outgoing.get(nodeId);
    if (!ids) {
      return [];
    }
    const result: ImpactEdge[] = [];
    for (const edgeId of ids) {
      const edge = this.edges.get(edgeId);
      if (edge) {
        result.push(edge);
      }
    }
    return result;
  }

  getIncomingEdges(nodeId: string): ImpactEdge[] {
    const ids = this.incoming.get(nodeId);
    if (!ids) {
      return [];
    }
    const result: ImpactEdge[] = [];
    for (const edgeId of ids) {
      const edge = this.edges.get(edgeId);
      if (edge) {
        result.push(edge);
      }
    }
    return result;
  }

  getFileFacts(filePath: string): ParsedFileFacts | undefined {
    return this.factsByFile.get(toPosix(filePath));
  }

  getAllFileFacts(): ParsedFileFacts[] {
    return Array.from(this.factsByFile.values());
  }

  getFileNode(filePath: string): FileNode | undefined {
    const node = this.nodes.get(makeFileNodeId(filePath));
    return node?.kind === 'file' ? node : undefined;
  }

  getModuleForFile(filePath: string): ModuleNode | undefined {
    return this.fileToModule.get(toPosix(filePath));
  }

  getSymbolsInFile(filePath: string): readonly SymbolNode[] {
    return this.symbolsByFile.get(toPosix(filePath)) ?? [];
  }

  getTestsInFile(filePath: string): readonly TestNode[] {
    return this.testsByFile.get(toPosix(filePath)) ?? [];
  }

  getUnresolvedForFile(filePath: string): readonly UnresolvedReference[] {
    return this.unresolvedByFile.get(toPosix(filePath)) ?? [];
  }

  getAllUnresolved(): UnresolvedReference[] {
    const all: UnresolvedReference[] = [];
    for (const list of this.unresolvedByFile.values()) {
      all.push(...list);
    }
    return all;
  }

  findSymbolsByName(nameOrQualified: string, filePath?: string): SymbolNode[] {
    const matches: SymbolNode[] = [];
    const normalizedFilter = filePath ? toPosix(filePath) : undefined;

    for (const node of this.nodes.values()) {
      if (node.kind !== 'symbol') {
        continue;
      }
      if (
        normalizedFilter &&
        node.filePath !== normalizedFilter &&
        !node.filePath.endsWith(`/${normalizedFilter}`)
      ) {
        continue;
      }
      if (
        node.name === nameOrQualified ||
        node.qualifiedName === nameOrQualified
      ) {
        matches.push(node);
      }
    }
    return matches;
  }

  /**
   * Rebuilds the semantic graph from the supplied collection of parsed file facts.
   */
  rebuildFromFacts(allFacts: Iterable<ParsedFileFacts>): void {
    this.clear();

    const factsList: ParsedFileFacts[] = [];
    for (const facts of allFacts) {
      const normalized = toPosix(facts.filePath);
      this.factsByFile.set(normalized, facts);
      factsList.push(facts);
    }

    // 1. Register package/directory modules from package.json manifests first
    const packageModules = this.buildModuleMap(factsList);

    // 2. Register File, Module, Symbol, and Test nodes + intra-file edges
    for (const facts of factsList) {
      const filePath = toPosix(facts.filePath);
      const fileNode: FileNode = {
        id: makeFileNodeId(filePath),
        kind: 'file',
        name: path.posix.basename(filePath),
        filePath,
        workspaceRoot: toPosix(facts.workspaceRoot),
        relativePath: toPosix(facts.relativePath),
        language: facts.language,
        isTestFile: facts.isTestFile,
      };
      this.addNode(fileNode);

      const moduleNode = this.assignModuleForFile(facts, packageModules);
      this.fileToModule.set(filePath, moduleNode);
      this.addNode(moduleNode);
      this.addEdge({
        from: moduleNode.id,
        to: fileNode.id,
        kind: 'defines',
        resolutionStatus: 'statically_resolved',
        provenance: this.provenanceForFacts(facts),
        providerId: facts.providerId,
        sourceFile: filePath,
        detail: `Module ${moduleNode.name} contains ${facts.relativePath}`,
      });

      const fileSymbols: SymbolNode[] = [];
      for (const sym of facts.symbols) {
        const symNode: SymbolNode = {
          id: makeSymbolNodeId(
            filePath,
            sym.qualifiedName,
            sym.location.startLine,
          ),
          kind: 'symbol',
          name: sym.name,
          qualifiedName: sym.qualifiedName,
          symbolKind: sym.kind,
          filePath,
          workspaceRoot: toPosix(facts.workspaceRoot),
          exported: sym.exported,
          isDefaultExport: sym.isDefaultExport,
          containerName: sym.containerName,
          location: sym.location,
        };
        this.addNode(symNode);
        fileSymbols.push(symNode);

        this.addEdge({
          from: fileNode.id,
          to: symNode.id,
          kind: 'defines',
          resolutionStatus: 'statically_resolved',
          provenance: this.provenanceForFacts(facts),
          providerId: facts.providerId,
          sourceFile: filePath,
          location: sym.location,
          detail: `Defines ${sym.kind} ${sym.qualifiedName}`,
        });

        if (sym.exported) {
          this.addEdge({
            from: fileNode.id,
            to: symNode.id,
            kind: 'exports',
            resolutionStatus: 'statically_resolved',
            provenance: this.provenanceForFacts(facts),
            providerId: facts.providerId,
            sourceFile: filePath,
            location: sym.location,
            detail: `Exports ${sym.qualifiedName}`,
          });
        }
      }
      this.symbolsByFile.set(filePath, fileSymbols);

      const fileTests: TestNode[] = [];
      for (const tc of facts.testCases) {
        const testNode: TestNode = {
          id: makeTestNodeId(filePath, tc.name, tc.location.startLine),
          kind: 'test',
          name: tc.name,
          testName: tc.name,
          framework: tc.framework,
          filePath,
          workspaceRoot: toPosix(facts.workspaceRoot),
          location: tc.location,
        };
        this.addNode(testNode);
        fileTests.push(testNode);

        this.addEdge({
          from: fileNode.id,
          to: testNode.id,
          kind: 'defines',
          resolutionStatus: 'statically_resolved',
          provenance: this.provenanceForFacts(facts),
          providerId: facts.providerId,
          sourceFile: filePath,
          location: tc.location,
          detail: `Defines test "${tc.name}"`,
        });
      }
      this.testsByFile.set(filePath, fileTests);

      if (facts.unresolved.length > 0) {
        this.unresolvedByFile.set(filePath, [...facts.unresolved]);
      }
    }

    // 3. Link cross-file imports, re-exports, calls, references, modules, and tests
    for (const facts of factsList) {
      this.linkCrossFileFacts(facts);
    }
  }

  private provenanceForFacts(facts: ParsedFileFacts): ProvenanceKind {
    if (
      facts.providerId === 'typescript-ast' ||
      facts.providerId === 'json-manifest' ||
      facts.providerId === 'python-lexical'
    ) {
      return facts.providerId;
    }
    return 'unsupported';
  }

  private buildModuleMap(
    factsList: ParsedFileFacts[],
  ): Map<string, ModuleNode> {
    const packageModules = new Map<string, ModuleNode>();
    for (const facts of factsList) {
      if (facts.manifest?.kind === 'package-json') {
        const pkgDir = toPosix(path.posix.dirname(facts.filePath));
        const moduleNode: ModuleNode = {
          id: makeModuleNodeId(pkgDir),
          kind: 'module',
          name: facts.manifest.packageName ?? path.posix.basename(pkgDir),
          packageName: facts.manifest.packageName,
          filePath: toPosix(facts.filePath),
          workspaceRoot: toPosix(facts.workspaceRoot),
          relativePath: toPosix(path.posix.dirname(facts.relativePath)),
        };
        packageModules.set(pkgDir, moduleNode);
      }
    }
    return packageModules;
  }

  private assignModuleForFile(
    facts: ParsedFileFacts,
    packageModules: Map<string, ModuleNode>,
  ): ModuleNode {
    const filePath = toPosix(facts.filePath);
    let bestDir = '';
    let bestModule: ModuleNode | undefined;

    for (const [pkgDir, mod] of packageModules.entries()) {
      const prefix = pkgDir.endsWith('/') ? pkgDir : `${pkgDir}/`;
      if (
        filePath.startsWith(prefix) ||
        path.posix.dirname(filePath) === pkgDir
      ) {
        if (pkgDir.length > bestDir.length) {
          bestDir = pkgDir;
          bestModule = mod;
        }
      }
    }

    if (bestModule) {
      return bestModule;
    }

    // Fallback to top-level directory module within workspace root
    const relParts = toPosix(facts.relativePath).split('/').filter(Boolean);
    const modRel =
      relParts.length > 1
        ? relParts.slice(0, Math.min(2, relParts.length - 1)).join('/')
        : '.';
    const modAbs =
      modRel === '.'
        ? toPosix(facts.workspaceRoot)
        : toPosix(path.posix.join(facts.workspaceRoot, modRel));
    return {
      id: makeModuleNodeId(modAbs),
      kind: 'module',
      name: modRel === '.' ? path.posix.basename(facts.workspaceRoot) : modRel,
      filePath: modAbs,
      workspaceRoot: toPosix(facts.workspaceRoot),
      relativePath: modRel,
    };
  }

  private linkCrossFileFacts(facts: ParsedFileFacts): void {
    const sourceFilePath = toPosix(facts.filePath);
    const sourceFileNodeId = makeFileNodeId(sourceFilePath);
    const sourceModule = this.fileToModule.get(sourceFilePath);
    const provenance = this.provenanceForFacts(facts);

    const importedSymbolBindings = new Map<string, ImportedSymbolTarget[]>();

    // Link imports
    for (const imp of facts.imports) {
      if (!imp.resolvedFilePath) {
        continue;
      }
      const targetFilePath = toPosix(imp.resolvedFilePath);
      const targetFileNodeId = makeFileNodeId(targetFilePath);
      if (!this.nodes.has(targetFileNodeId)) {
        continue;
      }

      this.addEdge({
        from: sourceFileNodeId,
        to: targetFileNodeId,
        kind: 'imports',
        resolutionStatus: imp.resolutionStatus,
        provenance: imp.provenance,
        providerId: facts.providerId,
        sourceFile: sourceFilePath,
        location: imp.location,
        detail: `Imports "${imp.specifier}"`,
      });

      const targetModule = this.fileToModule.get(targetFilePath);
      if (sourceModule && targetModule && sourceModule.id !== targetModule.id) {
        this.addEdge({
          from: sourceModule.id,
          to: targetModule.id,
          kind: 'depends_on',
          resolutionStatus: imp.resolutionStatus,
          provenance: imp.provenance,
          providerId: facts.providerId,
          sourceFile: sourceFilePath,
          location: imp.location,
          detail: `Module ${sourceModule.name} depends on ${targetModule.name} via ${imp.specifier}`,
        });
      }

      // If current file is a test file, create explicit `tests` edge to target file
      if (facts.isTestFile && !this.getFileNode(targetFilePath)?.isTestFile) {
        this.addEdge({
          from: sourceFileNodeId,
          to: targetFileNodeId,
          kind: 'tests',
          resolutionStatus: imp.resolutionStatus,
          provenance: imp.provenance,
          providerId: facts.providerId,
          sourceFile: sourceFilePath,
          location: imp.location,
          detail: `Test file ${facts.relativePath} imports ${imp.specifier}`,
        });
      }

      // Resolve imported symbol bindings (following re-export chains). Persisted
      // indexes without importedBindings retain the legacy name-based fallback.
      const bindings =
        imp.importedBindings ??
        imp.importedNames.map((importedName) => ({
          importedName,
          localName:
            importedName === 'default'
              ? (imp.defaultImportName ?? importedName)
              : importedName === '*'
                ? (imp.namespaceAlias ?? importedName)
                : importedName,
        }));
      for (const binding of bindings) {
        const { importedName, localName } = binding;
        if (importedName === '*') {
          const allTargets = this.resolveAllExportedSymbols(
            targetFilePath,
            new Set(),
          );
          for (const target of allTargets) {
            const list =
              importedSymbolBindings.get(target.symbolNode.name) ?? [];
            list.push({
              ...target,
              requiredQualifier: imp.namespaceAlias ?? localName,
            });
            importedSymbolBindings.set(target.symbolNode.name, list);
          }
          continue;
        }

        const targets = this.resolveExportedSymbol(
          targetFilePath,
          importedName,
          new Set(),
        );
        if (targets.length === 0) {
          this.recordUnresolved({
            sourceFile: sourceFilePath,
            specifierOrName: `${importedName} from ${imp.specifier}`,
            reason: 'missing_target',
            location: imp.location,
            detail: `Export "${importedName}" was not found in resolved workspace module ${targetFilePath}.`,
          });
        }
        for (const target of targets) {
          const list = importedSymbolBindings.get(localName) ?? [];
          list.push(target);
          importedSymbolBindings.set(localName, list);

          this.addEdge({
            from: sourceFileNodeId,
            to: target.symbolNode.id,
            kind: 'imports',
            resolutionStatus: target.viaBarrel
              ? 'partially_resolved'
              : imp.resolutionStatus,
            provenance: imp.provenance,
            providerId: facts.providerId,
            sourceFile: sourceFilePath,
            location: imp.location,
            detail: `Imports symbol ${importedName} from ${imp.specifier} as ${localName}`,
          });

          if (facts.isTestFile) {
            this.addEdge({
              from: sourceFileNodeId,
              to: target.symbolNode.id,
              kind: 'tests',
              resolutionStatus: imp.resolutionStatus,
              provenance: imp.provenance,
              providerId: facts.providerId,
              sourceFile: sourceFilePath,
              location: imp.location,
              detail: `Test file ${facts.relativePath} imports symbol ${target.symbolNode.qualifiedName}`,
            });
          }
        }
      }
    }

    // Link re-exports
    for (const exp of facts.exports) {
      if (!exp.isReExport || !exp.resolvedTargetFilePath) {
        continue;
      }
      const targetFilePath = toPosix(exp.resolvedTargetFilePath);
      const targetFileNodeId = makeFileNodeId(targetFilePath);
      if (!this.nodes.has(targetFileNodeId)) {
        continue;
      }

      this.addEdge({
        from: sourceFileNodeId,
        to: targetFileNodeId,
        kind: 're_exports',
        resolutionStatus: exp.resolutionStatus,
        provenance: exp.provenance,
        providerId: facts.providerId,
        sourceFile: sourceFilePath,
        location: exp.location,
        detail: `Re-exports ${exp.exportedName} from ${exp.sourceSpecifier ?? targetFilePath}`,
      });

      if (!exp.isNamespaceReExport && exp.localName) {
        const targets = this.resolveExportedSymbol(
          targetFilePath,
          exp.localName,
          new Set([sourceFilePath]),
        );
        for (const target of targets) {
          this.addEdge({
            from: sourceFileNodeId,
            to: target.symbolNode.id,
            kind: 're_exports',
            resolutionStatus: exp.resolutionStatus,
            provenance: exp.provenance,
            providerId: facts.providerId,
            sourceFile: sourceFilePath,
            location: exp.location,
            detail: `Re-exports symbol ${exp.exportedName} -> ${target.symbolNode.qualifiedName}`,
          });
        }
      }
    }

    // Build local symbol lookup for intra-file calls and references
    const localSymbols = this.symbolsByFile.get(sourceFilePath) ?? [];
    const localByQualified = new Map<string, SymbolNode>();
    const localByName = new Map<string, SymbolNode[]>();
    for (const sym of localSymbols) {
      localByQualified.set(sym.qualifiedName, sym);
      const arr = localByName.get(sym.name) ?? [];
      arr.push(sym);
      localByName.set(sym.name, arr);
    }

    const resolveCallerNodeId = (callerName?: string): string => {
      if (callerName) {
        const local =
          localByQualified.get(callerName) ?? localByName.get(callerName)?.[0];
        if (local) {
          return local.id;
        }
      }
      return sourceFileNodeId;
    };

    const resolveTargetSymbols = (
      name: string,
      qualifier?: string,
    ): Array<{ node: SymbolNode; status: ResolutionStatus }> => {
      // 1. Imported binding match
      const importedMatches = importedSymbolBindings
        .get(name)
        ?.filter(
          (match) =>
            match.requiredQualifier === undefined ||
            match.requiredQualifier === qualifier,
        );
      if (importedMatches && importedMatches.length > 0) {
        return importedMatches.map((m) => ({
          node: m.symbolNode,
          status:
            provenance === 'python-lexical'
              ? 'partially_resolved'
              : m.viaBarrel
                ? 'partially_resolved'
                : 'statically_resolved',
        }));
      }

      // 2. Qualified call like `this.handle` or `ClassName.method`
      if (qualifier) {
        const qualified = localByQualified.get(`${qualifier}.${name}`);
        if (qualified) {
          return [{ node: qualified, status: 'statically_resolved' }];
        }
        // Check imported classes/namespaces for `.method`
        const qualifierImports = importedSymbolBindings.get(qualifier);
        if (qualifierImports) {
          const methodTargets: Array<{
            node: SymbolNode;
            status: ResolutionStatus;
          }> = [];
          for (const qImp of qualifierImports) {
            const targetFileSyms =
              this.symbolsByFile.get(qImp.symbolNode.filePath) ?? [];
            const method = targetFileSyms.find(
              (s) => s.qualifiedName === `${qImp.symbolNode.name}.${name}`,
            );
            if (method) {
              methodTargets.push({
                node: method,
                status: 'partially_resolved',
              });
            }
          }
          if (methodTargets.length > 0) {
            return methodTargets;
          }
        }
        // `obj.method()` where obj is an instance variable -> match method name conservatively if unique among imported classes
        if (qualifier !== 'this') {
          const candidates: SymbolNode[] = [];
          for (const bindings of importedSymbolBindings.values()) {
            for (const b of bindings) {
              const targetFileSyms =
                this.symbolsByFile.get(b.symbolNode.filePath) ?? [];
              for (const s of targetFileSyms) {
                if (
                  s.symbolKind === 'method' &&
                  s.containerName === b.symbolNode.name &&
                  s.name === name
                ) {
                  candidates.push(s);
                }
              }
            }
          }
          if (candidates.length === 1) {
            return [{ node: candidates[0], status: 'inferred' }];
          }
        }
      }

      // 3. Same-file local symbol
      const locals = localByName.get(name);
      if (locals && locals.length > 0) {
        return locals.map((node) => ({
          node,
          status:
            provenance === 'python-lexical'
              ? 'partially_resolved'
              : 'statically_resolved',
        }));
      }

      return [];
    };

    // Link calls
    for (const call of facts.calls) {
      if (call.isDynamic) {
        continue;
      }
      const fromId = resolveCallerNodeId(call.callerSymbolName);
      const targets = resolveTargetSymbols(call.calleeName, call.qualifier);
      for (const target of targets) {
        if (fromId === target.node.id) {
          continue;
        }
        this.addEdge({
          from: fromId,
          to: target.node.id,
          kind: 'calls',
          resolutionStatus: target.status,
          provenance,
          providerId: facts.providerId,
          sourceFile: sourceFilePath,
          location: call.location,
          detail: `${call.callerSymbolName ?? facts.relativePath} calls ${target.node.qualifiedName}`,
        });
      }
    }

    // Link references
    for (const ref of facts.references) {
      const fromId = resolveCallerNodeId(ref.referrerSymbolName);
      const targets = resolveTargetSymbols(ref.symbolName, ref.qualifier);
      for (const target of targets) {
        if (fromId === target.node.id) {
          continue;
        }
        this.addEdge({
          from: fromId,
          to: target.node.id,
          kind: 'references',
          resolutionStatus: target.status,
          provenance,
          providerId: facts.providerId,
          sourceFile: sourceFilePath,
          location: ref.location,
          detail: `${ref.referrerSymbolName ?? facts.relativePath} references ${target.node.qualifiedName}`,
        });
      }
    }

    // Link test cases to referenced imported/local symbols
    if (facts.isTestFile) {
      const fileTests = this.testsByFile.get(sourceFilePath) ?? [];
      for (const tc of facts.testCases) {
        const testNode = fileTests.find(
          (t) =>
            t.testName === tc.name &&
            t.location.startLine === tc.location.startLine,
        );
        if (!testNode) {
          continue;
        }
        const linkedTargets = new Set<string>();
        for (const ident of tc.referencedIdentifiers) {
          const targets = resolveTargetSymbols(ident);
          for (const target of targets) {
            if (linkedTargets.has(target.node.id)) {
              continue;
            }
            linkedTargets.add(target.node.id);
            this.addEdge({
              from: testNode.id,
              to: target.node.id,
              kind: 'tests',
              resolutionStatus: target.status,
              provenance,
              providerId: facts.providerId,
              sourceFile: sourceFilePath,
              location: tc.location,
              detail: `Test "${tc.name}" exercises ${target.node.qualifiedName}`,
            });
          }
        }
      }
    }
  }

  private resolveExportedSymbol(
    filePath: string,
    exportedName: string,
    visited: Set<string>,
    depth = 0,
  ): ExportedSymbolTarget[] {
    const normalized = toPosix(filePath);
    if (visited.has(normalized) || depth > 8) {
      return [];
    }
    visited.add(normalized);

    const facts = this.factsByFile.get(normalized);
    if (!facts) {
      return [];
    }

    const fileSyms = this.symbolsByFile.get(normalized) ?? [];
    const results: ExportedSymbolTarget[] = [];

    if (exportedName === 'default') {
      const defSym = fileSyms.find((s) => s.exported && s.isDefaultExport);
      if (defSym) {
        results.push({ symbolNode: defSym, viaBarrel: depth > 0 });
      }
    } else {
      const direct = fileSyms.find(
        (s) =>
          s.exported &&
          !s.containerName &&
          (s.name === exportedName || s.qualifiedName === exportedName),
      );
      if (direct) {
        results.push({ symbolNode: direct, viaBarrel: depth > 0 });
      }
    }

    // Resolve local export aliases such as `export { original as renamed }`.
    if (results.length === 0) {
      const localExport = facts.exports.find(
        (exp) =>
          !exp.isReExport &&
          exp.exportedName === exportedName &&
          Boolean(exp.localName),
      );
      if (localExport?.localName) {
        const local = fileSyms.find(
          (s) =>
            s.exported &&
            !s.containerName &&
            (s.name === localExport.localName ||
              s.qualifiedName === localExport.localName),
        );
        if (local) {
          results.push({ symbolNode: local, viaBarrel: depth > 0 });
        }
      }
    }

    if (results.length > 0) {
      return results;
    }

    // Follow explicit and wildcard re-exports
    for (const exp of facts.exports) {
      if (!exp.isReExport || !exp.resolvedTargetFilePath) {
        continue;
      }
      if (exp.isNamespaceReExport && exp.exportedName === '*') {
        const sub = this.resolveExportedSymbol(
          exp.resolvedTargetFilePath,
          exportedName,
          visited,
          depth + 1,
        );
        results.push(...sub.map((s) => ({ ...s, viaBarrel: true })));
      } else if (exp.exportedName === exportedName && exp.localName) {
        const sub = this.resolveExportedSymbol(
          exp.resolvedTargetFilePath,
          exp.localName,
          visited,
          depth + 1,
        );
        results.push(...sub.map((s) => ({ ...s, viaBarrel: true })));
      }
    }

    return results;
  }

  private resolveAllExportedSymbols(
    filePath: string,
    visited: Set<string>,
    depth = 0,
  ): ExportedSymbolTarget[] {
    const normalized = toPosix(filePath);
    if (visited.has(normalized) || depth > 6) {
      return [];
    }
    visited.add(normalized);

    const facts = this.factsByFile.get(normalized);
    if (!facts) {
      return [];
    }

    const results: ExportedSymbolTarget[] = [];
    for (const sym of this.symbolsByFile.get(normalized) ?? []) {
      if (sym.exported) {
        results.push({ symbolNode: sym, viaBarrel: depth > 0 });
      }
    }

    for (const exp of facts.exports) {
      if (exp.isReExport && exp.resolvedTargetFilePath) {
        if (exp.isNamespaceReExport && exp.exportedName === '*') {
          results.push(
            ...this.resolveAllExportedSymbols(
              exp.resolvedTargetFilePath,
              visited,
              depth + 1,
            ).map((s) => ({ ...s, viaBarrel: true })),
          );
        } else if (exp.localName) {
          results.push(
            ...this.resolveExportedSymbol(
              exp.resolvedTargetFilePath,
              exp.localName,
              new Set(visited),
              depth + 1,
            ),
          );
        }
      }
    }

    return results;
  }

  private recordUnresolved(reference: UnresolvedReference): void {
    const normalized = toPosix(reference.sourceFile);
    const existing = this.unresolvedByFile.get(normalized) ?? [];
    if (
      existing.some(
        (item) =>
          item.reason === reference.reason &&
          item.specifierOrName === reference.specifierOrName &&
          item.location?.startLine === reference.location?.startLine,
      )
    ) {
      return;
    }
    existing.push(reference);
    this.unresolvedByFile.set(normalized, existing);
  }

  private addNode(node: ImpactNode): void {
    if (this.nodes.has(node.id)) {
      return;
    }
    this.nodes.set(node.id, node);
    const fileKey = toPosix(node.filePath);
    const fileSet = this.nodesByFile.get(fileKey) ?? new Set<string>();
    fileSet.add(node.id);
    this.nodesByFile.set(fileKey, fileSet);

    if (node.kind === 'symbol') {
      const symSet = this.symbolsByName.get(node.name) ?? new Set<string>();
      symSet.add(node.id);
      this.symbolsByName.set(node.name, symSet);
    }
  }

  private addEdge(params: {
    from: string;
    to: string;
    kind: EdgeKind;
    resolutionStatus: ResolutionStatus;
    provenance: ProvenanceKind;
    providerId: string;
    sourceFile: string;
    location?: SourceLocation;
    detail?: string;
  }): void {
    const locSuffix = params.location
      ? `@${params.location.startLine}:${params.location.startColumn}`
      : '';
    const id = `${params.kind}:${params.from}->${params.to}${locSuffix}`;
    if (this.edges.has(id)) {
      return;
    }
    const edge: ImpactEdge = {
      id,
      from: params.from,
      to: params.to,
      kind: params.kind,
      resolutionStatus: params.resolutionStatus,
      provenance: params.provenance,
      providerId: params.providerId,
      evidence: {
        sourceFile: params.sourceFile,
        location: params.location,
        relationshipType: params.kind,
        resolutionStatus: params.resolutionStatus,
        provenance: params.provenance,
        providerId: params.providerId,
        detail: params.detail,
      },
    };
    this.edges.set(id, edge);

    const outSet = this.outgoing.get(params.from) ?? new Set<string>();
    outSet.add(id);
    this.outgoing.set(params.from, outSet);

    const inSet = this.incoming.get(params.to) ?? new Set<string>();
    inSet.add(id);
    this.incoming.set(params.to, inSet);
  }
}
