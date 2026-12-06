/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import {
  DidChangeTextDocumentNotification,
  DidCloseTextDocumentNotification,
  DidOpenTextDocumentNotification,
  DidSaveTextDocumentNotification,
  TextDocumentSyncKind,
  type ProtocolConnection,
  type TextDocumentSyncOptions,
} from 'vscode-languageserver-protocol/node';
import type { FileSystemService } from '../services/fileSystemService.js';
import { resolveLanguageId } from './config.js';
import { LspError } from './errors.js';
import { computeIncrementalTextChange } from './positionUtils.js';
import type { LspPositionEncoding, LspServerConfig } from './types.js';
import { pathToFileUri } from './uriUtils.js';

export const MAX_LSP_DOCUMENT_BYTES = 5 * 1024 * 1024;

export interface OpenDocumentState {
  uri: string;
  filePath: string;
  languageId: string;
  version: number;
  text: string;
  sha256: string;
  lastSyncedAtMs: number;
}

export interface DocumentSyncCapabilities {
  syncKind: TextDocumentSyncKind;
  openClose: boolean;
  includeTextOnSave: boolean;
  supportsSave: boolean;
}

export function resolveSyncCapabilities(
  syncCap: TextDocumentSyncOptions | TextDocumentSyncKind | undefined,
): DocumentSyncCapabilities {
  if (typeof syncCap === 'number') {
    return {
      syncKind: syncCap,
      openClose: syncCap !== TextDocumentSyncKind.None,
      includeTextOnSave: false,
      supportsSave: false,
    };
  }
  if (syncCap && typeof syncCap === 'object') {
    const saveObj =
      typeof syncCap.save === 'object' && syncCap.save !== null
        ? syncCap.save
        : undefined;
    return {
      syncKind: syncCap.change ?? TextDocumentSyncKind.Full,
      openClose: syncCap.openClose ?? true,
      includeTextOnSave: saveObj?.includeText ?? false,
      supportsSave: Boolean(syncCap.save),
    };
  }
  return {
    syncKind: TextDocumentSyncKind.Full,
    openClose: true,
    includeTextOnSave: false,
    supportsSave: false,
  };
}

function sha256Hex(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

/**
 * Manages LSP textDocument synchronization (`didOpen`, `didChange`, `didSave`, `didClose`)
 * for a single language server instance.
 */
export class LspDocumentManager {
  private readonly openDocs = new Map<string, OpenDocumentState>();
  private readonly syncLocks = new Map<string, Promise<OpenDocumentState>>();

  constructor(
    private readonly connection: ProtocolConnection,
    private readonly serverConfig: LspServerConfig,
    private readonly syncCapabilities: DocumentSyncCapabilities,
    private readonly positionEncoding: LspPositionEncoding,
    private readonly fileSystemService?: FileSystemService,
    private readonly onDocumentUpdated?: (uri: string, version: number) => void,
  ) {}

  getOpenDocument(uri: string): OpenDocumentState | undefined {
    return this.openDocs.get(uri);
  }

  getOpenDocumentByPath(filePath: string): OpenDocumentState | undefined {
    return this.openDocs.get(pathToFileUri(filePath));
  }

  getOpenDocumentCount(): number {
    return this.openDocs.size;
  }

  private async readCurrentFileText(filePath: string): Promise<string> {
    let stat;
    try {
      stat = await fs.stat(filePath);
    } catch (error) {
      throw new LspError(
        `Cannot access file "${filePath}": ${error instanceof Error ? error.message : String(error)}`,
        'INVALID_PARAMS',
        { serverId: this.serverConfig.id, cause: error },
      );
    }
    if (!stat.isFile()) {
      throw new LspError(
        `Path "${filePath}" is not a regular file.`,
        'INVALID_PARAMS',
        { serverId: this.serverConfig.id },
      );
    }
    if (stat.size > MAX_LSP_DOCUMENT_BYTES) {
      throw new LspError(
        `File "${filePath}" (${stat.size} bytes) exceeds maximum LSP document size (${MAX_LSP_DOCUMENT_BYTES} bytes).`,
        'INVALID_PARAMS',
        { serverId: this.serverConfig.id },
      );
    }
    if (this.fileSystemService) {
      return this.fileSystemService.readTextFile(filePath);
    }
    return fs.readFile(filePath, 'utf8');
  }

  /**
   * Ensures `filePath` is open in the language server and synchronized with
   * the latest file contents (including edits made by M31A tools or on disk).
   */
  async ensureDocumentSynced(
    filePath: string,
  ): Promise<{ state: OpenDocumentState; changed: boolean }> {
    const uri = pathToFileUri(filePath);
    let changed = false;

    const prevLock = this.syncLocks.get(uri);
    const runSync = async (): Promise<OpenDocumentState> => {
      if (prevLock) {
        try {
          await prevLock;
        } catch {
          // Proceed even if prior sync failed
        }
      }

      const currentText = await this.readCurrentFileText(filePath);
      const currentHash = sha256Hex(currentText);
      const existing = this.openDocs.get(uri);

      if (!existing) {
        const languageId = resolveLanguageId(filePath, this.serverConfig);
        const state: OpenDocumentState = {
          uri,
          filePath,
          languageId,
          version: 1,
          text: currentText,
          sha256: currentHash,
          lastSyncedAtMs: Date.now(),
        };
        this.openDocs.set(uri, state);
        changed = true;
        this.onDocumentUpdated?.(uri, state.version);

        if (this.syncCapabilities.openClose) {
          await this.connection.sendNotification(
            DidOpenTextDocumentNotification.type,
            {
              textDocument: {
                uri,
                languageId,
                version: state.version,
                text: currentText,
              },
            },
          );
        }
        return state;
      }

      if (existing.sha256 === currentHash && existing.text === currentText) {
        return existing;
      }

      const nextVersion = existing.version + 1;
      changed = true;
      this.onDocumentUpdated?.(uri, nextVersion);

      if (this.syncCapabilities.syncKind !== TextDocumentSyncKind.None) {
        const incremental =
          this.syncCapabilities.syncKind === TextDocumentSyncKind.Incremental
            ? computeIncrementalTextChange(
                existing.text,
                currentText,
                this.positionEncoding,
              )
            : null;

        const contentChanges = incremental
          ? [incremental]
          : [{ text: currentText }];

        await this.connection.sendNotification(
          DidChangeTextDocumentNotification.type,
          {
            textDocument: {
              uri,
              version: nextVersion,
            },
            contentChanges,
          },
        );
      }

      if (this.syncCapabilities.supportsSave) {
        await this.connection.sendNotification(
          DidSaveTextDocumentNotification.type,
          {
            textDocument: { uri },
            ...(this.syncCapabilities.includeTextOnSave
              ? { text: currentText }
              : {}),
          },
        );
      }

      const updated: OpenDocumentState = {
        ...existing,
        version: nextVersion,
        text: currentText,
        sha256: currentHash,
        lastSyncedAtMs: Date.now(),
      };
      this.openDocs.set(uri, updated);
      return updated;
    };

    const syncPromise = runSync();
    this.syncLocks.set(uri, syncPromise);
    try {
      const state = await syncPromise;
      return { state, changed };
    } finally {
      if (this.syncLocks.get(uri) === syncPromise) {
        this.syncLocks.delete(uri);
      }
    }
  }

  /**
   * Synchronizes an already-opened document if a file on disk was modified by M31A.
   */
  async syncIfOpen(filePath: string): Promise<boolean> {
    const uri = pathToFileUri(filePath);
    if (!this.openDocs.has(uri)) {
      return false;
    }
    const { changed } = await this.ensureDocumentSynced(filePath);
    return changed;
  }

  async closeDocument(filePath: string): Promise<void> {
    const uri = pathToFileUri(filePath);
    const existing = this.openDocs.get(uri);
    if (!existing) {
      return;
    }
    this.openDocs.delete(uri);
    if (this.syncCapabilities.openClose) {
      try {
        await this.connection.sendNotification(
          DidCloseTextDocumentNotification.type,
          {
            textDocument: { uri },
          },
        );
      } catch {
        // Ignore close notification failures during shutdown/crash
      }
    }
  }

  async closeAll(): Promise<void> {
    const docs = Array.from(this.openDocs.values());
    this.openDocs.clear();
    if (!this.syncCapabilities.openClose) {
      return;
    }
    await Promise.allSettled(
      docs.map((doc) =>
        this.connection.sendNotification(
          DidCloseTextDocumentNotification.type,
          {
            textDocument: { uri: doc.uri },
          },
        ),
      ),
    );
  }

  clearState(): void {
    this.openDocs.clear();
  }
}
