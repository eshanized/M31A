/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

export type LspErrorCode =
  | 'DISABLED'
  | 'UNTRUSTED_WORKSPACE'
  | 'EXECUTABLE_NOT_FOUND'
  | 'EXECUTABLE_INSECURE'
  | 'SERVER_NOT_CONFIGURED'
  | 'STARTUP_TIMEOUT'
  | 'REQUEST_TIMEOUT'
  | 'SERVER_CRASHED'
  | 'RESTART_LIMIT'
  | 'CAPABILITY_UNSUPPORTED'
  | 'INVALID_PARAMS'
  | 'WORKSPACE_BOUNDARY'
  | 'PROTOCOL_ERROR'
  | 'CANCELLED'
  | 'DISPOSED'
  | 'EXECUTION_FAILED';

export interface LspErrorOptions {
  remediation?: string;
  serverId?: string;
  cause?: unknown;
}

/**
 * Structured error raised by the native LSP client subsystem.
 */
export class LspError extends Error {
  readonly code: LspErrorCode;
  readonly remediation?: string;
  readonly serverId?: string;

  constructor(message: string, code: LspErrorCode, options?: LspErrorOptions) {
    super(
      message,
      options?.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = 'LspError';
    this.code = code;
    this.remediation = options?.remediation;
    this.serverId = options?.serverId;
  }
}

export function isLspError(error: unknown): error is LspError {
  return error instanceof LspError;
}
