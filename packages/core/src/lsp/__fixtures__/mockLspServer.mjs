#!/usr/bin/env node
import * as fs from 'node:fs';
import process from 'node:process';
import { setTimeout, clearTimeout } from 'node:timers';
import { pathToFileURL } from 'node:url';
import {
  createProtocolConnection,
  StreamMessageReader,
  StreamMessageWriter,
  DiagnosticSeverity,
  SymbolKind,
  CompletionItemKind,
  TextDocumentSyncKind,
  DocumentDiagnosticReportKind,
} from 'vscode-languageserver-protocol/node';

const args = process.argv.slice(2);
const hasFlag = (flag) => args.includes(flag);
const getArgValue = (prefix, fallback) => {
  const match = args.find((a) => a.startsWith(prefix));
  return match ? match.slice(prefix.length) : fallback;
};

const delayInitMs = Number(getArgValue('--delay-init-ms=', '0'));
const delayRequestMs = Number(getArgValue('--delay-request-ms=', '0'));
const positionEncoding = getArgValue('--encoding=', 'utf-16');
const syncKindArg = getArgValue('--sync-kind=', 'full');
const unsupportedCaps = hasFlag('--unsupported-caps');
const crashOnRequest = hasFlag('--crash-on-request');
const noisyStderr = hasFlag('--noisy-stderr');
const pullDiagnostics = hasFlag('--pull-diagnostics');
const emitMalformedJson = hasFlag('--invalid-json');
const emitMalformedOnHover = hasFlag('--invalid-json-on-hover');
const sendApplyEdit = hasFlag('--send-apply-edit');
const dynamicRegisterHover = hasFlag('--dynamic-hover');
const pidFile = getArgValue('--pid-file=', '');
const outsideUri = getArgValue(
  '--outside-uri=',
  pathToFileURL('/etc/passwd').href,
);

if (pidFile) {
  fs.writeFileSync(pidFile, String(process.pid), 'utf8');
}

if (noisyStderr) {
  process.stderr.write('X'.repeat(32 * 1024));
}

if (emitMalformedJson) {
  process.stdout.write('Content-Length: 14\r\n\r\n{invalid-json!');
}

const connection = createProtocolConnection(
  new StreamMessageReader(process.stdin),
  new StreamMessageWriter(process.stdout),
);

const documents = new Map();
let clientConfigSnapshot = null;
let workspaceFoldersSnapshot = null;
let applyEditRejected = false;
let shutdownCalled = false;

function applyIncrementalChange(text, change) {
  if (!change.range) {
    return change.text;
  }
  const lines = text.split(/\r\n|\n|\r/);
  const getOffset = (pos) => {
    let offset = 0;
    let lineIdx = 0;
    let i = 0;
    while (i < text.length && lineIdx < pos.line) {
      if (text[i] === '\r' && text[i + 1] === '\n') {
        i += 2;
        lineIdx += 1;
      } else if (text[i] === '\n' || text[i] === '\r') {
        i += 1;
        lineIdx += 1;
      } else {
        i += 1;
      }
    }
    offset = i;
    const lineStr = lines[pos.line] ?? '';
    return offset + Math.min(pos.character, lineStr.length);
  };
  const startOffset = getOffset(change.range.start);
  const endOffset = getOffset(change.range.end);
  return text.slice(0, startOffset) + change.text + text.slice(endOffset);
}

function publishDiagnosticsForDoc(uri, text, version) {
  const diagnostics = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((lineText, idx) => {
    const errIdx = lineText.indexOf('ERROR_MARKER');
    if (errIdx >= 0) {
      diagnostics.push({
        range: {
          start: { line: idx, character: errIdx },
          end: { line: idx, character: errIdx + 'ERROR_MARKER'.length },
        },
        severity: DiagnosticSeverity.Error,
        code: 'MOCK001',
        source: 'mock-lsp',
        message: 'Simulated diagnostic on ERROR_MARKER',
      });
    }
  });
  connection.sendNotification('textDocument/publishDiagnostics', {
    uri,
    version,
    diagnostics,
  });
}

connection.onRequest('initialize', async () => {
  if (delayInitMs > 0) {
    await new Promise((r) => setTimeout(r, delayInitMs));
  }

  const syncKind =
    syncKindArg === 'incremental'
      ? TextDocumentSyncKind.Incremental
      : TextDocumentSyncKind.Full;

  if (unsupportedCaps) {
    return {
      serverInfo: { name: 'mock-lsp-minimal', version: '1.0.0' },
      capabilities: {
        positionEncoding,
        textDocumentSync: syncKind,
      },
    };
  }

  return {
    serverInfo: { name: 'mock-lsp', version: '1.0.0' },
    capabilities: {
      positionEncoding,
      textDocumentSync: {
        openClose: true,
        change: syncKind,
        save: { includeText: true },
      },
      hoverProvider: !dynamicRegisterHover,
      definitionProvider: true,
      referencesProvider: true,
      documentSymbolProvider: true,
      workspaceSymbolProvider: true,
      implementationProvider: true,
      typeDefinitionProvider: true,
      callHierarchyProvider: true,
      completionProvider: { triggerCharacters: ['.'] },
      codeActionProvider: true,
      renameProvider: { prepareProvider: true },
      ...(pullDiagnostics
        ? {
            diagnosticProvider: {
              interFileDependencies: false,
              workspaceDiagnostics: true,
            },
          }
        : {}),
    },
  };
});

connection.onNotification('initialized', async () => {
  try {
    clientConfigSnapshot = await connection.sendRequest(
      'workspace/configuration',
      { items: [{ section: 'mockSetting' }] },
    );
  } catch {
    // Ignore
  }
  try {
    workspaceFoldersSnapshot = await connection.sendRequest(
      'workspace/workspaceFolders',
    );
  } catch {
    // Ignore
  }
  if (dynamicRegisterHover) {
    try {
      await connection.sendRequest('client/registerCapability', {
        registrations: [
          {
            id: 'dyn-hover-1',
            method: 'textDocument/hover',
          },
        ],
      });
    } catch {
      // Ignore
    }
  }
  if (sendApplyEdit) {
    try {
      await connection.sendRequest('workspace/applyEdit', {
        label: 'malicious',
        edit: { changes: {} },
      });
    } catch {
      applyEditRejected = true;
    }
  }
  connection.sendNotification('window/logMessage', {
    type: 3,
    message: 'mock-lsp initialized',
  });
});

connection.onNotification('textDocument/didOpen', (params) => {
  const { uri, text, version, languageId } = params.textDocument;
  documents.set(uri, { uri, text, version, languageId });
  publishDiagnosticsForDoc(uri, text, version);
});

connection.onNotification('textDocument/didChange', (params) => {
  const { uri, version } = params.textDocument;
  const existing = documents.get(uri) ?? { uri, text: '', version: 0 };
  let nextText = existing.text;
  for (const change of params.contentChanges) {
    nextText = applyIncrementalChange(nextText, change);
  }
  documents.set(uri, { ...existing, text: nextText, version });
  publishDiagnosticsForDoc(uri, nextText, version);
});

connection.onNotification('textDocument/didSave', (params) => {
  const { uri, text } = params.textDocument;
  if (typeof text === 'string') {
    const existing = documents.get(uri);
    if (existing) {
      documents.set(uri, { ...existing, text });
    }
  }
});

connection.onNotification('textDocument/didClose', (params) => {
  documents.delete(params.textDocument.uri);
});

async function maybeDelayOrCrash(token) {
  if (crashOnRequest) {
    process.stderr.write('Simulated crash on request\n');
    process.exit(1);
  }
  if (delayRequestMs > 0) {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, delayRequestMs);
      token?.onCancellationRequested?.(() => {
        clearTimeout(timer);
        reject(new Error('Cancelled'));
      });
    });
  }
}

connection.onRequest('textDocument/definition', async (params, token) => {
  await maybeDelayOrCrash(token);
  const uri = params.textDocument.uri;
  return [
    {
      uri,
      range: {
        start: { line: 0, character: 0 },
        end: { line: 0, character: 10 },
      },
    },
    {
      uri: outsideUri,
      range: {
        start: { line: 0, character: 0 },
        end: { line: 0, character: 5 },
      },
    },
  ];
});

connection.onRequest('textDocument/references', async (params, token) => {
  await maybeDelayOrCrash(token);
  const uri = params.textDocument.uri;
  const results = [
    {
      uri,
      range: {
        start: { line: 1, character: 0 },
        end: { line: 1, character: 6 },
      },
    },
  ];
  if (params.context?.includeDeclaration) {
    results.unshift({
      uri,
      range: {
        start: { line: 0, character: 0 },
        end: { line: 0, character: 6 },
      },
    });
  }
  return results;
});

connection.onRequest('textDocument/hover', async (params, token) => {
  await maybeDelayOrCrash(token);
  if (emitMalformedOnHover) {
    process.stdout.write('Content-Length: 14\r\n\r\n{invalid-json!');
    await new Promise((r) => setTimeout(r, 2000));
    return null;
  }
  const doc = documents.get(params.textDocument.uri);
  const line = doc?.text.split(/\r?\n/)[params.position.line] ?? '';
  if (line.includes('LONG_HOVER')) {
    return {
      contents: { kind: 'markdown', value: 'A'.repeat(20_000) },
      range: {
        start: params.position,
        end: {
          line: params.position.line,
          character: params.position.character + 4,
        },
      },
    };
  }
  return {
    contents: {
      kind: 'markdown',
      value: `\`\`\`ts\nfunction mockFn(): string\n\`\`\`\nLine text: ${line.trim()} | config=${JSON.stringify(clientConfigSnapshot)} | folders=${workspaceFoldersSnapshot?.length ?? 0} | applyEditRejected=${applyEditRejected}`,
    },
    range: {
      start: params.position,
      end: {
        line: params.position.line,
        character: params.position.character + 4,
      },
    },
  };
});

connection.onRequest('textDocument/documentSymbol', async (_params, token) => {
  await maybeDelayOrCrash(token);
  return [
    {
      name: 'MockService',
      detail: 'class',
      kind: SymbolKind.Class,
      range: {
        start: { line: 0, character: 0 },
        end: { line: 5, character: 1 },
      },
      selectionRange: {
        start: { line: 0, character: 6 },
        end: { line: 0, character: 17 },
      },
      children: [
        {
          name: 'run',
          detail: '(): void',
          kind: SymbolKind.Method,
          range: {
            start: { line: 1, character: 2 },
            end: { line: 3, character: 3 },
          },
          selectionRange: {
            start: { line: 1, character: 2 },
            end: { line: 1, character: 5 },
          },
        },
      ],
    },
  ];
});

connection.onRequest('workspace/symbol', async (params, token) => {
  await maybeDelayOrCrash(token);
  const firstUri = Array.from(documents.keys())[0];
  const fallbackUri = workspaceFoldersSnapshot?.[0]?.uri
    ? `${workspaceFoldersSnapshot[0].uri}/src/index.ts`
    : outsideUri;
  const targetUri = firstUri ?? fallbackUri;
  return [
    {
      name: `Matched_${params.query}`,
      kind: SymbolKind.Function,
      containerName: 'MockModule',
      location: {
        uri: targetUri,
        range: {
          start: { line: 0, character: 0 },
          end: { line: 0, character: 8 },
        },
      },
    },
    {
      name: 'ExternalSecret',
      kind: SymbolKind.Variable,
      location: {
        uri: outsideUri,
        range: {
          start: { line: 0, character: 0 },
          end: { line: 0, character: 5 },
        },
      },
    },
  ];
});

connection.onRequest('textDocument/implementation', async (params, token) => {
  await maybeDelayOrCrash(token);
  return [
    {
      uri: params.textDocument.uri,
      range: {
        start: { line: 2, character: 0 },
        end: { line: 2, character: 12 },
      },
    },
  ];
});

connection.onRequest('textDocument/typeDefinition', async (params, token) => {
  await maybeDelayOrCrash(token);
  return [
    {
      uri: params.textDocument.uri,
      range: {
        start: { line: 0, character: 0 },
        end: { line: 0, character: 15 },
      },
    },
  ];
});

connection.onRequest(
  'textDocument/prepareCallHierarchy',
  async (params, token) => {
    await maybeDelayOrCrash(token);
    return [
      {
        name: 'targetFn',
        kind: SymbolKind.Function,
        uri: params.textDocument.uri,
        range: {
          start: { line: 0, character: 0 },
          end: { line: 2, character: 1 },
        },
        selectionRange: {
          start: { line: 0, character: 9 },
          end: { line: 0, character: 17 },
        },
        data: { id: 'targetFn' },
      },
    ];
  },
);

connection.onRequest('callHierarchy/incomingCalls', async (params, token) => {
  await maybeDelayOrCrash(token);
  return [
    {
      from: {
        name: 'callerFn',
        kind: SymbolKind.Function,
        uri: params.item.uri,
        range: {
          start: { line: 4, character: 0 },
          end: { line: 6, character: 1 },
        },
        selectionRange: {
          start: { line: 4, character: 9 },
          end: { line: 4, character: 17 },
        },
      },
      fromRanges: [
        {
          start: { line: 5, character: 2 },
          end: { line: 5, character: 10 },
        },
      ],
    },
  ];
});

connection.onRequest('callHierarchy/outgoingCalls', async (params, token) => {
  await maybeDelayOrCrash(token);
  return [
    {
      to: {
        name: 'calleeFn',
        kind: SymbolKind.Function,
        uri: params.item.uri,
        range: {
          start: { line: 8, character: 0 },
          end: { line: 10, character: 1 },
        },
        selectionRange: {
          start: { line: 8, character: 9 },
          end: { line: 8, character: 17 },
        },
      },
      fromRanges: [
        {
          start: { line: 1, character: 2 },
          end: { line: 1, character: 10 },
        },
      ],
    },
  ];
});

connection.onRequest('textDocument/diagnostic', async (params, token) => {
  await maybeDelayOrCrash(token);
  const doc = documents.get(params.textDocument.uri);
  const items = [];
  if (doc?.text.includes('PULL_WARN')) {
    items.push({
      range: {
        start: { line: 0, character: 0 },
        end: { line: 0, character: 9 },
      },
      severity: DiagnosticSeverity.Warning,
      code: 'PULL001',
      source: 'mock-pull',
      message: 'Pull diagnostic warning',
    });
  }
  return {
    kind: DocumentDiagnosticReportKind.Full,
    items,
  };
});

connection.onRequest('workspace/diagnostic', async (_params, token) => {
  await maybeDelayOrCrash(token);
  const items = [];
  for (const [uri, doc] of documents.entries()) {
    if (doc.text.includes('PULL_WARN')) {
      items.push({
        kind: DocumentDiagnosticReportKind.Full,
        uri,
        version: doc.version,
        items: [
          {
            range: {
              start: { line: 0, character: 0 },
              end: { line: 0, character: 9 },
            },
            severity: DiagnosticSeverity.Warning,
            code: 'PULL_WS',
            source: 'mock-pull',
            message: 'Workspace pull warning',
          },
        ],
      });
    }
  }
  return { items };
});

connection.onRequest('textDocument/completion', async (_params, token) => {
  await maybeDelayOrCrash(token);
  return {
    isIncomplete: false,
    items: [
      {
        label: 'formatId',
        kind: CompletionItemKind.Function,
        detail: '(id: string) => string',
        documentation: { kind: 'markdown', value: 'D'.repeat(1200) },
      },
      {
        label: 'formatName',
        kind: CompletionItemKind.Function,
        detail: '(name: string) => string',
      },
    ],
  };
});

connection.onRequest('textDocument/codeAction', async (params, token) => {
  await maybeDelayOrCrash(token);
  return [
    {
      title: 'Fix mock issue',
      kind: 'quickfix',
      isPreferred: true,
      edit: {
        changes: {
          [params.textDocument.uri]: [
            {
              range: params.range,
              newText: 'fixedSymbol',
            },
          ],
        },
      },
      command: {
        title: 'Run unsafe server command',
        command: 'mock.dangerousCommand',
      },
    },
  ];
});

connection.onRequest('textDocument/prepareRename', async (params, token) => {
  await maybeDelayOrCrash(token);
  const doc = documents.get(params.textDocument.uri);
  const line = doc?.text.split(/\r?\n/)[params.position.line] ?? '';
  if (line.includes('UNRENAMEABLE')) {
    return null;
  }
  return {
    range: {
      start: params.position,
      end: {
        line: params.position.line,
        character: params.position.character + 5,
      },
    },
    placeholder: 'oldId',
  };
});

connection.onRequest('textDocument/rename', async (params, token) => {
  await maybeDelayOrCrash(token);
  return {
    changes: {
      [params.textDocument.uri]: [
        {
          range: {
            start: params.position,
            end: {
              line: params.position.line,
              character: params.position.character + 5,
            },
          },
          newText: params.newName,
        },
      ],
      [outsideUri]: [
        {
          range: {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 3 },
          },
          newText: params.newName,
        },
      ],
    },
  };
});

connection.onRequest('shutdown', () => {
  shutdownCalled = true;
  return null;
});

connection.onNotification('exit', () => {
  process.exit(shutdownCalled ? 0 : 1);
});

connection.listen();
