/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as net from 'node:net';
import { isAddressPrivate, sanitizeHostname } from '../../utils/fetch.js';
import { PageRenderError } from '../rendering/page-renderer.js';
import type { RenderedPage } from '../rendering/rendered-page.js';

export interface ParseLightpandaOutputOptions {
  requestedUrl: string;
  maxOutputBytes: number;
  /**
   * Internal test-only option allowing loopback URLs for local fixture servers.
   * Never exposed via settings or WebFetch configuration.
   */
  allowLoopbackForTesting?: boolean;
}

const TRUNCATION_SUFFIX = '\n\n... [Content truncated due to size limit] ...';

/**
 * Truncates a string so its UTF-8 byte length does not exceed `maxBytes`,
 * avoiding splitting UTF-16 surrogate pairs.
 */
export function truncateUtf8ToMaxBytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) {
    return '';
  }
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) {
    return text;
  }

  const suffixBytes = Buffer.byteLength(TRUNCATION_SUFFIX, 'utf8');
  const includeSuffix = maxBytes > suffixBytes + 32;
  const budget = includeSuffix ? maxBytes - suffixBytes : maxBytes;

  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(text.slice(0, mid), 'utf8') <= budget) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }

  // Avoid splitting a UTF-16 surrogate pair at the slice boundary.
  if (low > 0) {
    const lastCode = text.charCodeAt(low - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      low -= 1;
    }
  }

  const prefix = text.slice(0, low);
  return includeSuffix ? prefix + TRUNCATION_SUFFIX : prefix;
}

function isSafeStaticUrl(
  urlStr: string,
  allowLoopbackForTesting: boolean,
): { safe: boolean; reason?: string } {
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    return { safe: false, reason: 'Invalid URL returned by Lightpanda.' };
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return {
      safe: false,
      reason: `Unsupported protocol "${parsed.protocol}" returned by Lightpanda.`,
    };
  }

  if (parsed.username || parsed.password) {
    return {
      safe: false,
      reason: 'Lightpanda returned a URL containing embedded credentials.',
    };
  }

  const hostname = sanitizeHostname(parsed.hostname).toLowerCase();
  const isLoopbackLiteral =
    hostname === '127.0.0.1' || hostname === '::1' || hostname === 'localhost';

  if (allowLoopbackForTesting && isLoopbackLiteral) {
    return { safe: true };
  }

  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    return {
      safe: false,
      reason: `Lightpanda returned a blocked internal host "${hostname}".`,
    };
  }

  if (net.isIP(hostname) && isAddressPrivate(hostname)) {
    return {
      safe: false,
      reason: `Lightpanda returned a blocked private IP "${hostname}".`,
    };
  }

  if (isAddressPrivate(hostname)) {
    return {
      safe: false,
      reason: `Lightpanda returned a blocked private address "${hostname}".`,
    };
  }

  return { safe: true };
}

/**
 * Parses and validates single-URL JSON output from `lightpanda fetch --json --dump markdown`.
 */
export function parseLightpandaOutput(
  stdoutText: string,
  options: ParseLightpandaOutputOptions,
): RenderedPage {
  const trimmed = stdoutText.trim();
  if (!trimmed) {
    throw new PageRenderError(
      'Lightpanda returned empty output instead of a JSON result.',
      'INVALID_OUTPUT',
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (error) {
    throw new PageRenderError(
      'Lightpanda returned malformed JSON output.',
      'INVALID_OUTPUT',
      { cause: error },
    );
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new PageRenderError(
      'Lightpanda JSON output must be a single result object.',
      'INVALID_OUTPUT',
    );
  }

  const fields = new Map<string, unknown>(Object.entries(parsed));

  const rawHttpStatus = fields.get('http_status');
  const numericStatus =
    typeof rawHttpStatus === 'number' && Number.isInteger(rawHttpStatus)
      ? rawHttpStatus
      : undefined;

  // Validate `error` field first so navigation/bot-challenge errors retain their classification.
  if (!fields.has('error')) {
    throw new PageRenderError(
      'Lightpanda JSON output is missing the required "error" field.',
      'INVALID_OUTPUT',
      { httpStatus: numericStatus },
    );
  }
  const rawError = fields.get('error');
  if (rawError !== null && typeof rawError !== 'string') {
    throw new PageRenderError(
      'Lightpanda JSON output contained a non-string "error" field.',
      'INVALID_OUTPUT',
      { httpStatus: numericStatus },
    );
  }

  const rawBotChallenge = fields.get('bot_challenge');
  if (
    rawBotChallenge !== undefined &&
    rawBotChallenge !== null &&
    typeof rawBotChallenge !== 'string'
  ) {
    throw new PageRenderError(
      'Lightpanda JSON output contained an invalid "bot_challenge" field.',
      'INVALID_OUTPUT',
      { httpStatus: numericStatus },
    );
  }
  if (
    typeof rawBotChallenge === 'string' &&
    rawBotChallenge.trim().length > 0
  ) {
    throw new PageRenderError(
      `Lightpanda encountered a bot challenge (${rawBotChallenge.trim()}).`,
      'BOT_CHALLENGE',
      { httpStatus: numericStatus },
    );
  }

  if (typeof rawError === 'string' && rawError.trim().length > 0) {
    const errorName = rawError.trim();
    const code =
      errorName === 'BotChallenge' ? 'BOT_CHALLENGE' : 'NAVIGATION_ERROR';
    throw new PageRenderError(
      `Lightpanda failed to render page: ${errorName}`,
      code,
      { httpStatus: numericStatus },
    );
  }

  const rawTerminated = fields.get('terminated');
  if (rawTerminated !== undefined && typeof rawTerminated !== 'boolean') {
    throw new PageRenderError(
      'Lightpanda JSON output contained a non-boolean "terminated" field.',
      'INVALID_OUTPUT',
      { httpStatus: numericStatus },
    );
  }
  if (rawTerminated === true) {
    throw new PageRenderError(
      'Lightpanda JavaScript execution was terminated before completion.',
      'TERMINATED',
      { httpStatus: numericStatus },
    );
  }

  const rawUrl = fields.get('url');
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    throw new PageRenderError(
      'Lightpanda JSON output is missing a non-empty "url" field.',
      'INVALID_OUTPUT',
      { httpStatus: numericStatus },
    );
  }
  const finalUrl = rawUrl.trim();

  if (numericStatus === undefined || numericStatus < 0) {
    throw new PageRenderError(
      'Lightpanda JSON output is missing a valid numeric "http_status" field.',
      'INVALID_OUTPUT',
    );
  }

  if (numericStatus >= 400 || numericStatus < 200) {
    throw new PageRenderError(
      `Lightpanda received HTTP status ${numericStatus}.`,
      'HTTP_ERROR',
      { httpStatus: numericStatus },
    );
  }

  const urlCheck = isSafeStaticUrl(
    finalUrl,
    options.allowLoopbackForTesting ?? false,
  );
  if (!urlCheck.safe) {
    throw new PageRenderError(
      urlCheck.reason ?? 'Lightpanda returned a blocked destination URL.',
      'BLOCKED_DESTINATION',
      { httpStatus: numericStatus },
    );
  }

  const rawDump = fields.get('dump');
  if (rawDump !== 'markdown') {
    throw new PageRenderError(
      `Lightpanda returned unexpected dump format "${String(rawDump ?? '')}"; expected "markdown".`,
      'INVALID_OUTPUT',
      { httpStatus: numericStatus },
    );
  }

  const rawContent = fields.get('content');
  if (typeof rawContent !== 'string') {
    throw new PageRenderError(
      'Lightpanda JSON output is missing a string "content" field.',
      'INVALID_OUTPUT',
      { httpStatus: numericStatus },
    );
  }

  if (rawContent.trim().length === 0) {
    throw new PageRenderError(
      'Lightpanda returned empty Markdown content.',
      'EMPTY_CONTENT',
      { httpStatus: numericStatus },
    );
  }

  const boundedContent = truncateUtf8ToMaxBytes(
    rawContent,
    options.maxOutputBytes,
  );

  return {
    requestedUrl: options.requestedUrl,
    finalUrl,
    status: numericStatus,
    content: boundedContent,
    renderer: 'lightpanda',
  };
}
