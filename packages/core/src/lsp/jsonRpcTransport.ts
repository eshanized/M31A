/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import {
  createProtocolConnection,
  StreamMessageReader,
  StreamMessageWriter,
  type Disposable,
  type Logger,
  type ProtocolConnection,
} from 'vscode-languageserver-protocol/node';
import { debugLogger } from '../utils/debugLogger.js';

export interface JsonRpcTransportOptions {
  readable: NodeJS.ReadableStream;
  writable: NodeJS.WritableStream;
  serverId: string;
  onError?: (error: Error) => void;
  onClose?: () => void;
}

/**
 * Framed Content-Length stdio JSON-RPC transport backed by `vscode-jsonrpc/node`
 * and `vscode-languageserver-protocol/node`.
 */
export class JsonRpcTransport {
  readonly connection: ProtocolConnection;
  private readonly reader: StreamMessageReader;
  private readonly writer: StreamMessageWriter;
  private readonly disposables: Disposable[] = [];
  private closed = false;

  constructor(options: JsonRpcTransportOptions) {
    this.reader = new StreamMessageReader(options.readable);
    this.writer = new StreamMessageWriter(options.writable);

    const logger: Logger = {
      error: (message: string) => {
        // Suppress expected write-after-end messages raised while tearing down
        // the transport after close/dispose has already started. Match both
        // the Node error code and message text since vscode-jsonrpc Logger
        // often receives only "write after end".
        if (
          this.closed &&
          (message.includes('ERR_STREAM_WRITE_AFTER_END') ||
            message.includes('write after end'))
        ) {
          debugLogger.debug(
            `[LSP:${options.serverId}] Ignoring post-close JSON-RPC error: ${message}`,
          );
          return;
        }
        debugLogger.warn(
          `[LSP:${options.serverId}] JSON-RPC error: ${message}`,
        );
      },
      warn: (message: string) =>
        debugLogger.warn(`[LSP:${options.serverId}] JSON-RPC warn: ${message}`),
      info: (message: string) =>
        debugLogger.debug(
          `[LSP:${options.serverId}] JSON-RPC info: ${message}`,
        ),
      log: (message: string) =>
        debugLogger.debug(`[LSP:${options.serverId}] JSON-RPC log: ${message}`),
    };

    this.connection = createProtocolConnection(
      this.reader,
      this.writer,
      logger,
    );

    const reportError = (err: unknown) => {
      const error = err instanceof Error ? err : new Error(String(err));
      options.onError?.(error);
    };

    const reportClose = () => {
      if (!this.closed) {
        this.closed = true;
        options.onClose?.();
      }
    };

    this.disposables.push(
      this.reader.onError(reportError),
      this.writer.onError(([err]) => reportError(err)),
      this.reader.onClose(reportClose),
      this.writer.onClose(reportClose),
      this.connection.onError(([err]) => reportError(err)),
      this.connection.onClose(reportClose),
    );
  }

  listen(): void {
    this.connection.listen();
  }

  isClosed(): boolean {
    return this.closed;
  }

  dispose(): void {
    this.closed = true;
    for (const d of this.disposables) {
      try {
        d.dispose();
      } catch {
        // Ignore disposal errors
      }
    }
    this.disposables.length = 0;

    try {
      this.connection.end();
    } catch {
      // Ignore end errors
    }
    try {
      this.connection.dispose();
    } catch {
      // Ignore dispose errors
    }
    try {
      this.reader.dispose();
    } catch {
      // Ignore reader dispose errors
    }
    try {
      this.writer.dispose();
    } catch {
      // Ignore writer dispose errors
    }
  }
}
