import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { DiffToolHandler } from './ide-server.js';

export const DIFF_VIEW_SCHEME = 'm31a-diff';

interface ActiveDiff {
  filePath: string;
  leftUri: vscode.Uri;
  rightUri: vscode.Uri;
  newContent: string;
}

export interface DiffDecisionCallbacks {
  onAccepted: (filePath: string, content: string) => void | Promise<void>;
  onRejected: (filePath: string) => void | Promise<void>;
}

export class DiffManager
  implements
    vscode.TextDocumentContentProvider,
    DiffToolHandler,
    vscode.Disposable
{
  private readonly didChangeEmitter = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.didChangeEmitter.event;

  private readonly activeDiffsByPath = new Map<string, ActiveDiff>();
  private readonly activeDiffPathByUri = new Map<string, string>();
  private readonly suppressedCloses = new Set<string>();
  private readonly disposables: vscode.Disposable[] = [];
  private sequence = 0;

  constructor(private readonly callbacks: DiffDecisionCallbacks) {
    this.disposables.push(
      vscode.workspace.registerTextDocumentContentProvider(
        DIFF_VIEW_SCHEME,
        this,
      ),
      vscode.window.tabGroups.onDidChangeTabs((event) => {
        for (const tab of event.closed) {
          this.handleClosedTab(tab);
        }
      }),
    );
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    const params = new URLSearchParams(uri.query);
    if (params.get('empty') === '1') {
      return '';
    }
    const filePath = this.activeDiffPathByUri.get(uri.toString());
    if (!filePath) {
      return '';
    }
    return this.activeDiffsByPath.get(filePath)?.newContent ?? '';
  }

  async openDiff(filePath: string, newContent: string): Promise<void> {
    const resolvedPath = path.resolve(filePath);
    if (this.activeDiffsByPath.has(resolvedPath)) {
      await this.closeDiff(resolvedPath, true);
    }

    const leftUri = fs.existsSync(resolvedPath)
      ? vscode.Uri.file(resolvedPath)
      : vscode.Uri.from({
          scheme: DIFF_VIEW_SCHEME,
          path: resolvedPath,
          query: 'empty=1',
        });

    this.sequence += 1;
    const rightUri = vscode.Uri.from({
      scheme: DIFF_VIEW_SCHEME,
      path: resolvedPath,
      query: `modified=1&seq=${this.sequence}`,
    });

    const activeDiff: ActiveDiff = {
      filePath: resolvedPath,
      leftUri,
      rightUri,
      newContent,
    };

    this.activeDiffsByPath.set(resolvedPath, activeDiff);
    this.activeDiffPathByUri.set(rightUri.toString(), resolvedPath);
    this.didChangeEmitter.fire(rightUri);

    const fileName = path.basename(resolvedPath);
    await vscode.commands.executeCommand(
      'vscode.diff',
      leftUri,
      rightUri,
      `${fileName} (M31A Proposed Edit)`,
    );
  }

  async closeDiff(
    filePath: string,
    suppressNotification = false,
  ): Promise<string | undefined> {
    const resolvedPath = path.resolve(filePath);
    const activeDiff = this.activeDiffsByPath.get(resolvedPath);
    if (!activeDiff) {
      return undefined;
    }

    const content = this.readCurrentDiffContent(activeDiff);
    this.suppressedCloses.add(resolvedPath);
    this.cleanupEntry(activeDiff);

    try {
      await this.closeTabForUri(activeDiff.rightUri);
    } finally {
      this.suppressedCloses.delete(resolvedPath);
    }

    if (!suppressNotification) {
      await this.callbacks.onRejected(resolvedPath);
    }

    return content;
  }

  async acceptDiff(uri?: vscode.Uri): Promise<void> {
    const activeDiff = this.resolveTargetDiff(uri);
    if (!activeDiff) {
      return;
    }

    const content = this.readCurrentDiffContent(activeDiff);
    this.suppressedCloses.add(activeDiff.filePath);
    this.cleanupEntry(activeDiff);

    try {
      await this.closeTabForUri(activeDiff.rightUri);
    } finally {
      this.suppressedCloses.delete(activeDiff.filePath);
    }

    await this.callbacks.onAccepted(activeDiff.filePath, content);
  }

  async cancelDiff(uri?: vscode.Uri): Promise<void> {
    const activeDiff = this.resolveTargetDiff(uri);
    if (!activeDiff) {
      return;
    }
    await this.closeDiff(activeDiff.filePath, false);
  }

  dispose(): void {
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    this.didChangeEmitter.dispose();
    this.activeDiffsByPath.clear();
    this.activeDiffPathByUri.clear();
    this.suppressedCloses.clear();
  }

  private resolveTargetDiff(uri?: vscode.Uri): ActiveDiff | undefined {
    if (uri) {
      const fromUri = this.activeDiffPathByUri.get(uri.toString());
      if (fromUri) {
        return this.activeDiffsByPath.get(fromUri);
      }
      const fromPath = this.activeDiffsByPath.get(path.resolve(uri.fsPath));
      if (fromPath) {
        return fromPath;
      }
    }

    const activeEditorUri = vscode.window.activeTextEditor?.document.uri;
    if (activeEditorUri) {
      const fromActive = this.activeDiffPathByUri.get(
        activeEditorUri.toString(),
      );
      if (fromActive) {
        return this.activeDiffsByPath.get(fromActive);
      }
    }

    if (this.activeDiffsByPath.size === 1) {
      return this.activeDiffsByPath.values().next().value;
    }

    return undefined;
  }

  private readCurrentDiffContent(activeDiff: ActiveDiff): string {
    const openDoc = vscode.workspace.textDocuments.find(
      (doc) => doc.uri.toString() === activeDiff.rightUri.toString(),
    );
    return openDoc ? openDoc.getText() : activeDiff.newContent;
  }

  private cleanupEntry(activeDiff: ActiveDiff): void {
    this.activeDiffsByPath.delete(activeDiff.filePath);
    this.activeDiffPathByUri.delete(activeDiff.rightUri.toString());
  }

  private async closeTabForUri(rightUri: vscode.Uri): Promise<void> {
    const targetUriString = rightUri.toString();
    const matchingTabs: vscode.Tab[] = [];
    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) {
        if (this.tabMatchesUri(tab, targetUriString)) {
          matchingTabs.push(tab);
        }
      }
    }
    if (matchingTabs.length > 0) {
      await vscode.window.tabGroups.close(matchingTabs, true);
    }
  }

  private handleClosedTab(tab: vscode.Tab): void {
    const input = tab.input;
    if (!isTabDiffInput(input)) {
      return;
    }
    const modifiedUri = input.modified.toString();
    const filePath = this.activeDiffPathByUri.get(modifiedUri);
    if (!filePath || this.suppressedCloses.has(filePath)) {
      return;
    }
    const activeDiff = this.activeDiffsByPath.get(filePath);
    if (!activeDiff) {
      return;
    }
    this.cleanupEntry(activeDiff);
    void this.callbacks.onRejected(filePath);
  }

  private tabMatchesUri(tab: vscode.Tab, targetUriString: string): boolean {
    const input = tab.input;
    return (
      isTabDiffInput(input) && input.modified.toString() === targetUriString
    );
  }
}

function isTabDiffInput(input: unknown): input is vscode.TabInputTextDiff {
  if (typeof input !== 'object' || input === null) {
    return false;
  }
  const candidate = input as { modified?: unknown; original?: unknown };
  return (
    typeof candidate.modified === 'object' &&
    candidate.modified !== null &&
    'toString' in candidate.modified &&
    typeof candidate.original === 'object' &&
    candidate.original !== null
  );
}
