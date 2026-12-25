/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  DEFAULT_LIGHTPANDA_EXECUTABLE,
  DEFAULT_LIGHTPANDA_MAX_OUTPUT_BYTES,
  DEFAULT_LIGHTPANDA_TIMEOUT_MS,
  DEFAULT_WEB_RENDERER_MODE,
  MAX_LIGHTPANDA_MAX_OUTPUT_BYTES,
  MAX_LIGHTPANDA_TIMEOUT_MS,
  MIN_LIGHTPANDA_MAX_OUTPUT_BYTES,
  MIN_LIGHTPANDA_TIMEOUT_MS,
  normalizeWebConfig,
} from './rendered-page.js';
import { PageRenderError, type PageRenderer } from './page-renderer.js';
import {
  detectJavaScriptShell,
  resolveHtmlWithRenderer,
} from './renderer-selection.js';

describe('normalizeWebConfig', () => {
  it('returns default configuration when input is omitted', () => {
    expect(normalizeWebConfig()).toEqual({
      renderer: DEFAULT_WEB_RENDERER_MODE,
      summarize: false,
      lightpanda: {
        executable: DEFAULT_LIGHTPANDA_EXECUTABLE,
        timeoutMs: DEFAULT_LIGHTPANDA_TIMEOUT_MS,
        maxOutputBytes: DEFAULT_LIGHTPANDA_MAX_OUTPUT_BYTES,
      },
    });
  });

  it('clamps numeric bounds and falls back on invalid renderer values', () => {
    expect(
      normalizeWebConfig({
        renderer: 'chrome',
        lightpanda: {
          executable: '  /usr/local/bin/lightpanda  ',
          timeoutMs: 10,
          maxOutputBytes: 999_999_999,
        },
      }),
    ).toEqual({
      renderer: 'auto',
      summarize: false,
      lightpanda: {
        executable: '/usr/local/bin/lightpanda',
        timeoutMs: MIN_LIGHTPANDA_TIMEOUT_MS,
        maxOutputBytes: MAX_LIGHTPANDA_MAX_OUTPUT_BYTES,
      },
    });

    expect(
      normalizeWebConfig({
        renderer: 'lightpanda',
        lightpanda: {
          timeoutMs: 999_999,
          maxOutputBytes: 128,
        },
      }),
    ).toEqual({
      renderer: 'lightpanda',
      summarize: false,
      lightpanda: {
        executable: DEFAULT_LIGHTPANDA_EXECUTABLE,
        timeoutMs: MAX_LIGHTPANDA_TIMEOUT_MS,
        maxOutputBytes: MIN_LIGHTPANDA_MAX_OUTPUT_BYTES,
      },
    });
  });

  it('defaults summarize to false and only enables it for explicit true', () => {
    expect(normalizeWebConfig({ summarize: true }).summarize).toBe(true);
    expect(normalizeWebConfig({ summarize: false }).summarize).toBe(false);
    expect(normalizeWebConfig({}).summarize).toBe(false);
    expect(
      normalizeWebConfig({
        summarize: 'yes' as unknown as boolean,
      }).summarize,
    ).toBe(false);
  });
});

describe('detectJavaScriptShell', () => {
  it.each([
    {
      name: 'Vite/React SPA root with module script',
      html: '<!doctype html><html><head><title>App</title></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>',
      extractedText: '',
    },
    {
      name: 'Create React App shell with noscript warning',
      html: '<html><body><noscript>You need to enable JavaScript to run this app.</noscript><div id="root"></div><script defer src="/static/js/main.1234.js"></script></body></html>',
      extractedText: 'You need to enable JavaScript to run this app.',
    },
    {
      name: 'Next.js loading shell with hydration marker',
      html: '<html><body><div id="__next">Loading...</div><script id="__NEXT_DATA__" type="application/json">{}</script><script src="/_next/static/chunks/main.js"></script></body></html>',
      extractedText: 'Loading...',
    },
    {
      name: 'Angular empty app-root shell',
      html: '<html><body><app-root></app-root><script src="/main.abc.js" type="module"></script></body></html>',
      extractedText: '',
    },
    {
      name: 'Nuxt shell with noscript notice',
      html: '<html><body><div id="__nuxt"></div><noscript>Please enable JavaScript to continue.</noscript><script>window.__NUXT__={}</script></body></html>',
      extractedText: 'Please enable JavaScript to continue.',
    },
  ])('detects positive JS shell: $name', ({ html, extractedText }) => {
    const result = detectJavaScriptShell(html, extractedText, { status: 200 });
    expect(result.isShell).toBe(true);
    expect(result.indicators.length).toBeGreaterThanOrEqual(2);
  });

  it.each([
    {
      name: 'short static HTML page without scripts',
      html: '<html><body><h1>Hello</h1><p>Short static page.</p></body></html>',
      extractedText: 'Hello Short static page.',
      status: 200,
    },
    {
      name: 'short static HTML page with an analytics script tag',
      html: '<html><body><h1>Service Status</h1><p>All systems operational.</p><script src="/analytics.js"></script></body></html>',
      extractedText: 'Service Status All systems operational.',
      status: 200,
    },
    {
      name: 'framework SSR page with meaningful extracted text',
      html:
        '<html><body><div id="root"><h1>Documentation</h1><p>' +
        'This server-rendered page already provides complete documentation and explanatory content for readers without requiring client hydration. '.repeat(
          3,
        ) +
        '</p></div><script id="__NEXT_DATA__" type="application/json">{}</script><script src="/main.js"></script></body></html>',
      extractedText:
        'Documentation ' +
        'This server-rendered page already provides complete documentation and explanatory content for readers without requiring client hydration. '.repeat(
          3,
        ),
      status: 200,
    },
    {
      name: 'empty error HTML page',
      html: '<html><body></body></html>',
      extractedText: '',
      status: 200,
    },
    {
      name: 'HTTP error status response',
      html: '<html><body><div id="root"></div><script src="/app.js"></script></body></html>',
      extractedText: '',
      status: 404,
    },
    {
      name: 'authentication / login wall page',
      html: '<html><body><div id="app">Sign in to continue</div><script src="/auth.js"></script></body></html>',
      extractedText: 'Sign in to continue',
      status: 200,
    },
    {
      name: 'access denied page',
      html: '<html><body><h1>Access Denied</h1><p>You do not have permission.</p><script src="/err.js"></script></body></html>',
      extractedText: 'Access Denied You do not have permission.',
      status: 200,
    },
  ])(
    'does not false-positive on negative fixture: $name',
    ({ html, extractedText, status }) => {
      const result = detectJavaScriptShell(html, extractedText, { status });
      expect(result.isShell).toBe(false);
    },
  );
});

describe('resolveHtmlWithRenderer', () => {
  let renderer: PageRenderer;

  beforeEach(() => {
    renderer = {
      id: 'lightpanda',
      isAvailable: vi.fn().mockResolvedValue(true),
      render: vi.fn(),
    };
  });

  it('never calls renderer in http mode', async () => {
    const readHtmlBody = vi
      .fn()
      .mockResolvedValue(
        '<div id="root"></div><script src="/app.js"></script>',
      );
    const cancelResponseBody = vi.fn().mockResolvedValue(undefined);

    const result = await resolveHtmlWithRenderer({
      requestedUrl: 'https://example.com',
      httpFinalUrl: 'https://example.com/',
      httpStatus: 200,
      webConfig: normalizeWebConfig({ renderer: 'http' }),
      renderer,
      signal: new AbortController().signal,
      readHtmlBody,
      cancelResponseBody,
      convertHtml: (html) => `text:${html}`,
    });

    expect(result.retrievalMethod).toBe('http');
    expect(renderer.isAvailable).not.toHaveBeenCalled();
    expect(renderer.render).not.toHaveBeenCalled();
    expect(cancelResponseBody).not.toHaveBeenCalled();
  });

  it('cancels unconsumed body before rendering in explicit lightpanda mode', async () => {
    const callOrder: string[] = [];
    const readHtmlBody = vi.fn().mockResolvedValue('<p>Unused</p>');
    const cancelResponseBody = vi.fn().mockImplementation(async () => {
      callOrder.push('cancel');
    });
    vi.mocked(renderer.render).mockImplementation(async () => {
      callOrder.push('render');
      return {
        requestedUrl: 'https://example.com/',
        finalUrl: 'https://example.com/final',
        status: 200,
        content: '# Rendered Markdown',
        renderer: 'lightpanda',
      };
    });

    const result = await resolveHtmlWithRenderer({
      requestedUrl: 'https://example.com',
      httpFinalUrl: 'https://example.com/',
      httpStatus: 200,
      webConfig: normalizeWebConfig({ renderer: 'lightpanda' }),
      renderer,
      signal: new AbortController().signal,
      readHtmlBody,
      cancelResponseBody,
      convertHtml: () => 'Unused',
    });

    expect(readHtmlBody).not.toHaveBeenCalled();
    expect(callOrder).toEqual(['cancel', 'render']);
    expect(result).toEqual({
      requestedUrl: 'https://example.com',
      finalUrl: 'https://example.com/final',
      content: '# Rendered Markdown',
      retrievalMethod: 'lightpanda',
    });
  });

  it('keeps HTTP result in auto mode without invoking the renderer when content is sufficient', async () => {
    const sufficientText = 'Server-rendered documentation content. '.repeat(8);
    const result = await resolveHtmlWithRenderer({
      requestedUrl: 'https://example.com',
      httpFinalUrl: 'https://example.com/',
      httpStatus: 200,
      webConfig: normalizeWebConfig({ renderer: 'auto' }),
      renderer,
      signal: new AbortController().signal,
      readHtmlBody: async () =>
        `<html><body><p>${sufficientText}</p><script src="/app.js"></script></body></html>`,
      cancelResponseBody: async () => {},
      convertHtml: () => sufficientText,
    });

    expect(result.retrievalMethod).toBe('http');
    expect(result.content).toBe(sufficientText);
    expect(renderer.isAvailable).not.toHaveBeenCalled();
    expect(renderer.render).not.toHaveBeenCalled();
  });

  it('never swallows AbortError in auto mode', async () => {
    const controller = new AbortController();
    vi.mocked(renderer.render).mockImplementation(async () => {
      controller.abort();
      throw new PageRenderError('Aborted', 'ABORTED');
    });

    await expect(
      resolveHtmlWithRenderer({
        requestedUrl: 'https://example.com',
        httpFinalUrl: 'https://example.com/',
        httpStatus: 200,
        webConfig: normalizeWebConfig({ renderer: 'auto' }),
        renderer,
        signal: controller.signal,
        readHtmlBody: async () =>
          '<div id="root"></div><noscript>Enable JavaScript</noscript><script src="/app.js"></script>',
        cancelResponseBody: async () => {},
        convertHtml: () => 'Enable JavaScript',
      }),
    ).rejects.toThrow('Aborted');
  });
});
