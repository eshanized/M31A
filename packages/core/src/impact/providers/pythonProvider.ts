/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as path from 'node:path';
import type {
  ExtractedCall,
  ExtractedImport,
  ImportedSymbolBinding,
  ExtractedReference,
  ExtractedSymbol,
  ExtractedTestCase,
  ParsedFileFacts,
  SourceLocation,
  UnresolvedReference,
} from '../types.js';
import {
  isHeuristicTestFilePath,
  type LanguageProvider,
  type LanguageProviderContext,
} from './provider.js';

function splitAsClause(item: string): [string, string | undefined] {
  const trimmed = item.trim();
  let pos = 0;
  while (pos < trimmed.length) {
    let wsStart = pos;
    while (wsStart < trimmed.length && !/\s/.test(trimmed[wsStart])) {
      wsStart++;
    }
    if (wsStart === trimmed.length) {
      break;
    }
    let wsEnd = wsStart;
    while (wsEnd < trimmed.length && /\s/.test(trimmed[wsEnd])) {
      wsEnd++;
    }
    if (
      trimmed.startsWith('as', wsEnd) &&
      wsEnd + 2 < trimmed.length &&
      /\s/.test(trimmed[wsEnd + 2])
    ) {
      let afterEnd = wsEnd + 2;
      while (afterEnd < trimmed.length && /\s/.test(trimmed[afterEnd])) {
        afterEnd++;
      }
      return [trimmed.slice(0, wsStart), trimmed.slice(afterEnd)];
    }
    pos = wsEnd;
  }
  return [trimmed, undefined];
}

const PYTHON_EXTENSIONS = ['.py', '.pyi'] as const;

const PYTHON_KEYWORDS = new Set([
  'False',
  'None',
  'True',
  'and',
  'as',
  'assert',
  'async',
  'await',
  'break',
  'class',
  'continue',
  'def',
  'del',
  'elif',
  'else',
  'except',
  'finally',
  'for',
  'from',
  'global',
  'if',
  'import',
  'in',
  'is',
  'lambda',
  'nonlocal',
  'not',
  'or',
  'pass',
  'raise',
  'return',
  'try',
  'while',
  'with',
  'yield',
  'print',
  'len',
  'range',
  'str',
  'int',
  'float',
  'bool',
  'list',
  'dict',
  'set',
  'tuple',
  'isinstance',
  'super',
]);

function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

function makeLineLoc(
  filePath: string,
  lineNumber: number,
  lineText: string,
): SourceLocation {
  return {
    filePath,
    startLine: lineNumber,
    startColumn: 1,
    endLine: lineNumber,
    endColumn: Math.max(1, lineText.length + 1),
  };
}

/**
 * Indentation- and lexical-structure provider for Python (.py / .pyi).
 * Clearly tags relationships with provenance `'python-lexical'` and never claims
 * full type-checked semantic coverage for dynamic Python constructs.
 */
export class PythonLanguageProvider implements LanguageProvider {
  readonly id = 'python-lexical';
  readonly version = '1.3.0';
  readonly language = 'python';
  readonly supportedExtensions = PYTHON_EXTENSIONS;

  canHandle(filePath: string): boolean {
    const ext = path.extname(filePath).toLowerCase();
    return (PYTHON_EXTENSIONS as readonly string[]).includes(ext);
  }

  parseFile(ctx: LanguageProviderContext): ParsedFileFacts {
    const normalizedFilePath = toPosix(ctx.filePath);
    const lines = ctx.content.split(/\r?\n/);

    const symbols: ExtractedSymbol[] = [];
    const imports: ExtractedImport[] = [];
    const calls: ExtractedCall[] = [];
    const references: ExtractedReference[] = [];
    const testCases: ExtractedTestCase[] = [];
    const unresolved: UnresolvedReference[] = [];

    const scopeStack: Array<{
      indent: number;
      name: string;
      kind: 'class' | 'function';
    }> = [];

    let inTripleQuote: string | null = null;
    let pendingFromImport: {
      moduleSpec: string;
      startLine: number;
      buffer: string;
    } | null = null;

    const recordResolvedImport = (
      moduleSpec: string,
      importedNames: string[],
      lineNo: number,
      rawLine: string,
      importedBindings?: ImportedSymbolBinding[],
      namespaceAlias?: string,
      resolvedOverride?: string | null,
    ) => {
      const loc = makeLineLoc(normalizedFilePath, lineNo, rawLine);
      const resolved =
        resolvedOverride ??
        this.resolvePythonModule(moduleSpec, normalizedFilePath, ctx);
      imports.push({
        specifier: moduleSpec,
        importedNames,
        importedBindings,
        namespaceAlias,
        isTypeOnly: false,
        isDynamic: false,
        isSideEffectOnly: importedNames.length === 0,
        location: loc,
        resolvedFilePath: resolved ?? undefined,
        resolutionStatus: resolved ? 'statically_resolved' : 'unresolved',
        provenance: 'python-lexical',
      });
      if (!resolved) {
        unresolved.push({
          sourceFile: normalizedFilePath,
          specifierOrName: moduleSpec,
          reason: moduleSpec.startsWith('.')
            ? 'missing_target'
            : 'external_package',
          location: loc,
          detail: moduleSpec.startsWith('.')
            ? 'Relative Python import "' +
              moduleSpec +
              '" could not be matched to an indexed file.'
            : 'Python module "' +
              moduleSpec +
              '" could not be matched to a workspace file (likely external or stdlib).',
        });
      }
    };

    const recordImport = (
      moduleSpec: string,
      importedNames: string[],
      lineNo: number,
      rawLine: string,
      importedBindings?: ImportedSymbolBinding[],
      namespaceAlias?: string,
    ) => {
      // `from package import name` may refer to an indexed submodule. Only
      // prefer that interpretation when the package initializer is indexed;
      // otherwise preserve named-export handling for ordinary modules.
      const importedPackagePath = this.resolvePythonModule(
        moduleSpec,
        normalizedFilePath,
        ctx,
      );
      if (
        importedBindings?.length &&
        !importedNames.includes('*') &&
        importedPackagePath !== null &&
        /\/__init__\.pyi?$/.test(importedPackagePath)
      ) {
        for (const binding of importedBindings) {
          const submoduleSpecifier = /^\.+$/.test(moduleSpec)
            ? moduleSpec + binding.importedName
            : `${moduleSpec}.${binding.importedName}`;
          const submodulePath = this.resolvePythonModule(
            submoduleSpecifier,
            normalizedFilePath,
            ctx,
          );
          if (submodulePath) {
            recordResolvedImport(
              submoduleSpecifier,
              ['*'],
              lineNo,
              rawLine,
              [{ importedName: '*', localName: binding.localName }],
              binding.localName,
              submodulePath,
            );
          } else {
            recordResolvedImport(
              moduleSpec,
              [binding.importedName],
              lineNo,
              rawLine,
              [binding],
            );
          }
        }
        return;
      }
      recordResolvedImport(
        moduleSpec,
        importedNames,
        lineNo,
        rawLine,
        importedBindings,
        namespaceAlias,
      );
    };

    for (let idx = 0; idx < lines.length; idx++) {
      const lineNo = idx + 1;
      const rawLine = lines[idx];

      // Track triple-quoted string blocks so embedded snippets aren't misparsed
      const tripleMatch = rawLine.match(/("""|''')/);
      if (inTripleQuote) {
        if (rawLine.includes(inTripleQuote)) {
          inTripleQuote = null;
        }
        continue;
      }
      if (tripleMatch) {
        const quote = tripleMatch[1];
        const firstIdx = rawLine.indexOf(quote);
        const secondIdx = rawLine.indexOf(quote, firstIdx + 3);
        if (secondIdx === -1) {
          inTripleQuote = quote;
          continue;
        }
      }

      const commentStripped = rawLine.replace(/#.*$/, '');
      const trimmed = commentStripped.trim();
      if (!trimmed) {
        continue;
      }

      // Handle multi-line `from x import (\n a, b\n)`
      if (pendingFromImport) {
        pendingFromImport.buffer += ` ${trimmed}`;
        if (trimmed.includes(')')) {
          const inner = pendingFromImport.buffer.replace(/[()]/g, '');
          const bindings = inner
            .split(',')
            .map((item) => {
              const [importedName, localName] = splitAsClause(item);
              return {
                importedName: importedName?.trim() ?? '',
                localName: localName?.trim() || importedName?.trim() || '',
              };
            })
            .filter((binding) =>
              Boolean(binding.importedName && binding.localName),
            );
          recordImport(
            pendingFromImport.moduleSpec,
            bindings.map((binding) => binding.importedName),
            pendingFromImport.startLine,
            rawLine,
            bindings,
          );
          pendingFromImport = null;
        }
        continue;
      }

      const indentMatch = commentStripped.match(/^(\s*)/);
      const indent = indentMatch ? indentMatch[1].length : 0;

      while (
        scopeStack.length > 0 &&
        scopeStack[scopeStack.length - 1].indent >= indent
      ) {
        scopeStack.pop();
      }

      const currentClass = [...scopeStack]
        .reverse()
        .find((s) => s.kind === 'class')?.name;
      const currentCaller =
        scopeStack.length > 0
          ? scopeStack.map((s) => s.name).join('.')
          : undefined;

      // `from mod import a, b`
      const fromImportMatch = trimmed.match(
        /^from\s+(\.+[\w.]*|[\w.]+)\s+import\s+(.+)$/,
      );
      if (fromImportMatch) {
        const moduleSpec = fromImportMatch[1];
        const rhs = fromImportMatch[2].trim();
        if (rhs.startsWith('(') && !rhs.includes(')')) {
          pendingFromImport = {
            moduleSpec,
            startLine: lineNo,
            buffer: rhs,
          };
          continue;
        }
        const bindings = rhs
          .replace(/[()]/g, '')
          .split(',')
          .map((item) => {
            const [importedName, localName] = splitAsClause(item);
            return {
              importedName: importedName?.trim() ?? '',
              localName: localName?.trim() || importedName?.trim() || '',
            };
          })
          .filter((binding) =>
            Boolean(binding.importedName && binding.localName),
          );
        recordImport(
          moduleSpec,
          bindings.map((binding) => binding.importedName),
          lineNo,
          rawLine,
          bindings,
        );
        continue;
      }

      // `import pkg.mod, pkg2`
      const importMatch = trimmed.match(/^import\s+(.+)$/);
      if (importMatch) {
        const items = importMatch[1].split(',');
        for (const item of items) {
          const [moduleName, explicitAlias] = splitAsClause(item);
          const modName = moduleName?.trim();
          if (modName) {
            const localName =
              explicitAlias?.trim() || modName.split('.')[0] || modName;
            recordImport(
              modName,
              ['*'],
              lineNo,
              rawLine,
              [{ importedName: '*', localName }],
              localName,
            );
          }
        }
        continue;
      }

      // `class Name(Base):`
      const classMatch = trimmed.match(
        /^class\s+([A-Za-z_]\w*)(?:\(([^)]*)\))?\s*:/,
      );
      if (classMatch) {
        const className = classMatch[1];
        const bases = classMatch[2]
          ? classMatch[2]
              .split(',')
              .map((b) => b.trim())
              .filter(Boolean)
          : [];
        const loc = makeLineLoc(normalizedFilePath, lineNo, rawLine);
        symbols.push({
          name: className,
          qualifiedName: className,
          kind: 'class',
          exported: !className.startsWith('_'),
          isDefaultExport: false,
          location: loc,
        });
        for (const base of bases) {
          const baseIdent = base.split('.')[0];
          if (baseIdent && !PYTHON_KEYWORDS.has(baseIdent)) {
            references.push({
              symbolName: base.split('.').pop() ?? base,
              qualifier: base.includes('.') ? baseIdent : undefined,
              referrerSymbolName: className,
              isTypeReference: true,
              location: loc,
            });
          }
        }
        scopeStack.push({ indent, name: className, kind: 'class' });
        continue;
      }

      // `def foo(...)` / `async def foo(...)`
      const defMatch = trimmed.match(/^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/);
      if (defMatch) {
        const fnName = defMatch[1];
        const loc = makeLineLoc(normalizedFilePath, lineNo, rawLine);
        const qualifiedName = currentClass
          ? `${currentClass}.${fnName}`
          : fnName;
        symbols.push({
          name: fnName,
          qualifiedName,
          kind: currentClass ? 'method' : 'function',
          exported: !fnName.startsWith('_'),
          isDefaultExport: false,
          containerName: currentClass,
          location: loc,
        });
        if (fnName.startsWith('test_')) {
          testCases.push({
            name: qualifiedName,
            framework: 'pytest/unittest',
            location: loc,
            referencedIdentifiers: [],
          });
        }
        scopeStack.push({ indent, name: fnName, kind: 'function' });
        continue;
      }

      // Dynamic Python reflection / import detection
      if (
        /\b(?:importlib\.import_module|__import__|exec|eval|getattr)\s*\(/.test(
          trimmed,
        )
      ) {
        unresolved.push({
          sourceFile: normalizedFilePath,
          specifierOrName: trimmed.slice(0, 120),
          reason: /\b(?:importlib\.import_module|__import__)\s*\(/.test(trimmed)
            ? 'dynamic_import'
            : 'reflection_or_eval',
          location: makeLineLoc(normalizedFilePath, lineNo, rawLine),
          detail:
            'Dynamic Python import/reflection construct cannot be statically resolved.',
        });
      }

      // Extract calls in expressions (including chained calls like foo().bar()
      // and subscript calls like items[0].run()).
      const loc = makeLineLoc(normalizedFilePath, lineNo, rawLine);
      const callRegex =
        /(?:(?<![A-Za-z0-9_.])|(?<=[)\]]\.))([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*\(/g;
      let match: RegExpExecArray | null;
      while ((match = callRegex.exec(trimmed)) !== null) {
        const parts = match[1].split('.');
        const callee = parts[parts.length - 1];
        const qualifier = parts.length > 1 ? parts[0] : undefined;
        if (!PYTHON_KEYWORDS.has(callee)) {
          calls.push({
            calleeName: callee,
            qualifier,
            callerSymbolName: currentCaller,
            isDynamic: false,
            location: loc,
          });
          references.push({
            symbolName: qualifier ?? callee,
            qualifier,
            referrerSymbolName: currentCaller,
            isTypeReference: false,
            location: loc,
          });
          if (testCases.length > 0 && currentCaller?.includes('test_')) {
            const activeTest = testCases[testCases.length - 1];
            activeTest.referencedIdentifiers.push(callee);
          }
        }
      }
    }

    const exportsList = symbols
      .filter((s) => !s.containerName && s.exported)
      .map((s) => ({
        exportedName: s.name,
        localName: s.name,
        isReExport: false,
        isNamespaceReExport: false,
        isDefault: false,
        isTypeOnly: false,
        location: s.location,
        resolutionStatus: 'statically_resolved' as const,
        provenance: 'python-lexical' as const,
      }));

    const isTestFile =
      isHeuristicTestFilePath(ctx.relativePath) || testCases.length > 0;

    return {
      filePath: normalizedFilePath,
      workspaceRoot: ctx.workspaceRoot,
      relativePath: ctx.relativePath,
      contentHash: ctx.contentHash,
      language: 'python',
      providerId: this.id,
      providerVersion: this.version,
      isTestFile,
      symbols,
      imports,
      exports: exportsList,
      calls,
      references,
      testCases,
      unresolved,
      unsupportedSyntax: [],
    };
  }

  private resolvePythonModule(
    moduleSpec: string,
    containingFile: string,
    ctx: LanguageProviderContext,
  ): string | null {
    const dotMatch = moduleSpec.match(/^(\.+)(.*)$/);
    if (dotMatch) {
      const dots = dotMatch[1].length;
      const rest = dotMatch[2];
      let baseDir = path.dirname(containingFile);
      for (let i = 1; i < dots; i++) {
        baseDir = path.dirname(baseDir);
      }
      const relParts = rest ? rest.split('.').filter(Boolean) : [];
      const targetBase = toPosix(path.resolve(baseDir, ...relParts));
      return this.probePythonPath(targetBase, ctx.knownFiles);
    }

    const parts = moduleSpec.split('.').filter(Boolean);
    if (parts.length === 0) {
      return null;
    }

    // Probe relative to workspace root, src/, and current directory
    const searchBases = [
      ctx.workspaceRoot,
      toPosix(path.join(ctx.workspaceRoot, 'src')),
      path.dirname(containingFile),
    ];
    for (const base of searchBases) {
      const targetBase = toPosix(path.resolve(base, ...parts));
      const found = this.probePythonPath(targetBase, ctx.knownFiles);
      if (found) {
        return found;
      }
    }

    return null;
  }

  private probePythonPath(
    targetBase: string,
    knownFiles: ReadonlySet<string>,
  ): string | null {
    for (const ext of PYTHON_EXTENSIONS) {
      if (knownFiles.has(`${targetBase}${ext}`)) {
        return `${targetBase}${ext}`;
      }
    }
    for (const ext of PYTHON_EXTENSIONS) {
      if (knownFiles.has(`${targetBase}/__init__${ext}`)) {
        return `${targetBase}/__init__${ext}`;
      }
    }
    return null;
  }
}
