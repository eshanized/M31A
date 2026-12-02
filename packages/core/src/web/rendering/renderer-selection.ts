/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { debugLogger } from '../../utils/debugLogger.js';
import { getErrorMessage } from '../../utils/errors.js';
import { sanitizeUrlForLog } from '../lightpanda/lightpanda-renderer.js';
import { PageRenderError, type PageRenderer } from './page-renderer.js';
import type { WebConfig } from './rendered-page.js';

export type RetrievalMethod = 'http' | 'lightpanda';

export interface ResolvedWebPageContent {
  requestedUrl: string;
  finalUrl: string;
  content: string;
  retrievalMethod: RetrievalMethod;
}

export interface ShellDetectionResult {
  isShell: boolean;
  indicators: string[];
  reason?: string;
}

const MAX_SHELL_TEXT_LENGTH = 200;

const AUTH_OR_ERROR_TEXT_PATTERN =
  /\b(access denied|unauthorized|forbidden|authentication required|sign in to continue|log in to continue|login required|403 forbidden|401 unauthorized|404 not found|500 internal server error|502 bad gateway|503 service unavailable)\b/i;

const NOSCRIPT_JS_REQUIRED_PATTERN =
  /<noscript\b[^>]*>[\s\S]*?(?:enable|require|support|turn on|activate)\s+(?:javascript|js)\b[\s\S]*?<\/noscript>/i;

const SCRIPT_TAG_PATTERN = /<script\b[^>]*>/i;

const MODULE_OR_BUNDLE_SCRIPT_PATTERN =
  /<script\b[^>]+(?:type\s*=\s*["']module["']|src\s*=\s*["'][^"']*(?:main|app|bundle|chunk|index|entry|vendor|runtime)[.-][^"']*\.js(?:[?#][^"']*)?["'])/i;

const EMPTY_APP_ROOT_PATTERN =
  /<(?:div|main|section)\b[^>]*(?:id|class)\s*=\s*["'](?:root|app|__next|__nuxt|svelte|___gatsby|ember-application|mount|main-app|spa-root|application)["'][^>]*>\s*(?:<!--[\s\S]*?-->|\s|loading(?:\.{3}|…)?|please wait\.?)?\s*<\/(?:div|main|section)>|<app-root\b[^>]*>\s*(?:<!--[\s\S]*?-->|\s)*<\/app-root>/i;

const HYDRATION_MARKER_PATTERN =
  /\bid\s*=\s*["']__NEXT_DATA__["']|\bwindow\.__NUXT__\b|\bwindow\.__INITIAL_STATE__\b|\bdata-reactroot\b|\bng-version\s*=|\bdata-server-rendered\b/i;

/**
 * Deterministically detects whether an HTML document appears to be an empty
 * JavaScript-rendered application shell rather than meaningful server-rendered
 * content, a short static page, an error page, or an authentication wall.
 */
export function detectJavaScriptShell(
  html: string,
  extractedText: string,
  options?: { status?: number },
): ShellDetectionResult {
  if (
    options?.status !== undefined &&
    (options.status < 200 || options.status >= 300)
  ) {
    return {
      isShell: false,
      indicators: [],
      reason: `Non-success HTTP status ${options.status}`,
    };
  }

  const normalizedText = extractedText.replace(/\s+/g, ' ').trim();
  if (normalizedText.length > MAX_SHELL_TEXT_LENGTH) {
    return {
      isShell: false,
      indicators: [],
      reason: 'Extracted text already contains sufficient content.',
    };
  }

  if (AUTH_OR_ERROR_TEXT_PATTERN.test(normalizedText)) {
    return {
      isShell: false,
      indicators: [],
      reason: 'Page text indicates an error or authentication wall.',
    };
  }

  const indicators: string[] = [];
  if (SCRIPT_TAG_PATTERN.test(html)) {
    indicators.push('script_tag');
  }
  if (MODULE_OR_BUNDLE_SCRIPT_PATTERN.test(html)) {
    indicators.push('module_or_bundle_script');
  }
  if (EMPTY_APP_ROOT_PATTERN.test(html)) {
    indicators.push('empty_app_root');
  }
  if (NOSCRIPT_JS_REQUIRED_PATTERN.test(html)) {
    indicators.push('noscript_js_required');
  }
  if (HYDRATION_MARKER_PATTERN.test(html)) {
    indicators.push('hydration_marker');
  }

  const hasAppShellStructure =
    indicators.includes('empty_app_root') ||
    indicators.includes('noscript_js_required') ||
    indicators.includes('hydration_marker');
  const hasScriptExecutionSignal =
    indicators.includes('script_tag') ||
    indicators.includes('module_or_bundle_script');

  const isShell =
    indicators.length >= 2 && hasAppShellStructure && hasScriptExecutionSignal;

  return {
    isShell,
    indicators,
    reason: isShell
      ? `Detected JavaScript application shell (${indicators.join(', ')}).`
      : 'Insufficient evidence of a JavaScript application shell.',
  };
}

export interface ResolveHtmlWithRendererOptions {
  requestedUrl: string;
  httpFinalUrl: string;
  httpStatus: number;
  webConfig: WebConfig;
  renderer: PageRenderer;
  signal: AbortSignal;
  readHtmlBody: () => Promise<string>;
  cancelResponseBody: () => Promise<void>;
  convertHtml: (rawHtml: string) => string;
}

/**
 * Shared HTML retrieval coordinator for normal and direct WebFetch execution.
 */
export async function resolveHtmlWithRenderer(
  options: ResolveHtmlWithRendererOptions,
): Promise<ResolvedWebPageContent> {
  const {
    requestedUrl,
    httpFinalUrl,
    httpStatus,
    webConfig,
    renderer,
    signal,
    readHtmlBody,
    cancelResponseBody,
    convertHtml,
  } = options;

  if (signal.aborted) {
    throw signal.reason ?? new Error('Web fetch was cancelled.');
  }

  if (webConfig.renderer === 'http') {
    const rawHtml = await readHtmlBody();
    return {
      requestedUrl,
      finalUrl: httpFinalUrl,
      content: convertHtml(rawHtml),
      retrievalMethod: 'http',
    };
  }

  if (webConfig.renderer === 'lightpanda') {
    await cancelResponseBody();
    if (signal.aborted) {
      throw signal.reason ?? new Error('Web fetch was cancelled.');
    }
    const rendered = await renderer.render(httpFinalUrl, {
      signal,
      timeoutMs: webConfig.lightpanda.timeoutMs,
      maxOutputBytes: webConfig.lightpanda.maxOutputBytes,
    });
    return {
      requestedUrl,
      finalUrl: rendered.finalUrl,
      content: rendered.content,
      retrievalMethod: 'lightpanda',
    };
  }

  // 'auto' mode: inspect the HTTP HTML extraction first before invoking Lightpanda.
  const rawHtml = await readHtmlBody();
  const httpContent = convertHtml(rawHtml);

  const shellCheck = detectJavaScriptShell(rawHtml, httpContent, {
    status: httpStatus,
  });
  if (!shellCheck.isShell) {
    return {
      requestedUrl,
      finalUrl: httpFinalUrl,
      content: httpContent,
      retrievalMethod: 'http',
    };
  }

  if (signal.aborted) {
    throw signal.reason ?? new Error('Web fetch was cancelled.');
  }

  try {
    const available = await renderer.isAvailable();
    if (!available) {
      debugLogger.debug(
        `[WebFetchTool] Lightpanda unavailable for JS shell fallback on ${sanitizeUrlForLog(httpFinalUrl)}; keeping HTTP content.`,
      );
      return {
        requestedUrl,
        finalUrl: httpFinalUrl,
        content: httpContent,
        retrievalMethod: 'http',
      };
    }

    const rendered = await renderer.render(httpFinalUrl, {
      signal,
      timeoutMs: webConfig.lightpanda.timeoutMs,
      maxOutputBytes: webConfig.lightpanda.maxOutputBytes,
    });

    return {
      requestedUrl,
      finalUrl: rendered.finalUrl,
      content: rendered.content,
      retrievalMethod: 'lightpanda',
    };
  } catch (error) {
    if (
      signal.aborted ||
      (error instanceof PageRenderError && error.code === 'ABORTED')
    ) {
      throw error;
    }

    debugLogger.warn(
      `[WebFetchTool] Lightpanda fallback failed for ${sanitizeUrlForLog(httpFinalUrl)}; preserving HTTP content: ${getErrorMessage(error)}`,
    );

    return {
      requestedUrl,
      finalUrl: httpFinalUrl,
      content: httpContent,
      retrievalMethod: 'http',
    };
  }
}
