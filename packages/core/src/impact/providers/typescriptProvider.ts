/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as path from 'node:path';
import type tsType from 'typescript';

let ts!: typeof tsType;
let tsLoadPromise: Promise<typeof tsType> | null = null;

/**
 * Lazily loads the TypeScript compiler API so it is split out of the main CLI
 * startup bundle and only parsed when TypeScript impact analysis runs.
 */
export async function ensureTypeScriptLoaded(): Promise<typeof tsType> {
  if (ts) {
    return ts;
  }
  if (!tsLoadPromise) {
    tsLoadPromise = import('typescript').then((mod) => {
      ts = (mod.default ?? mod) as typeof tsType;
      return ts;
    });
  }
  return tsLoadPromise;
}

function assertTypeScriptLoaded(): void {
  if (!ts) {
    throw new Error(
      'TypeScript compiler not loaded. Call ensureTypeScriptLoaded() or provider.prepare() before parseFile().',
    );
  }
}
import type {
  ExtractedCall,
  ExtractedExport,
  ExtractedImport,
  ImportedSymbolBinding,
  PackageExportTarget,
  ExtractedReference,
  ExtractedSymbol,
  ExtractedTestCase,
  ParsedFileFacts,
  ResolutionStatus,
  SourceLocation,
  SymbolKind,
  UnresolvedReference,
} from '../types.js';
import {
  isHeuristicTestFilePath,
  type LanguageProvider,
  type LanguageProviderContext,
  type TsConfigPathMapping,
  type WorkspacePackageEntry,
} from './provider.js';

const TS_EXTENSIONS = [
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
] as const;

const SOURCE_PROBE_EXTENSIONS = [
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
];

const TEST_RUNNER_CALLEES = new Set([
  'describe',
  'it',
  'test',
  'suite',
  'beforeEach',
  'afterEach',
  'beforeAll',
  'afterAll',
]);

interface ParsedTypeScriptDiagnostic {
  code: number;
  start?: number;
  length?: number;
  messageText: string | tsType.DiagnosticMessageChain;
}

function isDiagnosticMessageChain(
  value: unknown,
): value is tsType.DiagnosticMessageChain {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  if (!('messageText' in value) || typeof value.messageText !== 'string') {
    return false;
  }
  if (!('category' in value) || typeof value.category !== 'number') {
    return false;
  }
  if (!('code' in value) || typeof value.code !== 'number') {
    return false;
  }
  return (
    !('next' in value) ||
    value.next === undefined ||
    (Array.isArray(value.next) && value.next.every(isDiagnosticMessageChain))
  );
}

function isParsedTypeScriptDiagnostic(
  value: unknown,
): value is ParsedTypeScriptDiagnostic {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  if (!('code' in value) || typeof value.code !== 'number') {
    return false;
  }
  if (
    !('messageText' in value) ||
    (typeof value.messageText !== 'string' &&
      !isDiagnosticMessageChain(value.messageText))
  ) {
    return false;
  }
  if (
    'start' in value &&
    value.start !== undefined &&
    typeof value.start !== 'number'
  ) {
    return false;
  }
  if (
    'length' in value &&
    value.length !== undefined &&
    typeof value.length !== 'number'
  ) {
    return false;
  }
  return true;
}

function getParseDiagnostics(
  sourceFile: tsType.SourceFile,
): readonly ParsedTypeScriptDiagnostic[] {
  // TypeScript stores parser diagnostics on SourceFile at runtime but omits
  // that internal field from its public declaration.
  if (!('parseDiagnostics' in sourceFile)) {
    return [];
  }
  const diagnostics: unknown = sourceFile.parseDiagnostics;
  return Array.isArray(diagnostics)
    ? diagnostics.filter(isParsedTypeScriptDiagnostic)
    : [];
}

function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

function getScriptKind(filePath: string): tsType.ScriptKind {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.ts':
    case '.mts':
    case '.cts':
      return ts.ScriptKind.TS;
    case '.tsx':
      return ts.ScriptKind.TSX;
    case '.jsx':
      return ts.ScriptKind.JSX;
    case '.js':
    case '.mjs':
    case '.cjs':
      return ts.ScriptKind.JS;
    default:
      return ts.ScriptKind.Unknown;
  }
}

function getLocation(
  sourceFile: tsType.SourceFile,
  node: tsType.Node,
): SourceLocation {
  const start = sourceFile.getLineAndCharacterOfPosition(
    node.getStart(sourceFile),
  );
  const end = sourceFile.getLineAndCharacterOfPosition(node.getEnd());
  return {
    filePath: toPosix(sourceFile.fileName),
    startLine: start.line + 1,
    startColumn: start.character + 1,
    endLine: end.line + 1,
    endColumn: end.character + 1,
  };
}

function hasModifier(node: tsType.Node, kind: tsType.SyntaxKind): boolean {
  if (!ts.canHaveModifiers(node)) {
    return false;
  }
  const mods = ts.getModifiers(node);
  return mods?.some((m) => m.kind === kind) ?? false;
}

function getRootIdentifier(expr: tsType.Expression): string | undefined {
  let current = expr;
  while (ts.isPropertyAccessExpression(current)) current = current.expression;
  return ts.isIdentifier(current) ? current.text : undefined;
}

function getCalleeInfo(expr: tsType.Expression): {
  calleeName: string;
  qualifier?: string;
  isMemberCall: boolean;
} | null {
  if (ts.isIdentifier(expr))
    return { calleeName: expr.text, isMemberCall: false };
  if (ts.isPropertyAccessExpression(expr)) {
    return {
      calleeName: expr.name.text,
      qualifier:
        expr.expression.kind === ts.SyntaxKind.ThisKeyword
          ? 'this'
          : getRootIdentifier(expr.expression),
      isMemberCall: true,
    };
  }
  return null;
}

function getEntityNameInfo(name: tsType.EntityName): {
  symbolName: string;
  qualifier?: string;
} {
  if (ts.isIdentifier(name)) {
    return { symbolName: name.text };
  }
  return {
    symbolName: name.right.text,
    qualifier: ts.isIdentifier(name.left)
      ? name.left.text
      : name.left.getText(),
  };
}

function getJsxTagInfo(tagName: tsType.JsxTagNameExpression): {
  symbolName: string;
  qualifier?: string;
} | null {
  if (ts.isIdentifier(tagName)) {
    // Lowercase JSX tags are intrinsic HTML/SVG elements, not symbol references
    if (/^[a-z]/.test(tagName.text)) {
      return null;
    }
    return { symbolName: tagName.text };
  }
  if (ts.isPropertyAccessExpression(tagName)) {
    return {
      symbolName: tagName.name.text,
      qualifier: getRootIdentifier(tagName.expression),
    };
  }
  return null;
}

interface ModuleResolutionOutcome {
  resolvedFilePath?: string;
  resolutionStatus: ResolutionStatus;
  reason?: 'missing_target' | 'external_package';
  detail?: string;
}

export class TypeScriptLanguageProvider implements LanguageProvider {
  readonly id = 'typescript-ast';
  readonly version = '1.5.0';
  readonly language = 'typescript';
  readonly supportedExtensions = TS_EXTENSIONS;

  canHandle(filePath: string): boolean {
    const ext = path.extname(filePath).toLowerCase();
    return (TS_EXTENSIONS as readonly string[]).includes(ext);
  }

  async prepare(): Promise<void> {
    await ensureTypeScriptLoaded();
  }

  parseFile(ctx: LanguageProviderContext): ParsedFileFacts {
    assertTypeScriptLoaded();
    const normalizedFilePath = toPosix(ctx.filePath);
    const sourceFile = ts.createSourceFile(
      normalizedFilePath,
      ctx.content,
      ts.ScriptTarget.Latest,
      true,
      getScriptKind(normalizedFilePath),
    );

    const symbols: ExtractedSymbol[] = [];
    const symbolSet = new Set<string>();
    const imports: ExtractedImport[] = [];
    const exports: ExtractedExport[] = [];
    const calls: ExtractedCall[] = [];
    const references: ExtractedReference[] = [];
    const testCases: ExtractedTestCase[] = [];
    const unresolved: UnresolvedReference[] = [];
    const unsupportedSyntax: string[] = [];

    for (const diagnostic of getParseDiagnostics(sourceFile)) {
      const startOffset = Math.max(
        0,
        Math.min(ctx.content.length, diagnostic.start ?? 0),
      );
      const endOffset = Math.max(
        startOffset,
        Math.min(
          ctx.content.length,
          startOffset + Math.max(1, diagnostic.length ?? 1),
        ),
      );
      const start = sourceFile.getLineAndCharacterOfPosition(startOffset);
      const end = sourceFile.getLineAndCharacterOfPosition(endOffset);
      const message = ts.flattenDiagnosticMessageText(
        diagnostic.messageText,
        ' ',
      );
      const location: SourceLocation = {
        filePath: normalizedFilePath,
        startLine: start.line + 1,
        startColumn: start.character + 1,
        endLine: end.line + 1,
        endColumn: end.character + 1,
      };
      unresolved.push({
        sourceFile: normalizedFilePath,
        specifierOrName: `TS${diagnostic.code}`,
        reason: 'parse_error',
        location,
        detail: `TypeScript parser diagnostic TS${diagnostic.code}: ${message}`,
      });
      unsupportedSyntax.push(
        `TS${diagnostic.code} at ${location.startLine}:${location.startColumn}: ${message}`,
      );
    }

    const addSymbol = (sym: ExtractedSymbol) => {
      const key = `${sym.qualifiedName}@${sym.location.startLine}:${sym.location.startColumn}`;
      if (!symbolSet.has(key)) {
        symbolSet.add(key);
        symbols.push(sym);
      }
    };

    const resolveSpecifier = (
      specifier: string,
      location: SourceLocation,
      resolutionMode: 'import' | 'require' = 'import',
    ): ModuleResolutionOutcome =>
      this.resolveModuleSpecifier(
        specifier,
        normalizedFilePath,
        ctx,
        location,
        resolutionMode,
      );

    const collectIdentifiersInSubtree = (root: tsType.Node): string[] => {
      const names = new Set<string>();
      const walk = (n: tsType.Node) => {
        if (ts.isIdentifier(n)) {
          if (!TEST_RUNNER_CALLEES.has(n.text)) {
            names.add(n.text);
          }
        }
        ts.forEachChild(n, walk);
      };
      ts.forEachChild(root, walk);
      return Array.from(names);
    };

    const addBindingNames = (
      bindingName: tsType.BindingName,
      names: Set<string>,
    ): void => {
      if (ts.isIdentifier(bindingName)) {
        names.add(bindingName.text);
        return;
      }
      for (const element of bindingName.elements) {
        if (ts.isBindingElement(element)) {
          addBindingNames(element.name, names);
        }
      }
    };

    const collectVarNames = (root: tsType.Node): Set<string> => {
      const names = new Set<string>();
      const walk = (node: tsType.Node) => {
        if (
          node !== root &&
          (ts.isFunctionLike(node) || ts.isClassLike(node))
        ) {
          return;
        }
        if (
          ts.isVariableDeclarationList(node) &&
          (node.flags & ts.NodeFlags.BlockScoped) === 0
        ) {
          for (const declaration of node.declarations) {
            addBindingNames(declaration.name, names);
          }
          return;
        }
        ts.forEachChild(node, walk);
      };
      walk(root);
      return names;
    };

    const collectBlockScopedNames = (
      block: tsType.Block | tsType.CaseBlock,
    ): Set<string> => {
      const names = new Set<string>();
      const walk = (node: tsType.Node) => {
        if (
          node !== block &&
          (ts.isBlock(node) ||
            ts.isCaseBlock(node) ||
            ts.isFunctionLike(node) ||
            ts.isClassLike(node))
        )
          return;
        if (ts.isVariableStatement(node)) {
          if ((node.declarationList.flags & ts.NodeFlags.BlockScoped) !== 0) {
            for (const declaration of node.declarationList.declarations)
              addBindingNames(declaration.name, names);
          }
          return;
        }
        if (ts.isFunctionDeclaration(node) && node.name) {
          names.add(node.name.text);
          return;
        }
        if (ts.isClassDeclaration(node) && node.name) {
          names.add(node.name.text);
          return;
        }
        ts.forEachChild(node, walk);
      };
      const statementLists = ts.isBlock(block)
        ? [block.statements]
        : block.clauses.map((clause) => clause.statements);
      for (const statements of statementLists)
        for (const statement of statements) walk(statement);
      return names;
    };

    const hasTypeParameterInScope = (
      node: tsType.Node,
      name: string,
    ): boolean => {
      let current: tsType.Node | undefined = node.parent;
      while (current && current !== sourceFile) {
        const genericNode = current as tsType.Node & {
          typeParameters?: tsType.NodeArray<tsType.TypeParameterDeclaration>;
        };
        if (
          genericNode.typeParameters?.some(
            (parameter) => parameter.name.text === name,
          )
        )
          return true;
        current = current.parent;
      }
      return false;
    };

    const visit = (
      node: tsType.Node,
      containerName?: string,
      callerName?: string,
      shadowedNames: ReadonlySet<string> = new Set(),
    ) => {
      // Parameter bindings stay attached to their lexical scope. This prevents
      // a shadowing parameter from being mistaken for an imported identifier.
      const currentShadowedNames = new Set(shadowedNames);
      if (ts.isFunctionLike(node)) {
        for (const parameter of node.parameters) {
          addBindingNames(parameter.name, currentShadowedNames);
        }
        if ('body' in node && node.body) {
          for (const name of collectVarNames(node.body)) {
            currentShadowedNames.add(name);
          }
        }
      }
      if (ts.isBlock(node) || ts.isCaseBlock(node)) {
        for (const name of collectBlockScopedNames(node))
          currentShadowedNames.add(name);
      }
      if (ts.isCatchClause(node) && node.variableDeclaration) {
        addBindingNames(node.variableDeclaration.name, currentShadowedNames);
      }
      if (
        (ts.isForStatement(node) ||
          ts.isForInStatement(node) ||
          ts.isForOfStatement(node)) &&
        node.initializer &&
        ts.isVariableDeclarationList(node.initializer)
      ) {
        for (const declaration of node.initializer.declarations) {
          addBindingNames(declaration.name, currentShadowedNames);
        }
      }

      // 1. Imports
      if (ts.isImportDeclaration(node)) {
        if (ts.isStringLiteral(node.moduleSpecifier)) {
          const specifier = node.moduleSpecifier.text;
          const location = getLocation(sourceFile, node);
          const clause = node.importClause;
          const isTypeOnly = clause?.isTypeOnly ?? false;
          const importedNames: string[] = [];
          const importedBindings: ImportedSymbolBinding[] = [];
          let defaultImportName: string | undefined;
          let namespaceAlias: string | undefined;

          if (clause) {
            if (clause.name) {
              defaultImportName = clause.name.text;
              importedNames.push('default');
              importedBindings.push({
                importedName: 'default',
                localName: clause.name.text,
              });
            }
            if (clause.namedBindings) {
              if (ts.isNamespaceImport(clause.namedBindings)) {
                namespaceAlias = clause.namedBindings.name.text;
                importedNames.push('*');
                importedBindings.push({
                  importedName: '*',
                  localName: namespaceAlias,
                });
              } else if (ts.isNamedImports(clause.namedBindings)) {
                for (const spec of clause.namedBindings.elements) {
                  const importedName = (spec.propertyName ?? spec.name).text;
                  importedNames.push(importedName);
                  importedBindings.push({
                    importedName,
                    localName: spec.name.text,
                  });
                }
              }
            }
          }

          const outcome = resolveSpecifier(specifier, location);
          imports.push({
            specifier,
            importedNames,
            importedBindings,
            namespaceAlias,
            defaultImportName,
            isTypeOnly,
            isDynamic: false,
            isSideEffectOnly: !clause,
            location,
            resolvedFilePath: outcome.resolvedFilePath,
            resolutionStatus: outcome.resolutionStatus,
            provenance: 'typescript-ast',
          });

          if (!outcome.resolvedFilePath && outcome.reason) {
            unresolved.push({
              sourceFile: normalizedFilePath,
              specifierOrName: specifier,
              reason: outcome.reason,
              location,
              detail:
                outcome.detail ??
                `Could not resolve import "${specifier}" from ${ctx.relativePath}.`,
            });
          }
        }
        return;
      }

      // 2. Exports / Re-exports
      if (ts.isExportDeclaration(node)) {
        const location = getLocation(sourceFile, node);
        const isTypeOnly = node.isTypeOnly;
        const sourceSpecifier =
          node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)
            ? node.moduleSpecifier.text
            : undefined;

        let resolvedTargetFilePath: string | undefined;
        let resolutionStatus: ResolutionStatus = 'statically_resolved';

        if (sourceSpecifier) {
          const outcome = resolveSpecifier(sourceSpecifier, location);
          resolvedTargetFilePath = outcome.resolvedFilePath;
          resolutionStatus = outcome.resolutionStatus;
          if (!outcome.resolvedFilePath && outcome.reason) {
            unresolved.push({
              sourceFile: normalizedFilePath,
              specifierOrName: sourceSpecifier,
              reason: outcome.reason,
              location,
              detail:
                outcome.detail ??
                `Could not resolve re-export "${sourceSpecifier}" from ${ctx.relativePath}.`,
            });
          }
        }

        if (!node.exportClause) {
          // export * from '...'
          exports.push({
            exportedName: '*',
            sourceSpecifier,
            isReExport: true,
            isNamespaceReExport: true,
            isDefault: false,
            isTypeOnly,
            location,
            resolvedTargetFilePath,
            resolutionStatus,
            provenance: 'typescript-ast',
          });
        } else if (ts.isNamespaceExport(node.exportClause)) {
          exports.push({
            exportedName: node.exportClause.name.text,
            sourceSpecifier,
            isReExport: true,
            isNamespaceReExport: true,
            isDefault: false,
            isTypeOnly,
            location,
            resolvedTargetFilePath,
            resolutionStatus,
            provenance: 'typescript-ast',
          });
        } else if (ts.isNamedExports(node.exportClause)) {
          for (const spec of node.exportClause.elements) {
            const exportedName = spec.name.text;
            const localName = (spec.propertyName ?? spec.name).text;
            exports.push({
              exportedName,
              localName,
              sourceSpecifier,
              isReExport: Boolean(sourceSpecifier),
              isNamespaceReExport: false,
              isDefault: exportedName === 'default',
              isTypeOnly: isTypeOnly || spec.isTypeOnly,
              location,
              resolvedTargetFilePath,
              resolutionStatus,
              provenance: 'typescript-ast',
            });
            if (!sourceSpecifier) {
              for (const sym of symbols) {
                if (sym.name === localName && !sym.containerName) {
                  sym.exported = true;
                  if (exportedName === 'default') {
                    sym.isDefaultExport = true;
                  }
                }
              }
            }
          }
        }
        return;
      }

      if (ts.isExportAssignment(node)) {
        const location = getLocation(sourceFile, node);
        const exprName = ts.isIdentifier(node.expression)
          ? node.expression.text
          : undefined;
        exports.push({
          exportedName: 'default',
          localName: exprName,
          isReExport: false,
          isNamespaceReExport: false,
          isDefault: true,
          isTypeOnly: false,
          location,
          resolutionStatus: 'statically_resolved',
          provenance: 'typescript-ast',
        });
        if (exprName) {
          for (const sym of symbols) {
            if (sym.name === exprName && !sym.containerName) {
              sym.exported = true;
              sym.isDefaultExport = true;
            }
          }
        }
        ts.forEachChild(node, (child) =>
          visit(child, containerName, callerName, currentShadowedNames),
        );
        return;
      }

      // 3. Symbol declarations
      if (ts.isFunctionDeclaration(node) && node.name) {
        const name = node.name.text;
        const exported = hasModifier(node, ts.SyntaxKind.ExportKeyword);
        const isDefault = hasModifier(node, ts.SyntaxKind.DefaultKeyword);
        const qualifiedName = containerName ? `${containerName}.${name}` : name;
        addSymbol({
          name,
          qualifiedName,
          kind: 'function',
          exported,
          isDefaultExport: isDefault,
          containerName,
          location: getLocation(sourceFile, node),
        });
        if (exported) {
          exports.push({
            exportedName: isDefault ? 'default' : name,
            localName: name,
            isReExport: false,
            isNamespaceReExport: false,
            isDefault,
            isTypeOnly: false,
            location: getLocation(sourceFile, node),
            resolutionStatus: 'statically_resolved',
            provenance: 'typescript-ast',
          });
        }
        ts.forEachChild(node, (child) =>
          visit(child, containerName, qualifiedName, currentShadowedNames),
        );
        return;
      }

      if (ts.isClassDeclaration(node) && node.name) {
        const name = node.name.text;
        const exported = hasModifier(node, ts.SyntaxKind.ExportKeyword);
        const isDefault = hasModifier(node, ts.SyntaxKind.DefaultKeyword);
        addSymbol({
          name,
          qualifiedName: name,
          kind: 'class',
          exported,
          isDefaultExport: isDefault,
          location: getLocation(sourceFile, node),
        });
        if (exported) {
          exports.push({
            exportedName: isDefault ? 'default' : name,
            localName: name,
            isReExport: false,
            isNamespaceReExport: false,
            isDefault,
            isTypeOnly: false,
            location: getLocation(sourceFile, node),
            resolutionStatus: 'statically_resolved',
            provenance: 'typescript-ast',
          });
        }
        ts.forEachChild(node, (child) =>
          visit(child, name, name, currentShadowedNames),
        );
        return;
      }

      if (
        (ts.isMethodDeclaration(node) ||
          ts.isGetAccessorDeclaration(node) ||
          ts.isSetAccessorDeclaration(node)) &&
        ts.isIdentifier(node.name)
      ) {
        const name = node.name.text;
        const qualifiedName = containerName ? `${containerName}.${name}` : name;
        addSymbol({
          name,
          qualifiedName,
          kind: 'method',
          exported: false,
          isDefaultExport: false,
          containerName,
          location: getLocation(sourceFile, node),
        });
        ts.forEachChild(node, (child) =>
          visit(child, containerName, qualifiedName, currentShadowedNames),
        );
        return;
      }

      if (ts.isInterfaceDeclaration(node)) {
        const name = node.name.text;
        const exported = hasModifier(node, ts.SyntaxKind.ExportKeyword);
        addSymbol({
          name,
          qualifiedName: name,
          kind: 'interface',
          exported,
          isDefaultExport: false,
          location: getLocation(sourceFile, node),
        });
        if (exported) {
          exports.push({
            exportedName: name,
            localName: name,
            isReExport: false,
            isNamespaceReExport: false,
            isDefault: false,
            isTypeOnly: true,
            location: getLocation(sourceFile, node),
            resolutionStatus: 'statically_resolved',
            provenance: 'typescript-ast',
          });
        }
        ts.forEachChild(node, (child) =>
          visit(child, name, name, currentShadowedNames),
        );
        return;
      }

      if (ts.isTypeAliasDeclaration(node)) {
        const name = node.name.text;
        const exported = hasModifier(node, ts.SyntaxKind.ExportKeyword);
        addSymbol({
          name,
          qualifiedName: name,
          kind: 'type',
          exported,
          isDefaultExport: false,
          location: getLocation(sourceFile, node),
        });
        if (exported) {
          exports.push({
            exportedName: name,
            localName: name,
            isReExport: false,
            isNamespaceReExport: false,
            isDefault: false,
            isTypeOnly: true,
            location: getLocation(sourceFile, node),
            resolutionStatus: 'statically_resolved',
            provenance: 'typescript-ast',
          });
        }
        ts.forEachChild(node, (child) =>
          visit(child, containerName, name, currentShadowedNames),
        );
        return;
      }

      if (ts.isEnumDeclaration(node)) {
        const name = node.name.text;
        const exported = hasModifier(node, ts.SyntaxKind.ExportKeyword);
        addSymbol({
          name,
          qualifiedName: name,
          kind: 'enum',
          exported,
          isDefaultExport: false,
          location: getLocation(sourceFile, node),
        });
        if (exported) {
          exports.push({
            exportedName: name,
            localName: name,
            isReExport: false,
            isNamespaceReExport: false,
            isDefault: false,
            isTypeOnly: false,
            location: getLocation(sourceFile, node),
            resolutionStatus: 'statically_resolved',
            provenance: 'typescript-ast',
          });
        }
        return;
      }

      if (ts.isModuleDeclaration(node) && ts.isIdentifier(node.name)) {
        const name = node.name.text;
        const exported = hasModifier(node, ts.SyntaxKind.ExportKeyword);
        addSymbol({
          name,
          qualifiedName: name,
          kind: 'namespace',
          exported,
          isDefaultExport: false,
          location: getLocation(sourceFile, node),
        });
        ts.forEachChild(node, (child) =>
          visit(child, name, name, currentShadowedNames),
        );
        return;
      }

      if (ts.isVariableStatement(node)) {
        const exported = hasModifier(node, ts.SyntaxKind.ExportKeyword);
        for (const decl of node.declarationList.declarations) {
          if (ts.isIdentifier(decl.name)) {
            const name = decl.name.text;
            const isFn =
              decl.initializer &&
              (ts.isArrowFunction(decl.initializer) ||
                ts.isFunctionExpression(decl.initializer));
            const kind: SymbolKind = isFn ? 'function' : 'variable';
            const qualifiedName = containerName
              ? `${containerName}.${name}`
              : name;
            addSymbol({
              name,
              qualifiedName,
              kind,
              exported,
              isDefaultExport: false,
              containerName,
              location: getLocation(sourceFile, decl),
            });
            if (exported) {
              exports.push({
                exportedName: name,
                localName: name,
                isReExport: false,
                isNamespaceReExport: false,
                isDefault: false,
                isTypeOnly: false,
                location: getLocation(sourceFile, decl),
                resolutionStatus: 'statically_resolved',
                provenance: 'typescript-ast',
              });
            }
            if (decl.initializer) {
              visit(
                decl.initializer,
                containerName,
                qualifiedName,
                currentShadowedNames,
              );
            }
          } else {
            ts.forEachChild(decl, (child) =>
              visit(child, containerName, callerName, currentShadowedNames),
            );
          }
        }
        return;
      }

      // 4. Call expressions, require(), dynamic import(), eval(), and test cases
      if (ts.isCallExpression(node)) {
        const location = getLocation(sourceFile, node);

        // Dynamic import()
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
          const arg = node.arguments[0];
          if (arg && ts.isStringLiteralLike(arg)) {
            const specifier = arg.text;
            const outcome = resolveSpecifier(specifier, location);
            imports.push({
              specifier,
              importedNames: ['*'],
              isTypeOnly: false,
              isDynamic: true,
              isSideEffectOnly: false,
              location,
              resolvedFilePath: outcome.resolvedFilePath,
              resolutionStatus: outcome.resolvedFilePath
                ? 'partially_resolved'
                : outcome.resolutionStatus,
              provenance: 'typescript-ast',
            });
            if (!outcome.resolvedFilePath && outcome.reason) {
              unresolved.push({
                sourceFile: normalizedFilePath,
                specifierOrName: specifier,
                reason: outcome.reason,
                location,
                detail: `Dynamic import("${specifier}") target could not be resolved in workspace.`,
              });
            }
          } else {
            unresolved.push({
              sourceFile: normalizedFilePath,
              specifierOrName: node.getText(sourceFile).slice(0, 120),
              reason: 'dynamic_import',
              location,
              detail:
                'Non-literal dynamic import() cannot be resolved statically.',
            });
          }
          ts.forEachChild(node, (child) =>
            visit(child, containerName, callerName, currentShadowedNames),
          );
          return;
        }

        const calleeInfo = getCalleeInfo(node.expression);
        const isShadowedUnqualifiedCall = Boolean(
          calleeInfo &&
          ((!calleeInfo.qualifier &&
            currentShadowedNames.has(calleeInfo.calleeName)) ||
            (calleeInfo.qualifier &&
              currentShadowedNames.has(calleeInfo.qualifier))),
        );
        if (calleeInfo && !isShadowedUnqualifiedCall) {
          // require(...)
          if (calleeInfo.calleeName === 'require' && !calleeInfo.isMemberCall) {
            const arg = node.arguments[0];
            if (arg && ts.isStringLiteralLike(arg)) {
              const specifier = arg.text;
              const outcome = resolveSpecifier(specifier, location, 'require');
              imports.push({
                specifier,
                importedNames: ['*'],
                isTypeOnly: false,
                isDynamic: false,
                isSideEffectOnly: false,
                location,
                resolvedFilePath: outcome.resolvedFilePath,
                resolutionStatus: outcome.resolutionStatus,
                provenance: 'typescript-ast',
              });
              if (!outcome.resolvedFilePath && outcome.reason) {
                unresolved.push({
                  sourceFile: normalizedFilePath,
                  specifierOrName: specifier,
                  reason: outcome.reason,
                  location,
                  detail:
                    outcome.detail ??
                    `Could not resolve require("${specifier}").`,
                });
              }
            } else {
              unresolved.push({
                sourceFile: normalizedFilePath,
                specifierOrName: node.getText(sourceFile).slice(0, 120),
                reason: 'dynamic_import',
                location,
                detail: 'Non-literal require() cannot be resolved statically.',
              });
            }
          }

          // eval(...) / reflection
          if (calleeInfo.calleeName === 'eval' && !calleeInfo.isMemberCall) {
            unresolved.push({
              sourceFile: normalizedFilePath,
              specifierOrName: 'eval(...)',
              reason: 'reflection_or_eval',
              location,
              detail: 'Dynamic eval() invocation cannot be statically traced.',
            });
          }

          // Test framework cases: it('...', () => ...), test('...', ...), describe(...)
          if (
            !calleeInfo.isMemberCall &&
            (calleeInfo.calleeName === 'it' ||
              calleeInfo.calleeName === 'test' ||
              calleeInfo.calleeName === 'describe' ||
              calleeInfo.calleeName === 'suite')
          ) {
            const firstArg = node.arguments[0];
            const testTitle =
              firstArg && ts.isStringLiteralLike(firstArg)
                ? firstArg.text
                : `${calleeInfo.calleeName}@${location.startLine}`;
            if (
              calleeInfo.calleeName === 'it' ||
              calleeInfo.calleeName === 'test'
            ) {
              testCases.push({
                name: testTitle,
                framework: 'vitest/jest',
                location,
                referencedIdentifiers: collectIdentifiersInSubtree(node),
              });
            }
          }

          calls.push({
            calleeName: calleeInfo.calleeName,
            qualifier: calleeInfo.qualifier,
            callerSymbolName: callerName,
            isDynamic: false,
            location,
          });
          references.push({
            symbolName: calleeInfo.qualifier ?? calleeInfo.calleeName,
            qualifier: calleeInfo.qualifier,
            referrerSymbolName: callerName,
            isTypeReference: false,
            location,
          });
        } else if (!calleeInfo) {
          calls.push({
            calleeName: '<dynamic>',
            callerSymbolName: callerName,
            isDynamic: true,
            location,
          });
        }

        ts.forEachChild(node, (child) =>
          visit(child, containerName, callerName, currentShadowedNames),
        );
        return;
      }

      // 5. NewExpression: new MyClass(...)
      if (ts.isNewExpression(node)) {
        const location = getLocation(sourceFile, node);
        if (
          ts.isIdentifier(node.expression) &&
          node.expression.text === 'Function'
        ) {
          unresolved.push({
            sourceFile: normalizedFilePath,
            specifierOrName: 'new Function(...)',
            reason: 'reflection_or_eval',
            location,
            detail:
              'Dynamic Function constructor invocation cannot be statically traced.',
          });
        }
        const calleeInfo = getCalleeInfo(node.expression);
        const isShadowedUnqualifiedNew = Boolean(
          calleeInfo &&
          ((!calleeInfo.qualifier &&
            currentShadowedNames.has(calleeInfo.calleeName)) ||
            (calleeInfo.qualifier &&
              currentShadowedNames.has(calleeInfo.qualifier))),
        );
        if (calleeInfo && !isShadowedUnqualifiedNew) {
          calls.push({
            calleeName: calleeInfo.calleeName,
            qualifier: calleeInfo.qualifier,
            callerSymbolName: callerName,
            isDynamic: false,
            location,
          });
          references.push({
            symbolName: calleeInfo.calleeName,
            qualifier: calleeInfo.qualifier,
            referrerSymbolName: callerName,
            isTypeReference: false,
            location,
          });
        }
        ts.forEachChild(node, (child) =>
          visit(child, containerName, callerName, currentShadowedNames),
        );
        return;
      }

      // 6. JSX Component references
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tagInfo = getJsxTagInfo(node.tagName);
        const isShadowedUnqualifiedTag = Boolean(
          tagInfo &&
          ((!tagInfo.qualifier &&
            currentShadowedNames.has(tagInfo.symbolName)) ||
            (tagInfo.qualifier && currentShadowedNames.has(tagInfo.qualifier))),
        );
        if (tagInfo && !isShadowedUnqualifiedTag) {
          const location = getLocation(sourceFile, node.tagName);
          references.push({
            symbolName: tagInfo.symbolName,
            qualifier: tagInfo.qualifier,
            referrerSymbolName: callerName,
            isTypeReference: false,
            location,
          });
          calls.push({
            calleeName: tagInfo.symbolName,
            qualifier: tagInfo.qualifier,
            callerSymbolName: callerName,
            isDynamic: false,
            location,
          });
        }
        ts.forEachChild(node, (child) =>
          visit(child, containerName, callerName, currentShadowedNames),
        );
        return;
      }

      // 7. Type references and heritage clauses (extends / implements)
      if (ts.isTypeReferenceNode(node)) {
        const info = getEntityNameInfo(node.typeName);
        const isShadowedTypeParameter =
          !info.qualifier && hasTypeParameterInScope(node, info.symbolName);
        if (!isShadowedTypeParameter) {
          references.push({
            symbolName: info.symbolName,
            qualifier: info.qualifier,
            referrerSymbolName: callerName,
            isTypeReference: true,
            location: getLocation(sourceFile, node.typeName),
          });
        }
        ts.forEachChild(node, (child) =>
          visit(child, containerName, callerName, currentShadowedNames),
        );
        return;
      }

      if (ts.isExpressionWithTypeArguments(node)) {
        const info = getCalleeInfo(node.expression);
        if (info) {
          references.push({
            symbolName: info.calleeName,
            qualifier: info.qualifier,
            referrerSymbolName: callerName,
            isTypeReference: false,
            location: getLocation(sourceFile, node.expression),
          });
        }
        ts.forEachChild(node, (child) =>
          visit(child, containerName, callerName, currentShadowedNames),
        );
        return;
      }

      // 8. Identifier references in value positions
      if (ts.isIdentifier(node)) {
        const parent = node.parent;
        const isTypeParameterReference =
          parent &&
          ts.isTypeReferenceNode(parent) &&
          hasTypeParameterInScope(parent, node.text);
        const isDeclarationName =
          parent &&
          ((ts.isFunctionDeclaration(parent) && parent.name === node) ||
            (ts.isClassDeclaration(parent) && parent.name === node) ||
            (ts.isInterfaceDeclaration(parent) && parent.name === node) ||
            (ts.isTypeAliasDeclaration(parent) && parent.name === node) ||
            (ts.isEnumDeclaration(parent) && parent.name === node) ||
            (ts.isParameter(parent) && parent.name === node) ||
            (ts.isTypeParameterDeclaration(parent) && parent.name === node) ||
            (ts.isMethodSignature(parent) && parent.name === node) ||
            (ts.isPropertySignature(parent) && parent.name === node) ||
            (ts.isVariableDeclaration(parent) && parent.name === node) ||
            (ts.isPropertyDeclaration(parent) && parent.name === node) ||
            (ts.isMethodDeclaration(parent) && parent.name === node) ||
            (ts.isPropertyAssignment(parent) && parent.name === node) ||
            (ts.isPropertyAccessExpression(parent) && parent.name === node));

        if (
          !isDeclarationName &&
          !isTypeParameterReference &&
          !TEST_RUNNER_CALLEES.has(node.text) &&
          !currentShadowedNames.has(node.text)
        ) {
          references.push({
            symbolName: node.text,
            referrerSymbolName: callerName,
            isTypeReference: false,
            location: getLocation(sourceFile, node),
          });
        }
        return;
      }

      ts.forEachChild(node, (child) =>
        visit(child, containerName, callerName, currentShadowedNames),
      );
    };

    visit(sourceFile);

    // Filter and deduplicate calls/references to symbols relevant to this file's
    // imports and declarations so local variable noise doesn't bloat the index.
    const relevantNames = new Set<string>();
    for (const sym of symbols) {
      relevantNames.add(sym.name);
    }
    let hasWildcardImport = false;
    for (const imp of imports) {
      for (const name of imp.importedNames) {
        if (name === '*') {
          hasWildcardImport = true;
        } else {
          relevantNames.add(name);
        }
      }
      if (imp.defaultImportName) {
        relevantNames.add(imp.defaultImportName);
      }
      if (imp.namespaceAlias) {
        relevantNames.add(imp.namespaceAlias);
      }
      for (const binding of imp.importedBindings ?? []) {
        relevantNames.add(binding.localName);
      }
    }
    for (const exp of exports) {
      if (exp.localName) {
        relevantNames.add(exp.localName);
      }
    }

    const dedupedRefs: ExtractedReference[] = [];
    const seenRefs = new Set<string>();
    for (const ref of references) {
      const isRelevant =
        hasWildcardImport ||
        relevantNames.has(ref.symbolName) ||
        (ref.qualifier !== undefined && relevantNames.has(ref.qualifier));
      if (!isRelevant) {
        continue;
      }
      const key =
        [
          ref.referrerSymbolName ?? '',
          ref.symbolName,
          ref.qualifier ?? '',
          ref.isTypeReference ? '1' : '0',
        ].join('|') +
        '@' +
        ref.location.startLine +
        ':' +
        ref.location.startColumn;
      if (!seenRefs.has(key)) {
        seenRefs.add(key);
        dedupedRefs.push(ref);
      }
    }

    const dedupedCalls: ExtractedCall[] = [];
    const seenCalls = new Set<string>();
    for (const call of calls) {
      const key =
        [
          call.callerSymbolName ?? '',
          call.calleeName,
          call.qualifier ?? '',
          call.isDynamic ? '1' : '0',
        ].join('|') +
        '@' +
        call.location.startLine +
        ':' +
        call.location.startColumn;
      if (!seenCalls.has(key)) {
        seenCalls.add(key);
        dedupedCalls.push(call);
      }
    }

    for (const tc of testCases) {
      tc.referencedIdentifiers = tc.referencedIdentifiers.filter(
        (id) => hasWildcardImport || relevantNames.has(id),
      );
    }

    // Export lists may precede their declarations. Apply them after the full AST
    // walk so `export { original as renamed }` is handled independently of order.
    for (const exp of exports) {
      if (exp.isReExport || !exp.localName) {
        continue;
      }
      for (const sym of symbols) {
        if (sym.name === exp.localName && !sym.containerName) {
          sym.exported = true;
          if (exp.isDefault) {
            sym.isDefaultExport = true;
          }
        }
      }
    }

    const isTestFile =
      isHeuristicTestFilePath(ctx.relativePath) || testCases.length > 0;

    return {
      filePath: normalizedFilePath,
      workspaceRoot: ctx.workspaceRoot,
      relativePath: ctx.relativePath,
      contentHash: ctx.contentHash,
      language:
        normalizedFilePath.endsWith('.js') ||
        normalizedFilePath.endsWith('.jsx') ||
        normalizedFilePath.endsWith('.mjs') ||
        normalizedFilePath.endsWith('.cjs')
          ? 'javascript'
          : 'typescript',
      providerId: this.id,
      providerVersion: this.version,
      isTestFile,
      symbols,
      imports,
      exports,
      calls: dedupedCalls,
      references: dedupedRefs,
      testCases,
      unresolved,
      unsupportedSyntax,
    };
  }

  private resolveModuleSpecifier(
    specifier: string,
    containingFile: string,
    ctx: LanguageProviderContext,
    _location: SourceLocation,
    resolutionMode: 'import' | 'require' = 'import',
  ): ModuleResolutionOutcome {
    if (specifier.startsWith('node:')) {
      return {
        resolutionStatus: 'unresolved',
        reason: 'external_package',
        detail: `Node.js built-in module "${specifier}" is external to workspace source.`,
      };
    }

    // 1. Workspace package match (e.g. @m31a/core or @m31a/core/foo)
    const workspaceResolution = this.resolveWorkspacePackage(
      specifier,
      ctx.workspacePackages,
      ctx.knownFiles,
      resolutionMode,
    );
    if (workspaceResolution) {
      return workspaceResolution;
    }

    // 2. Relative or tsconfig path-mapped resolution using TypeScript compiler host
    const isRelative =
      specifier.startsWith('./') ||
      specifier.startsWith('../') ||
      specifier === '.' ||
      specifier === '..';
    const matchingTsConfig = this.findNearestTsConfig(
      containingFile,
      ctx.tsconfigMappings,
    );

    const hasPathAlias = Boolean(
      matchingTsConfig?.paths &&
      Object.keys(matchingTsConfig.paths).some((alias) => {
        const prefix = alias.replace(/\*.*$/, '');
        return specifier.startsWith(prefix);
      }),
    );

    if (isRelative || hasPathAlias || specifier.startsWith('/')) {
      const host: tsType.ModuleResolutionHost = {
        fileExists: (fileName) => ctx.knownFiles.has(toPosix(fileName)),
        readFile: () => undefined,
        directoryExists: () => true,
        getCurrentDirectory: () => ctx.workspaceRoot,
      };

      const compilerOptions: tsType.CompilerOptions = {
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ESNext,
        allowJs: true,
        resolveJsonModule: true,
        ...(matchingTsConfig?.baseUrl
          ? {
              baseUrl: toPosix(
                path.resolve(
                  matchingTsConfig.tsconfigDir,
                  matchingTsConfig.baseUrl,
                ),
              ),
            }
          : matchingTsConfig?.paths
            ? { baseUrl: matchingTsConfig.tsconfigDir }
            : {}),
        ...(matchingTsConfig?.paths ? { paths: matchingTsConfig.paths } : {}),
      };

      const resolved = ts.resolveModuleName(
        specifier,
        containingFile,
        compilerOptions,
        host,
      );
      if (resolved.resolvedModule?.resolvedFileName) {
        const candidate = toPosix(resolved.resolvedModule.resolvedFileName);
        if (ctx.knownFiles.has(candidate)) {
          return {
            resolvedFilePath: candidate,
            resolutionStatus: 'statically_resolved',
          };
        }
      }

      // Fallback direct probe for TS/JS files with explicit or implicit extensions
      const baseResolved = toPosix(
        path.resolve(path.dirname(containingFile), specifier),
      );
      const probed = this.probeSourceFile(baseResolved, ctx.knownFiles);
      if (probed) {
        return {
          resolvedFilePath: probed,
          resolutionStatus: 'statically_resolved',
        };
      }

      return {
        resolutionStatus: 'unresolved',
        reason: 'missing_target',
        detail: `Workspace import "${specifier}" could not be resolved to an indexed file.`,
      };
    }

    return {
      resolutionStatus: 'unresolved',
      reason: 'external_package',
      detail: `External module "${specifier}" is outside the indexed workspace.`,
    };
  }

  private findNearestTsConfig(
    containingFile: string,
    mappings: readonly TsConfigPathMapping[],
  ): TsConfigPathMapping | undefined {
    let best: TsConfigPathMapping | undefined;
    for (const mapping of mappings) {
      const prefix = mapping.tsconfigDir.endsWith('/')
        ? mapping.tsconfigDir
        : `${mapping.tsconfigDir}/`;
      if (
        containingFile.startsWith(prefix) ||
        path.dirname(containingFile) === mapping.tsconfigDir
      ) {
        if (!best || mapping.tsconfigDir.length > best.tsconfigDir.length) {
          best = mapping;
        }
      }
    }
    return best;
  }

  private selectConditionalExportTargets(
    target: PackageExportTarget,
    resolutionMode: 'import' | 'require',
  ): string[] {
    if (typeof target === 'string') return [target];
    if (target === null) return [];
    if (Array.isArray(target))
      return target.flatMap((item) =>
        this.selectConditionalExportTargets(item, resolutionMode),
      );
    const activeConditions = new Set(['node', resolutionMode, 'default']);
    // Condition objects are ordered; the first matching branch wins.
    for (const [condition, nested] of Object.entries(target)) {
      if (condition === 'default' || activeConditions.has(condition))
        return this.selectConditionalExportTargets(nested, resolutionMode);
    }
    return [];
  }

  private substituteExportPattern(
    target: PackageExportTarget,
    capture: string,
  ): PackageExportTarget {
    if (typeof target === 'string') return target.replace(/\*/g, capture);
    if (target === null) return null;
    if (Array.isArray(target))
      return target.map((item) => this.substituteExportPattern(item, capture));
    const conditions: Record<string, PackageExportTarget> = {};
    for (const [condition, nested] of Object.entries(target))
      conditions[condition] = this.substituteExportPattern(nested, capture);
    return conditions;
  }

  private matchPackageExport(
    exportsMap: Record<string, PackageExportTarget>,
    requestedSubpath: string,
  ): { target: PackageExportTarget } | null {
    const exact = exportsMap[requestedSubpath];
    if (exact !== undefined) return { target: exact };
    const patterns = Object.keys(exportsMap)
      .filter((key) => key.includes('*'))
      .map((key) => {
        const wildcardAt = key.indexOf('*');
        return {
          key,
          prefix: key.slice(0, wildcardAt),
          suffix: key.slice(wildcardAt + 1),
        };
      })
      .filter(
        ({ prefix, suffix }) =>
          requestedSubpath.startsWith(prefix) &&
          requestedSubpath.endsWith(suffix) &&
          requestedSubpath.length >= prefix.length + suffix.length,
      )
      .sort(
        (left, right) =>
          right.prefix.length - left.prefix.length ||
          right.suffix.length - left.suffix.length ||
          right.key.length - left.key.length,
      );
    const match = patterns[0];
    if (!match) return null;
    const capture = requestedSubpath.slice(
      match.prefix.length,
      requestedSubpath.length - match.suffix.length,
    );
    return {
      target: this.substituteExportPattern(exportsMap[match.key], capture),
    };
  }

  private resolvePackageExportTargets(
    packageDir: string,
    targets: readonly string[],
    knownFiles: ReadonlySet<string>,
  ): { filePath: string; fromDistFallback: boolean } | null {
    const normalizedPackageDir = toPosix(path.resolve(packageDir));
    for (const target of targets) {
      // Export targets must be package-relative and must not escape the package.
      if (!target.startsWith('./')) {
        continue;
      }
      const candidate = toPosix(path.resolve(packageDir, target));
      const relative = path.posix.relative(normalizedPackageDir, candidate);
      if (
        relative === '..' ||
        relative.startsWith('../') ||
        path.posix.isAbsolute(relative)
      ) {
        continue;
      }

      const direct = this.probeSourceFile(candidate, knownFiles);
      if (direct) {
        return { filePath: direct, fromDistFallback: false };
      }

      // Keep the monorepo dist-to-src convention only when the export target
      // explicitly refers to a generated output directory.
      const normalizedTarget = target.replace(/^\.\//, '');
      if (/^(dist|build|out)\//.test(normalizedTarget)) {
        const sourceTarget = normalizedTarget.replace(
          /^(dist|build|out)\//,
          'src/',
        );
        const source = this.probeSourceFile(
          toPosix(path.resolve(packageDir, sourceTarget)),
          knownFiles,
        );
        if (source) {
          return { filePath: source, fromDistFallback: true };
        }
      }
    }
    return null;
  }

  private resolveWorkspacePackage(
    specifier: string,
    workspacePackages: ReadonlyMap<string, WorkspacePackageEntry>,
    knownFiles: ReadonlySet<string>,
    resolutionMode: 'import' | 'require',
  ): ModuleResolutionOutcome | null {
    for (const [pkgName, entry] of workspacePackages.entries()) {
      if (specifier === pkgName) {
        const hasExports = entry.exportsMap !== undefined;
        const rootExport = hasExports
          ? this.matchPackageExport(entry.exportsMap!, '.')
          : null;
        if (hasExports && !rootExport)
          return {
            resolutionStatus: 'unresolved',
            reason: 'missing_target',
            detail: `Workspace package "${pkgName}" does not export its root entry.`,
          };
        const targets = hasExports
          ? this.selectConditionalExportTargets(
              rootExport!.target,
              resolutionMode,
            )
          : [entry.mainEntry ?? 'src/index.ts'];
        const resolved = hasExports
          ? this.resolvePackageExportTargets(
              entry.packageDir,
              targets,
              knownFiles,
            )
          : targets
              .map((target) =>
                this.resolvePackageEntry(entry.packageDir, target, knownFiles),
              )
              .find((item) => item !== null);
        if (resolved)
          return {
            resolvedFilePath: resolved.filePath,
            resolutionStatus: resolved.fromDistFallback
              ? 'partially_resolved'
              : 'statically_resolved',
          };
        return {
          resolutionStatus: 'unresolved',
          reason: 'missing_target',
          detail: `Workspace package "${pkgName}" root export could not be resolved for the "${resolutionMode}" condition.`,
        };
      }
      if (specifier.startsWith(`${pkgName}/`)) {
        const requestedSubpath = './' + specifier.slice(pkgName.length + 1);
        const hasExports = entry.exportsMap !== undefined;
        const matchedExport = hasExports
          ? this.matchPackageExport(entry.exportsMap!, requestedSubpath)
          : null;
        if (hasExports && !matchedExport)
          return {
            resolutionStatus: 'unresolved',
            reason: 'missing_target',
            detail: `Workspace package "${pkgName}" does not export subpath "${requestedSubpath}".`,
          };
        const targets = hasExports
          ? this.selectConditionalExportTargets(
              matchedExport!.target,
              resolutionMode,
            )
          : [requestedSubpath];
        const resolved = hasExports
          ? this.resolvePackageExportTargets(
              entry.packageDir,
              targets,
              knownFiles,
            )
          : targets
              .map((target) =>
                this.resolvePackageEntry(entry.packageDir, target, knownFiles),
              )
              .find((item) => item !== null);
        if (resolved)
          return {
            resolvedFilePath: resolved.filePath,
            resolutionStatus: resolved.fromDistFallback
              ? 'partially_resolved'
              : 'statically_resolved',
          };
        return {
          resolutionStatus: 'unresolved',
          reason: 'missing_target',
          detail: `Workspace subpath "${requestedSubpath}" in "${pkgName}" could not be resolved for the "${resolutionMode}" condition.`,
        };
      }
    }
    return null;
  }
  private resolvePackageEntry(
    packageDir: string,
    entryTarget: string,
    knownFiles: ReadonlySet<string>,
  ): { filePath: string; fromDistFallback: boolean } | null {
    const direct = toPosix(path.resolve(packageDir, entryTarget));
    const directProbed = this.probeSourceFile(direct, knownFiles);
    if (directProbed) {
      return { filePath: directProbed, fromDistFallback: false };
    }

    // Common monorepo convention: package.json points to dist/index.js while source lives in src/index.ts
    const normalizedTarget = entryTarget.replace(/^\.\//, '');
    if (/^(dist|build|out)\//.test(normalizedTarget)) {
      const srcCandidate = normalizedTarget.replace(
        /^(dist|build|out)\//,
        'src/',
      );
      const probedSrc = this.probeSourceFile(
        toPosix(path.resolve(packageDir, srcCandidate)),
        knownFiles,
      );
      if (probedSrc) {
        return { filePath: probedSrc, fromDistFallback: true };
      }
    }

    const srcFallback = this.probeSourceFile(
      toPosix(path.resolve(packageDir, 'src/index')),
      knownFiles,
    );
    if (srcFallback) {
      return { filePath: srcFallback, fromDistFallback: true };
    }

    return null;
  }

  private probeSourceFile(
    basePath: string,
    knownFiles: ReadonlySet<string>,
  ): string | null {
    if (knownFiles.has(basePath)) {
      return basePath;
    }

    const strippedJs = basePath.replace(/\.(mjs|cjs|jsx|js)$/i, '');
    if (strippedJs !== basePath) {
      for (const ext of SOURCE_PROBE_EXTENSIONS) {
        const candidate = `${strippedJs}${ext}`;
        if (knownFiles.has(candidate)) {
          return candidate;
        }
      }
    }

    for (const ext of SOURCE_PROBE_EXTENSIONS) {
      const candidate = `${basePath}${ext}`;
      if (knownFiles.has(candidate)) {
        return candidate;
      }
    }

    for (const ext of SOURCE_PROBE_EXTENSIONS) {
      const candidate = `${basePath}/index${ext}`;
      if (knownFiles.has(candidate)) {
        return candidate;
      }
    }

    return null;
  }
}
