/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fsSync from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { convert } from 'html-to-text';
import { detectJavaScriptShell } from '../rendering/renderer-selection.js';
import { PageRenderError } from '../rendering/page-renderer.js';
import {
  LightpandaRenderer,
  buildLightpandaFetchArgs,
  resetLightpandaAvailabilityCache,
} from './lightpanda-renderer.js';

// Prefer an explicitly provided binary; otherwise use a locally downloaded
// bundled vendor binary (`npm run download:lightpanda`) when present.
// In CI (no vendor binary checked in) these tests remain skipped.
const bundledVendorBinary = ((): string | undefined => {
  const binName = `lightpanda-${process.platform}-${process.arch}`;
  const candidate = path.resolve(
    import.meta.dirname,
    '../../../vendor/lightpanda',
    binName,
  );
  return fsSync.existsSync(candidate) ? candidate : undefined;
})();

const lightpandaBinary =
  process.env['M31A_LIGHTPANDA_BINARY']?.trim() || bundledVendorBinary;

describe.skipIf(!lightpandaBinary)(
  'Lightpanda real browser smoke tests (requires M31A_LIGHTPANDA_BINARY or a downloaded vendor binary)',
  () => {
    let server: http.Server;
    let baseUrl: string;

    beforeAll(async () => {
      resetLightpandaAvailabilityCache();
      server = http.createServer((req, res) => {
        const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;

        if (pathname === '/robots.txt') {
          res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
          res.end('User-agent: *\nAllow: /\nDisallow: /disallowed\n');
          return;
        }

        if (pathname === '/static') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          res.end(
            '<!doctype html><html><body><h1>Static Heading</h1><p>Plain server-rendered paragraph.</p></body></html>',
          );
          return;
        }

        if (pathname === '/js-sync') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          res.end(`<!doctype html>
<html>
  <body>
    <div id="root"></div>
    <noscript>You need to enable JavaScript to run this app.</noscript>
    <script>
      const root = document.getElementById('root');
      root.innerHTML = '<h1>Client Rendered Heading</h1><p>Hydrated by synchronous JavaScript.</p>';
    </script>
  </body>
</html>`);
          return;
        }

        if (pathname === '/api/data') {
          res.writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
          });
          res.end(JSON.stringify({ message: 'Fetched delayed API payload' }));
          return;
        }

        if (pathname === '/js-delayed') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          res.end(`<!doctype html>
<html>
  <body>
    <div id="root">Loading...</div>
    <noscript>Please enable JavaScript.</noscript>
    <script>
      setTimeout(() => {
        fetch('/api/data')
          .then((r) => r.json())
          .then((data) => {
            document.getElementById('root').innerHTML =
              '<h2>Async Content Ready</h2><p>' + data.message + '</p>';
          });
      }, 150);
    </script>
  </body>
</html>`);
          return;
        }

        if (pathname === '/empty-shell') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          res.end(`<!doctype html>
<html>
  <body>
    <div id="root"></div>
    <noscript>You need to enable JavaScript to run this app.</noscript>
    <script type="module" src="/nonexistent-entry.js"></script>
  </body>
</html>`);
          return;
        }

        if (pathname === '/redirect') {
          res.writeHead(302, { Location: '/redirect-target' });
          res.end();
          return;
        }

        if (pathname === '/redirect-target') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          res.end(`<!doctype html>
<html>
  <body>
    <div id="app"></div>
    <script>
      document.getElementById('app').innerHTML = '<h1>Final Redirected Page</h1><p>Arrived after redirect.</p>';
    </script>
  </body>
</html>`);
          return;
        }

        if (pathname === '/disallowed') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          res.end(
            '<html><body><p>Should be blocked by robots.txt</p></body></html>',
          );
          return;
        }

        if (pathname === '/private-subresource') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          res.end(`<!doctype html>
<html>
  <body>
    <div id="status">Checking...</div>
    <script>
      fetch('http://10.255.255.1/internal')
        .then(() => {
          document.getElementById('status').textContent = 'SUBRESOURCE_ALLOWED';
        })
        .catch(() => {
          document.getElementById('status').textContent = 'SUBRESOURCE_BLOCKED';
        });
    </script>
  </body>
</html>`);
          return;
        }

        res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<html><body><h1>Not Found</h1></body></html>');
      });

      await new Promise<void>((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve());
      });
      const address = server.address();
      if (!address || typeof address === 'string') {
        throw new Error('Failed to bind local smoke test HTTP server.');
      }
      baseUrl = `http://127.0.0.1:${address.port}`;
    });

    afterAll(async () => {
      resetLightpandaAvailabilityCache();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    });

    function createSmokeRenderer(allowLoopback = true): LightpandaRenderer {
      return new LightpandaRenderer(
        {
          executable: lightpandaBinary!,
          timeoutMs: 15_000,
          maxOutputBytes: 250_000,
        },
        {
          useAvailabilityCache: false,
          ...(allowLoopback
            ? { allowLoopbackCidrForTesting: '127.0.0.1/32' as const }
            : {}),
        },
      );
    }

    it('renders static HTML and synchronous JavaScript-generated content into Markdown', async () => {
      const renderer = createSmokeRenderer(true);

      const staticPage = await renderer.render(`${baseUrl}/static`, {
        signal: new AbortController().signal,
        timeoutMs: 15_000,
        maxOutputBytes: 250_000,
      });
      expect(staticPage.status).toBe(200);
      expect(staticPage.content).toContain('Static Heading');
      expect(staticPage.content.replace(/\\-/g, '-')).toContain(
        'Plain server-rendered paragraph.',
      );

      const jsPage = await renderer.render(`${baseUrl}/js-sync`, {
        signal: new AbortController().signal,
        timeoutMs: 15_000,
        maxOutputBytes: 250_000,
      });
      expect(jsPage.status).toBe(200);
      expect(jsPage.finalUrl).toBe(`${baseUrl}/js-sync`);
      expect(jsPage.content).toContain('Client Rendered Heading');
      expect(jsPage.content).toContain('Hydrated by synchronous JavaScript.');
    });

    it('renders delayed JavaScript and fetch-populated content', async () => {
      const renderer = createSmokeRenderer(true);
      const page = await renderer.render(`${baseUrl}/js-delayed`, {
        signal: new AbortController().signal,
        timeoutMs: 15_000,
        maxOutputBytes: 250_000,
      });

      expect(page.status).toBe(200);
      expect(page.content).toContain('Async Content Ready');
      expect(page.content).toContain('Fetched delayed API payload');
    });

    it('treats an empty JS shell that renders no text as empty content and matches shell detector', async () => {
      const res = await fetch(`${baseUrl}/empty-shell`);
      const rawHtml = await res.text();
      const extractedText = convert(rawHtml, { wordwrap: false });
      expect(
        detectJavaScriptShell(rawHtml, extractedText, { status: 200 }).isShell,
      ).toBe(true);

      const renderer = createSmokeRenderer(true);
      await expect(
        renderer.render(`${baseUrl}/empty-shell`, {
          signal: new AbortController().signal,
          timeoutMs: 15_000,
          maxOutputBytes: 250_000,
        }),
      ).rejects.toMatchObject({ code: 'EMPTY_CONTENT' });
    });

    it('follows redirects and attributes the final URL', async () => {
      const renderer = createSmokeRenderer(true);
      const page = await renderer.render(`${baseUrl}/redirect`, {
        signal: new AbortController().signal,
        timeoutMs: 15_000,
        maxOutputBytes: 250_000,
      });

      expect(page.requestedUrl).toBe(`${baseUrl}/redirect`);
      expect(page.finalUrl).toBe(`${baseUrl}/redirect-target`);
      expect(page.content).toContain('Final Redirected Page');
    });

    it('reports HTTP 404 failures with status preservation', async () => {
      const renderer = createSmokeRenderer(true);
      await expect(
        renderer.render(`${baseUrl}/missing`, {
          signal: new AbortController().signal,
          timeoutMs: 15_000,
          maxOutputBytes: 250_000,
        }),
      ).rejects.toSatisfy((err: unknown) => {
        expect(err).toBeInstanceOf(PageRenderError);
        const renderErr = err as PageRenderError;
        expect(renderErr.code).toBe('HTTP_ERROR');
        expect(renderErr.httpStatus).toBe(404);
        return true;
      });
    });

    it('blocks private-network navigation in production args and blocks private subresource fetch in browser', async () => {
      const productionArgs = buildLightpandaFetchArgs({
        url: 'https://example.com/',
        maxOutputBytes: 250_000,
        maxResponseBytes: 10_485_760,
        timeoutMs: 20_000,
      });
      expect(productionArgs).toContain('--block-private-networks');
      expect(productionArgs).toContain('--obey-robots');
      expect(productionArgs).not.toContain('--block-cidrs');

      // Without test loopback exemption, --block-private-networks blocks 127.0.0.1.
      const prodRenderer = createSmokeRenderer(false);
      await expect(
        prodRenderer.render(`${baseUrl}/static`, {
          signal: new AbortController().signal,
          timeoutMs: 15_000,
          maxOutputBytes: 250_000,
        }),
      ).rejects.toBeInstanceOf(PageRenderError);

      // Even with 127.0.0.1 exempted for the fixture server, RFC1918 subresources remain blocked.
      const subresourceRenderer = createSmokeRenderer(true);
      const page = await subresourceRenderer.render(
        `${baseUrl}/private-subresource`,
        {
          signal: new AbortController().signal,
          timeoutMs: 15_000,
          maxOutputBytes: 250_000,
        },
      );
      expect(page.content.replace(/\\_/g, '_')).toContain(
        'SUBRESOURCE_BLOCKED',
      );
      expect(page.content.replace(/\\_/g, '_')).not.toContain(
        'SUBRESOURCE_ALLOWED',
      );

      // Robots.txt disallow is obeyed via --obey-robots.
      await expect(
        subresourceRenderer.render(`${baseUrl}/disallowed`, {
          signal: new AbortController().signal,
          timeoutMs: 15_000,
          maxOutputBytes: 250_000,
        }),
      ).rejects.toBeInstanceOf(PageRenderError);
    });
  },
);
