import * as path from 'node:path';
import * as vscode from 'vscode';
import { DiffManager } from './diff-manager.js';
import { IdeServer } from './ide-server.js';
import {
  detectHostIdeInfo,
  sanitizeOpenFiles,
  type IdeContextPayload,
  type OpenFileSnapshot,
} from './utils/connection.js';

let activeServer: IdeServer | undefined;

function getWorkspacePathString(): string {
  const folders = vscode.workspace.workspaceFolders ?? [];
  return folders.map((folder) => folder.uri.fsPath).join(path.delimiter);
}

class OpenFilesTracker {
  private readonly timestamps = new Map<string, number>();

  recordFocus(filePath: string): void {
    this.timestamps.set(filePath, Date.now());
  }

  remove(filePath: string): void {
    this.timestamps.delete(filePath);
  }

  buildContext(): IdeContextPayload {
    const activeEditor = vscode.window.activeTextEditor;
    const snapshots: OpenFileSnapshot[] = [];

    for (const doc of vscode.workspace.textDocuments) {
      if (doc.uri.scheme !== 'file' || doc.isUntitled) {
        continue;
      }
      const filePath = doc.uri.fsPath;
      const isActive =
        activeEditor !== undefined &&
        activeEditor.document.uri.toString() === doc.uri.toString();

      let timestamp = this.timestamps.get(filePath);
      if (timestamp === undefined) {
        timestamp = Date.now();
        this.timestamps.set(filePath, timestamp);
      }
      if (isActive) {
        timestamp = Math.max(timestamp, Date.now());
        this.timestamps.set(filePath, timestamp);
      }

      const snapshot: OpenFileSnapshot = {
        path: filePath,
        timestamp,
        isActive,
      };

      if (isActive && activeEditor) {
        const { selection } = activeEditor;
        snapshot.cursor = {
          line: selection.active.line + 1,
          character: selection.active.character + 1,
        };
        if (!selection.isEmpty) {
          snapshot.selectedText = doc.getText(selection);
        }
      }

      snapshots.push(snapshot);
    }

    return {
      workspaceState: {
        openFiles: sanitizeOpenFiles(snapshots),
        isTrusted: vscode.workspace.isTrusted,
      },
    };
  }
}

export async function activate(
  context: vscode.ExtensionContext,
): Promise<void> {
  const outputChannel = vscode.window.createOutputChannel('M31A Companion');
  context.subscriptions.push(outputChannel);

  const log = (message: string) => {
    outputChannel.appendLine(`[M31A Companion] ${message}`);
  };

  const serverRef: { current?: IdeServer } = {};

  const diffManager = new DiffManager({
    onAccepted: async (filePath, content) => {
      await serverRef.current?.notifyDiffAccepted(filePath, content);
    },
    onRejected: async (filePath) => {
      await serverRef.current?.notifyDiffRejected(filePath);
    },
  });
  context.subscriptions.push(diffManager);

  const workspacePath = getWorkspacePathString();
  const ideInfo = detectHostIdeInfo(vscode.env.appName);

  const server = new IdeServer({
    workspacePath,
    ideInfo,
    diffHandler: diffManager,
    workspaceToolsHandler: {
      async getDiagnostics(filePath?: string) {
        const formatSeverity = (
          severity: vscode.DiagnosticSeverity,
        ): string => {
          switch (severity) {
            case vscode.DiagnosticSeverity.Error:
              return 'error';
            case vscode.DiagnosticSeverity.Warning:
              return 'warning';
            case vscode.DiagnosticSeverity.Information:
              return 'info';
            default:
              return 'hint';
          }
        };
        if (filePath) {
          const uri = vscode.Uri.file(path.resolve(filePath));
          const diags = vscode.languages.getDiagnostics(uri);
          return diags.map((d) => ({
            filePath: uri.fsPath,
            line: d.range.start.line + 1,
            character: d.range.start.character + 1,
            severity: formatSeverity(d.severity),
            message: d.message,
            ...(d.source ? { source: d.source } : {}),
          }));
        }
        const all = vscode.languages.getDiagnostics();
        const out = [];
        for (const [uri, diags] of all) {
          for (const d of diags) {
            out.push({
              filePath: uri.fsPath,
              line: d.range.start.line + 1,
              character: d.range.start.character + 1,
              severity: formatSeverity(d.severity),
              message: d.message,
              ...(d.source ? { source: d.source } : {}),
            });
          }
        }
        return out;
      },
      async openFile(filePath: string, line?: number) {
        const doc = await vscode.workspace.openTextDocument(
          vscode.Uri.file(path.resolve(filePath)),
        );
        const selection =
          typeof line === 'number' && line >= 1
            ? {
                start: { line: line - 1, character: 0 },
                end: { line: line - 1, character: 0 },
              }
            : undefined;
        await vscode.window.showTextDocument(doc, {
          preview: false,
          ...(selection ? { selection } : {}),
        });
      },
    },
    log,
  });
  serverRef.current = server;
  activeServer = server;

  try {
    const port = await server.start();
    context.environmentVariableCollection.replace(
      'M31A_IDE_SERVER_PORT',
      String(port),
    );
    context.environmentVariableCollection.replace(
      'M31A_IDE_WORKSPACE_PATH',
      workspacePath,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(`Failed to start IDE companion server: ${message}`);
    void vscode.window.showErrorMessage(
      `M31A Companion failed to start: ${message}`,
    );
    return;
  }

  const tracker = new OpenFilesTracker();
  let selectionDebounceTimer: ReturnType<typeof setTimeout> | undefined;
  const publishContext = () => {
    if (selectionDebounceTimer) {
      clearTimeout(selectionDebounceTimer);
      selectionDebounceTimer = undefined;
    }
    void server?.broadcastContextUpdate(tracker.buildContext());
  };
  const publishContextDebounced = () => {
    if (selectionDebounceTimer) {
      clearTimeout(selectionDebounceTimer);
    }
    selectionDebounceTimer = setTimeout(() => {
      selectionDebounceTimer = undefined;
      void server?.broadcastContextUpdate(tracker.buildContext());
    }, 150);
  };

  if (vscode.window.activeTextEditor?.document.uri.scheme === 'file') {
    tracker.recordFocus(vscode.window.activeTextEditor.document.uri.fsPath);
  }
  publishContext();

  const statusBarItem = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    100,
  );
  statusBarItem.text = '$(sparkle) M31A';
  statusBarItem.tooltip = `M31A Companion running on port ${server.getPort()}`;
  statusBarItem.command = 'm31a.showStatus';
  statusBarItem.show();
  context.subscriptions.push(statusBarItem);

  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (editor?.document.uri.scheme === 'file') {
        tracker.recordFocus(editor.document.uri.fsPath);
      }
      publishContext();
    }),
    vscode.window.onDidChangeTextEditorSelection(() => {
      publishContextDebounced();
    }),
    vscode.workspace.onDidOpenTextDocument((doc) => {
      if (doc.uri.scheme === 'file') {
        tracker.recordFocus(doc.uri.fsPath);
        publishContext();
      }
    }),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      if (doc.uri.scheme === 'file') {
        tracker.remove(doc.uri.fsPath);
        publishContext();
      }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      const nextWorkspacePath = getWorkspacePathString();
      server?.updateWorkspacePath(nextWorkspacePath);
      context.environmentVariableCollection.replace(
        'M31A_IDE_WORKSPACE_PATH',
        nextWorkspacePath,
      );
      publishContext();
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      publishContext();
    }),
    vscode.commands.registerCommand('m31a.runInTerminal', () => {
      const terminal = vscode.window.createTerminal('M31A');
      terminal.show(false);
      terminal.sendText('m31a', true);
    }),
    vscode.commands.registerCommand('m31a.showStatus', () => {
      const currentPort = server?.getPort() ?? 0;
      const currentWorkspace = server?.getWorkspacePath() || '(none)';
      void vscode.window.showInformationMessage(
        `M31A Companion active on 127.0.0.1:${currentPort} (workspace: ${currentWorkspace})`,
      );
    }),
    vscode.commands.registerCommand('m31a.diff.accept', (uri?: unknown) => {
      const targetUri = isVscodeUri(uri) ? uri : undefined;
      return diffManager.acceptDiff(targetUri);
    }),
    vscode.commands.registerCommand('m31a.diff.cancel', (uri?: unknown) => {
      const targetUri = isVscodeUri(uri) ? uri : undefined;
      return diffManager.cancelDiff(targetUri);
    }),
    {
      dispose: () => {
        if (selectionDebounceTimer) {
          clearTimeout(selectionDebounceTimer);
          selectionDebounceTimer = undefined;
        }
        void server?.stop();
        if (activeServer === server) {
          activeServer = undefined;
        }
      },
    },
  );
}

export async function deactivate(): Promise<void> {
  if (activeServer) {
    const server = activeServer;
    activeServer = undefined;
    await server.stop();
  }
}

function isVscodeUri(value: unknown): value is vscode.Uri {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as { scheme?: unknown; fsPath?: unknown };
  return (
    typeof candidate.scheme === 'string' && typeof candidate.fsPath === 'string'
  );
}
