/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import type { PageRendererId, RenderedPage } from './rendered-page.js';

export type PageRenderErrorCode =
  | 'EXECUTABLE_NOT_FOUND'
  | 'EXECUTABLE_UNSUPPORTED_PLATFORM'
  | 'PERMISSION_DENIED'
  | 'TIMEOUT'
  | 'ABORTED'
  | 'OUTPUT_TOO_LARGE'
  | 'INVALID_OUTPUT'
  | 'HTTP_ERROR'
  | 'BOT_CHALLENGE'
  | 'TERMINATED'
  | 'NAVIGATION_ERROR'
  | 'EMPTY_CONTENT'
  | 'BLOCKED_DESTINATION'
  | 'PROCESS_ERROR';

export interface PageRenderErrorOptions extends ErrorOptions {
  httpStatus?: number;
  remediation?: string;
}

export class PageRenderError extends Error {
  readonly code: PageRenderErrorCode;
  readonly httpStatus?: number;
  readonly remediation?: string;

  constructor(
    message: string,
    code: PageRenderErrorCode,
    options?: PageRenderErrorOptions,
  ) {
    super(message, options);
    this.name = 'PageRenderError';
    this.code = code;
    this.httpStatus = options?.httpStatus;
    this.remediation = options?.remediation;
  }
}

export interface RenderPageOptions {
  signal: AbortSignal;
  timeoutMs: number;
  maxOutputBytes: number;
  maxResponseBytes?: number;
}

export interface PageRenderer {
  readonly id: PageRendererId;
  isAvailable(): Promise<boolean>;
  render(url: string, options: RenderPageOptions): Promise<RenderedPage>;
}
