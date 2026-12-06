/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import {
  DiagnosticSeverity,
  type Diagnostic,
  type PublishDiagnosticsParams,
} from 'vscode-languageserver-protocol';
import type { WorkspaceContext } from '../utils/workspaceContext.js';
import { lspRangeToModelRange } from './positionUtils.js';
import type {
  LspDiagnosticSeverity,
  LspNormalizedDiagnostic,
  LspPositionEncoding,
  LspRelatedDiagnosticInfo,
} from './types.js';
import { pathToFileUri, sanitizeLspUri } from './uriUtils.js';

export interface StoredUriDiagnostics {
  uri: string;
  version?: number;
  diagnostics: Diagnostic[];
  receivedAtMs: number;
}

export function mapDiagnosticSeverity(
  severity: DiagnosticSeverity | undefined,
): LspDiagnosticSeverity {
  switch (severity) {
    case DiagnosticSeverity.Error:
      return 'error';
    case DiagnosticSeverity.Warning:
      return 'warning';
    case DiagnosticSeverity.Information:
      return 'information';
    case DiagnosticSeverity.Hint:
      return 'hint';
    default:
      return 'warning';
  }
}

/**
 * Tracks `textDocument/publishDiagnostics` notifications and normalizes both
 * push and pull diagnostics while preventing stale results from surfacing.
 */
export class LspDiagnosticsManager {
  private readonly publishedByUri = new Map<string, StoredUriDiagnostics>();
  private readonly docVersions = new Map<string, number>();
  private readonly docUpdatedAtMs = new Map<string, number>();
  private readonly diagnosticWaiters = new Map<string, Array<() => void>>();

  handlePublishDiagnostics(params: PublishDiagnosticsParams): void {
    const uri = params.uri;
    const currentVersion = this.docVersions.get(uri);

    // Drop stale diagnostics explicitly tagged with an older document version
    if (
      params.version !== undefined &&
      currentVersion !== undefined &&
      params.version < currentVersion
    ) {
      return;
    }

    this.publishedByUri.set(uri, {
      uri,
      version: params.version,
      diagnostics: [...params.diagnostics],
      receivedAtMs: Date.now(),
    });

    const waiters = this.diagnosticWaiters.get(uri);
    if (waiters) {
      this.diagnosticWaiters.delete(uri);
      for (const wake of waiters) {
        wake();
      }
    }
  }

  /**
   * Marks that a document was just opened or changed at `version`, clearing
   * stale diagnostics belonging to previous versions.
   */
  markDocumentUpdated(uri: string, version: number): void {
    this.docVersions.set(uri, version);
    this.docUpdatedAtMs.set(uri, Date.now());
    const existing = this.publishedByUri.get(uri);
    if (existing) {
      if (existing.version === undefined || existing.version < version) {
        this.publishedByUri.delete(uri);
      }
    }
  }

  /**
   * Waits briefly for `publishDiagnostics` after a fresh `didOpen`/`didChange`
   * when the server pushes diagnostics asynchronously.
   */
  async waitForRecentPublish(
    filePath: string,
    timeoutMs: number = 300,
    signal?: AbortSignal,
  ): Promise<void> {
    const uri = pathToFileUri(filePath);
    const existing = this.publishedByUri.get(uri);
    const currentVersion = this.docVersions.get(uri);
    const updatedAt = this.docUpdatedAtMs.get(uri) ?? 0;

    if (
      existing &&
      (existing.version === undefined ||
        currentVersion === undefined ||
        existing.version >= currentVersion) &&
      existing.receivedAtMs >= updatedAt
    ) {
      return;
    }

    if (signal?.aborted || timeoutMs <= 0) {
      return;
    }

    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', finish);
        const list = this.diagnosticWaiters.get(uri);
        if (list) {
          const idx = list.indexOf(finish);
          if (idx >= 0) list.splice(idx, 1);
          if (list.length === 0) {
            this.diagnosticWaiters.delete(uri);
          }
        }
        resolve();
      };

      const waiters = this.diagnosticWaiters.get(uri) ?? [];
      waiters.push(finish);
      this.diagnosticWaiters.set(uri, waiters);

      signal?.addEventListener('abort', finish, { once: true });
      const timer = setTimeout(finish, timeoutMs);
      timer.unref?.();
    });
  }

  getPublishedForFile(filePath: string): StoredUriDiagnostics | undefined {
    const uri = pathToFileUri(filePath);
    const entry = this.publishedByUri.get(uri);
    if (!entry) {
      return undefined;
    }
    const currentVersion = this.docVersions.get(uri);
    if (
      entry.version !== undefined &&
      currentVersion !== undefined &&
      entry.version < currentVersion
    ) {
      return undefined;
    }
    return entry;
  }

  getAllPublished(): StoredUriDiagnostics[] {
    const results: StoredUriDiagnostics[] = [];
    for (const entry of this.publishedByUri.values()) {
      const currentVersion = this.docVersions.get(entry.uri);
      if (
        entry.version !== undefined &&
        currentVersion !== undefined &&
        entry.version < currentVersion
      ) {
        continue;
      }
      results.push(entry);
    }
    return results;
  }

  normalizeDiagnosticsForUri(
    uri: string,
    rawDiagnostics: readonly Diagnostic[],
    documentVersion: number | undefined,
    workspaceContext: WorkspaceContext,
    positionEncoding: LspPositionEncoding,
    documentTextLookup: (targetUri: string) => string | undefined,
    pathAccessValidator?: (absolutePath: string) => string | null,
  ): {
    items: LspNormalizedDiagnostic[];
    redactedExternalCount: number;
  } {
    const sanitizedLocation = sanitizeLspUri(
      uri,
      workspaceContext,
      pathAccessValidator,
    );
    if (!sanitizedLocation) {
      return {
        items: [],
        redactedExternalCount: rawDiagnostics.length > 0 ? 1 : 0,
      };
    }

    const docText = documentTextLookup(sanitizedLocation.uri);
    let redactedExternalCount = 0;
    const items: LspNormalizedDiagnostic[] = [];

    for (const diag of rawDiagnostics) {
      const related: LspRelatedDiagnosticInfo[] = [];
      if (diag.relatedInformation) {
        for (const info of diag.relatedInformation) {
          const relLoc = sanitizeLspUri(
            info.location.uri,
            workspaceContext,
            pathAccessValidator,
          );
          if (!relLoc) {
            redactedExternalCount += 1;
            continue;
          }
          related.push({
            filePath: relLoc.filePath,
            relativePath: relLoc.relativePath,
            range: lspRangeToModelRange(
              info.location.range,
              positionEncoding,
              documentTextLookup(relLoc.uri),
            ),
            message: info.message,
          });
        }
      }

      const normalizedCode =
        typeof diag.code === 'string' || typeof diag.code === 'number'
          ? diag.code
          : undefined;

      const normalizedMessage =
        typeof diag.message === 'string' ? diag.message : diag.message.value;

      items.push({
        filePath: sanitizedLocation.filePath,
        relativePath: sanitizedLocation.relativePath,
        severity: mapDiagnosticSeverity(diag.severity),
        ...(normalizedCode !== undefined ? { code: normalizedCode } : {}),
        ...(diag.source ? { source: diag.source } : {}),
        message: normalizedMessage,
        range: lspRangeToModelRange(diag.range, positionEncoding, docText),
        ...(documentVersion !== undefined ? { documentVersion } : {}),
        ...(related.length > 0 ? { relatedInformation: related } : {}),
      });
    }

    return { items, redactedExternalCount };
  }

  clear(): void {
    this.publishedByUri.clear();
    this.docVersions.clear();
    this.docUpdatedAtMs.clear();
    for (const waiters of this.diagnosticWaiters.values()) {
      for (const wake of waiters) {
        wake();
      }
    }
    this.diagnosticWaiters.clear();
  }
}
